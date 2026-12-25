package handlers

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/bushixiucai/urmail/internal/timeutil"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/bushixiucai/urmail/internal/agent"
	"github.com/bushixiucai/urmail/internal/agentd"
	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/store"
)

// QueueReader is the typed root-agent read-only queue capability.
type QueueReader interface {
	QueueSnapshot(context.Context) (agentd.QueueSnapshot, error)
}

// DeliveryStore reads only the authenticated tenant's delivery outcomes.
type DeliveryStore interface {
	TenantDeliveryOutcomeCounts(context.Context, store.TenantDeliveryOutcomeCountsParams) ([]store.TenantDeliveryOutcomeCountsRow, error)
	TenantDeliveryOutcomeCountsForDomains(context.Context, store.TenantDeliveryOutcomeCountsForDomainsParams) ([]store.TenantDeliveryOutcomeCountsForDomainsRow, error)
}

// domainCatalog resolves tenant domains for optional delivery filters.
// Production uses Platform. Tests may set domainLookup.
type domainCatalog interface {
	GetDomainByID(context.Context, store.GetDomainByIDParams) (store.GetDomainByIDRow, error)
	ListDomainsByTenant(context.Context, int64) ([]store.ListDomainsByTenantRow, error)
}

// QueueController executes whitelisted queue flush/delete actions via root agent.
type QueueController interface {
	FlushQueue(ctx context.Context, queueID string) error
	DeleteQueueEntry(ctx context.Context, queueID string) error
}

// DeliveryHandler exposes delivery freshness and scoped queue observations.
type DeliveryHandler struct {
	Store        DeliveryStore
	Platform     *store.Queries
	Queue        QueueReader
	AgentSocket  string
	Stream       string
	domainLookup domainCatalog
}

func (h *DeliveryHandler) domains() domainCatalog {
	if h.domainLookup != nil {
		return h.domainLookup
	}
	if h.Platform == nil {
		return nil
	}
	return h.Platform
}

// Health reports terminal-recipient outcomes, with explicit denominator and
// freshness. SMTP/LMTP acceptance never means inbox placement or a read.
func (h *DeliveryHandler) Health(c *gin.Context) {
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		authError(c, http.StatusUnauthorized, "UNAUTHORIZED")
		return
	}
	window := 24 * time.Hour
	switch c.Query("window") {
	case "", "24h":
	case "1h":
		window = time.Hour
	case "7d":
		window = 7 * 24 * time.Hour
	case "30d":
		window = 30 * 24 * time.Hour
	default:
		authError(c, http.StatusBadRequest, "INVALID_PARAMS")
		return
	}
	now := time.Now().UTC()
	start := now.Add(-window)
	filter, ok := h.deliveryDomainFilter(c, tenantID)
	if !ok {
		return
	}
	params := store.TenantDeliveryOutcomeCountsParams{TenantID: pgtype.Int8{Int64: tenantID, Valid: true}, OccurredAt: timeutil.Micro(start), WindowEnd: timeutil.Micro(now)}
	var counts []store.TenantDeliveryOutcomeCountsRow
	var err error
	if filter.restrict {
		scoped, scopedErr := requestStore(c, h.Store).TenantDeliveryOutcomeCountsForDomains(c.Request.Context(), store.TenantDeliveryOutcomeCountsForDomainsParams{TenantID: params.TenantID, OccurredAt: params.OccurredAt, WindowEnd: params.WindowEnd, DomainFqdns: filter.fqdns})
		err = scopedErr
		counts = make([]store.TenantDeliveryOutcomeCountsRow, 0, len(scoped))
		for _, row := range scoped {
			counts = append(counts, store.TenantDeliveryOutcomeCountsRow(row))
		}
	} else {
		counts, err = requestStore(c, h.Store).TenantDeliveryOutcomeCounts(c.Request.Context(), params)
	}
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "TELEMETRY_UNAVAILABLE")
		return
	}
	byStatus := map[string]int64{}
	var terminal int64
	for _, row := range counts {
		byStatus[row.Status] = row.Count
		if row.Status != "deferred" {
			terminal += row.Count
		}
	}
	var rate *float64
	if terminal > 0 {
		value := float64(byStatus["sent"]) / float64(terminal)
		rate = &value
	}
	fresh, observed, gap, healthErr := h.freshness(c, now)
	if healthErr != nil {
		authError(c, http.StatusServiceUnavailable, "TELEMETRY_UNAVAILABLE")
		return
	}
	c.JSON(http.StatusOK, gin.H{"window_start": start, "window_end": now, "recipient_outcomes": byStatus, "terminal_recipients": terminal, "accepted_recipients": byStatus["sent"], "acceptance_rate": rate, "acceptance_semantics": "next_smtp_or_lmtp_accepted", "attribution_semantics": "authenticated_outgoing_or_local_recipient", "fresh": fresh, "observed_at": observed, "collection_gap": gap})
}

func (h *DeliveryHandler) freshness(ctx context.Context, now time.Time) (bool, *time.Time, bool, error) {
	if h.Platform == nil {
		return false, nil, false, nil
	}
	rows, err := h.Platform.PlatformCollectorHealth(ctx)
	if err != nil {
		return false, nil, false, err
	}
	for _, row := range rows {
		if row.Stream == h.Stream && row.ObservedAt != 0 {
			observed := timeutil.FromMicro(row.ObservedAt)
			gap := row.GapReason.Valid
			return now.Sub(observed) >= -time.Minute && now.Sub(observed) <= 2*time.Minute && !gap, &observed, gap, nil
		}
	}
	return false, nil, false, nil
}

// QueueForTenant redacts unrelated recipients and never attributes a queued
// sender from its forgeable envelope address. Authenticated ownership must
// match the correlated queue lifecycle's actual arrival time.
func (h *DeliveryHandler) QueueForTenant(c *gin.Context) {
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		authError(c, http.StatusUnauthorized, "UNAUTHORIZED")
		return
	}
	if h.Queue == nil || (h.Platform == nil && h.domainLookup == nil) {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return
	}
	domainFQDN, domainOK := h.optionalDomainFQDN(c, tenantID)
	if !domainOK {
		return
	}
	snapshot, err := h.Queue.QueueSnapshot(c)
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return
	}
	if access := middleware.GetAdminAccess(c); access != nil && access.IsSuperAdmin {
		visible := snapshot.Entries
		if domainFQDN != "" {
			visible = filterQueueByFQDN(visible, domainFQDN)
		}
		snapshot.Entries = visible
		c.JSON(http.StatusOK, snapshot)
		return
	}
	if h.Platform == nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return
	}
	visible := []agentd.QueueEntry{}
	for _, entry := range snapshot.Entries {
		owner, ownerErr := h.Platform.PlatformQueueAuthenticatedTenant(c.Request.Context(), store.PlatformQueueAuthenticatedTenantParams{Stream: h.Stream, Instance: h.Stream + "/postfix", QueueID: entry.QueueID, Column4: timeutil.Micro(time.Unix(entry.ArrivalTime, 0))})
		if ownerErr != nil && !errors.Is(ownerErr, pgx.ErrNoRows) {
			authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
			return
		}
		if ownerErr == nil && owner == tenantID {
			visible = append(visible, entry)
			continue
		}
		local := []agentd.QueueRecipient{}
		for _, recipient := range entry.Recipients {
			recipientTenant, recipientErr := h.Platform.PlatformResolveDeliveryMailboxTenant(c.Request.Context(), strings.ToLower(recipient.Address))
			if recipientErr != nil && !errors.Is(recipientErr, pgx.ErrNoRows) {
				authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
				return
			}
			if recipientErr == nil && recipientTenant == tenantID {
				local = append(local, recipient)
			}
		}
		if len(local) > 0 {
			entry.Recipients = local
			visible = append(visible, entry)
		}
	}
	visible = filterQueueByDomainScope(c, h.Platform, tenantID, h.Stream, visible)
	if domainFQDN != "" {
		visible = filterQueueByFQDN(visible, domainFQDN)
	}
	snapshot.Entries = visible
	c.JSON(http.StatusOK, snapshot)
}

// optionalDomainFQDN resolves ?domain_id. An empty query means no extra
// filter. Out-of-scope ids are rejected before any queue or health rows
// are read.
func (h *DeliveryHandler) optionalDomainFQDN(c *gin.Context, tenantID int64) (string, bool) {
	raw := strings.TrimSpace(c.Query("domain_id"))
	if raw == "" {
		return "", true
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		authError(c, http.StatusBadRequest, "INVALID_PARAMS")
		return "", false
	}
	if !requireDomainInScope(c, id) {
		return "", false
	}
	catalog := h.domains()
	if catalog == nil {
		authError(c, http.StatusServiceUnavailable, "TELEMETRY_UNAVAILABLE")
		return "", false
	}
	row, err := catalog.GetDomainByID(c.Request.Context(), store.GetDomainByIDParams{TenantID: tenantID, ID: id})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			authError(c, http.StatusNotFound, "NOT_FOUND")
			return "", false
		}
		authError(c, http.StatusServiceUnavailable, "TELEMETRY_UNAVAILABLE")
		return "", false
	}
	return strings.ToLower(strings.TrimSpace(row.Fqdn)), true
}

type deliveryDomainFilter struct {
	restrict bool
	fqdns    []string
}

// deliveryDomainFilter is the health counterpart of the queue domain filter.
// An explicit domain_id matches that domain. A selected-scope admin with no
// domain_id is limited to allowed domains. "All" without a domain_id stays
// unfiltered.
func (h *DeliveryHandler) deliveryDomainFilter(c *gin.Context, tenantID int64) (deliveryDomainFilter, bool) {
	fqdn, ok := h.optionalDomainFQDN(c, tenantID)
	if !ok {
		return deliveryDomainFilter{}, false
	}
	if fqdn != "" {
		return deliveryDomainFilter{restrict: true, fqdns: []string{fqdn}}, true
	}
	access := middleware.GetAdminAccess(c)
	if access == nil || access.IsSuperAdmin || access.DomainScope != rbac.DomainScopeSelected {
		return deliveryDomainFilter{}, true
	}
	catalog := h.domains()
	if catalog == nil {
		authError(c, http.StatusServiceUnavailable, "TELEMETRY_UNAVAILABLE")
		return deliveryDomainFilter{}, false
	}
	domains, err := catalog.ListDomainsByTenant(c.Request.Context(), tenantID)
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "TELEMETRY_UNAVAILABLE")
		return deliveryDomainFilter{}, false
	}
	fqdns := make([]string, 0, len(domains))
	for _, domain := range domains {
		if domainAllowed(c, domain.ID) {
			fqdns = append(fqdns, strings.ToLower(domain.Fqdn))
		}
	}
	return deliveryDomainFilter{restrict: true, fqdns: fqdns}, true
}

func filterQueueByFQDN(entries []agentd.QueueEntry, fqdn string) []agentd.QueueEntry {
	allowed := map[string]struct{}{strings.ToLower(fqdn): {}}
	filtered := make([]agentd.QueueEntry, 0, len(entries))
	for _, entry := range entries {
		if addrInFQDNSet(entry.Sender, allowed) {
			filtered = append(filtered, entry)
			continue
		}
		for _, recipient := range entry.Recipients {
			if addrInFQDNSet(recipient.Address, allowed) {
				filtered = append(filtered, entry)
				break
			}
		}
	}
	return filtered
}

func allowedQueueDomainFQDNs(c *gin.Context, platform *store.Queries, tenantID int64) (map[string]struct{}, error) {
	domains, err := platform.ListDomainsByTenant(platformCtx(c), tenantID)
	if err != nil {
		return nil, err
	}
	allowedFQDNs := make(map[string]struct{})
	for _, d := range domains {
		if domainAllowed(c, d.ID) {
			allowedFQDNs[strings.ToLower(d.Fqdn)] = struct{}{}
		}
	}
	return allowedFQDNs, nil
}

func addrInFQDNSet(addr string, allowedFQDNs map[string]struct{}) bool {
	at := strings.LastIndexByte(addr, '@')
	if at < 0 {
		return false
	}
	_, ok := allowedFQDNs[strings.ToLower(addr[at+1:])]
	return ok
}

func queueEntryAuthenticatedInScope(c *gin.Context, platform *store.Queries, tenantID int64, stream string, entry agentd.QueueEntry, allowedFQDNs map[string]struct{}) bool {
	if platform == nil || stream == "" {
		return false
	}
	owner, ownerErr := platform.PlatformQueueAuthenticatedTenant(c.Request.Context(), store.PlatformQueueAuthenticatedTenantParams{
		Stream:   stream,
		Instance: stream + "/postfix",
		QueueID:  entry.QueueID,
		Column4:  timeutil.Micro(time.Unix(entry.ArrivalTime, 0)),
	})
	if ownerErr != nil || owner != tenantID {
		return false
	}
	qctx, ctxErr := platform.PlatformGetDeliveryQueueContext(c.Request.Context(), store.PlatformGetDeliveryQueueContextParams{
		Stream:   stream,
		Instance: stream + "/postfix",
		QueueID:  entry.QueueID,
	})
	return ctxErr == nil && addrInFQDNSet(qctx.AuthenticatedMailbox, allowedFQDNs)
}

func filterQueueByDomainScope(c *gin.Context, platform *store.Queries, tenantID int64, stream string, entries []agentd.QueueEntry) []agentd.QueueEntry {
	access := middleware.GetAdminAccess(c)
	if access == nil || access.IsSuperAdmin || access.DomainScope != rbac.DomainScopeSelected || platform == nil {
		return entries
	}
	allowedFQDNs, err := allowedQueueDomainFQDNs(c, platform, tenantID)
	if err != nil {
		return []agentd.QueueEntry{}
	}
	filtered := make([]agentd.QueueEntry, 0, len(entries))
	for _, entry := range entries {
		// Never trust the forgeable envelope MAIL FROM sender for domain-scope
		// authorization; only a verified SASL-authenticated sender mailbox or
		// in-scope envelope recipients authorize visibility.
		if queueEntryAuthenticatedInScope(c, platform, tenantID, stream, entry, allowedFQDNs) {
			filtered = append(filtered, entry)
			continue
		}
		var rcpts []agentd.QueueRecipient
		for _, r := range entry.Recipients {
			if addrInFQDNSet(r.Address, allowedFQDNs) {
				rcpts = append(rcpts, r)
			}
		}
		if len(rcpts) > 0 {
			entry.Recipients = rcpts
			filtered = append(filtered, entry)
		}
	}
	return filtered
}

// PlatformQueue returns unknown as well as attributed envelope metadata. The
// router must protect this endpoint with the platform administrator role.
func (h *DeliveryHandler) PlatformQueue(c *gin.Context) {
	if h.Queue == nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return
	}
	snapshot, err := h.Queue.QueueSnapshot(c)
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return
	}
	c.JSON(http.StatusOK, snapshot)
}

// CollectorHealth is an operator-only checkpoint and gap diagnostic endpoint.
func (h *DeliveryHandler) CollectorHealth(c *gin.Context) {
	if h.Platform == nil {
		authError(c, http.StatusServiceUnavailable, "TELEMETRY_UNAVAILABLE")
		return
	}
	rows, err := h.Platform.PlatformCollectorHealth(c.Request.Context())
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "TELEMETRY_UNAVAILABLE")
		return
	}
	out := make([]gin.H, 0, len(rows))
	for _, r := range rows {
		out = append(out, gin.H{"stream": r.Stream, "source_identity": r.SourceIdentity, "generation": r.Generation, "byte_offset": r.ByteOffset, "gap_reason": r.GapReason, "observed_at": microTimePtr(r.ObservedAt), "updated_at": microTime(r.UpdatedAt)})
	}
	c.JSON(http.StatusOK, gin.H{"collectors": out})
}

// FlushQueue triggers delivery for a specific queue ID or the full queue (unscoped admins only).
func (h *DeliveryHandler) FlushQueue(c *gin.Context) {
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		authError(c, http.StatusUnauthorized, "UNAUTHORIZED")
		return
	}
	var req struct {
		QueueID string `json:"queue_id"`
	}
	if c.Request.ContentLength > 0 && c.ShouldBindJSON(&req) != nil {
		authError(c, http.StatusBadRequest, "INVALID_PARAMS")
		return
	}
	queueID := strings.TrimSpace(req.QueueID)

	access := middleware.GetAdminAccess(c)
	if access == nil || !access.IsSuperAdmin {
		if queueID == "" {
			authError(c, http.StatusForbidden, "DOMAIN_SCOPE_FORBIDDEN")
			return
		}
		if !h.queueEntryInScope(c, tenantID, queueID) {
			return
		}
	}

	if ctrl, ok := h.Queue.(QueueController); ok {
		if err := ctrl.FlushQueue(c.Request.Context(), queueID); err != nil {
			authError(c, http.StatusServiceUnavailable, "QUEUE_ACTION_FAILED")
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "ok", "queue_id": queueID})
		return
	}
	if strings.TrimSpace(h.AgentSocket) == "" {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return
	}
	if _, err := agent.NewClient(h.AgentSocket).Do(c.Request.Context(), agentd.OpPostfixQueueFlush, agentd.QueueActionParams{QueueID: queueID}); err != nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_ACTION_FAILED")
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok", "queue_id": queueID})
}

// DeleteQueueEntry removes a single queue entry after verifying domain scope.
func (h *DeliveryHandler) DeleteQueueEntry(c *gin.Context) {
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		authError(c, http.StatusUnauthorized, "UNAUTHORIZED")
		return
	}
	queueID := strings.TrimSpace(c.Param("queue_id"))
	if queueID == "" {
		authError(c, http.StatusBadRequest, "INVALID_PARAMS")
		return
	}
	access := middleware.GetAdminAccess(c)
	if access == nil || !access.IsSuperAdmin {
		if !h.queueEntryDeletableInScope(c, tenantID, queueID) {
			return
		}
	}
	if ctrl, ok := h.Queue.(QueueController); ok {
		if err := ctrl.DeleteQueueEntry(c.Request.Context(), queueID); err != nil {
			authError(c, http.StatusServiceUnavailable, "QUEUE_ACTION_FAILED")
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "ok", "queue_id": queueID})
		return
	}
	if strings.TrimSpace(h.AgentSocket) == "" {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return
	}
	if _, err := agent.NewClient(h.AgentSocket).Do(c.Request.Context(), agentd.OpPostfixQueueDelete, agentd.QueueActionParams{QueueID: queueID}); err != nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_ACTION_FAILED")
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok", "queue_id": queueID})
}

func (h *DeliveryHandler) queueEntryInScope(c *gin.Context, tenantID int64, queueID string) bool {
	if h.Queue == nil || h.Platform == nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return false
	}
	snap, err := h.Queue.QueueSnapshot(c.Request.Context())
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return false
	}
	var target *agentd.QueueEntry
	for i := range snap.Entries {
		if snap.Entries[i].QueueID == queueID {
			target = &snap.Entries[i]
			break
		}
	}
	if target == nil {
		authError(c, http.StatusForbidden, "DOMAIN_SCOPE_FORBIDDEN")
		return false
	}
	// Apply the caller's domain scope to every non-superadmin request. For
	// DomainScopeAll the allowed set is still only the caller tenant's domains.
	allowedFQDNs, err := allowedQueueDomainFQDNs(c, h.Platform, tenantID)
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return false
	}
	for _, r := range target.Recipients {
		if addrInFQDNSet(r.Address, allowedFQDNs) {
			return true
		}
	}
	// An authenticated sender may belong to the caller tenant even when the
	// envelope addresses are external; never trust the forgeable sender alone.
	owner, ownerErr := h.Platform.PlatformQueueAuthenticatedTenant(c.Request.Context(), store.PlatformQueueAuthenticatedTenantParams{
		Stream:   h.Stream,
		Instance: h.Stream + "/postfix",
		QueueID:  target.QueueID,
		Column4:  timeutil.Micro(time.Unix(target.ArrivalTime, 0)),
	})
	if ownerErr != nil && !errors.Is(ownerErr, pgx.ErrNoRows) {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return false
	}
	if ownerErr == nil && owner == tenantID {
		qctx, ctxErr := h.Platform.PlatformGetDeliveryQueueContext(c.Request.Context(), store.PlatformGetDeliveryQueueContextParams{
			Stream:   h.Stream,
			Instance: h.Stream + "/postfix",
			QueueID:  target.QueueID,
		})
		if ctxErr != nil && !errors.Is(ctxErr, pgx.ErrNoRows) {
			authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
			return false
		}
		if ctxErr == nil && addrInFQDNSet(qctx.AuthenticatedMailbox, allowedFQDNs) {
			return true
		}
	}
	authError(c, http.StatusForbidden, "DOMAIN_SCOPE_FORBIDDEN")
	return false
}

// queueEntryDeletableInScope enforces stricter ownership for destructive queue
// deletion: either verified authenticated sender ownership in an allowed domain,
// or every envelope recipient belonging to the admin's allowed domains.
func (h *DeliveryHandler) queueEntryDeletableInScope(c *gin.Context, tenantID int64, queueID string) bool {
	if h.Queue == nil || h.Platform == nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return false
	}
	snap, err := h.Queue.QueueSnapshot(c.Request.Context())
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return false
	}
	var target *agentd.QueueEntry
	for i := range snap.Entries {
		if snap.Entries[i].QueueID == queueID {
			target = &snap.Entries[i]
			break
		}
	}
	if target == nil {
		authError(c, http.StatusForbidden, "DOMAIN_SCOPE_FORBIDDEN")
		return false
	}
	allowedFQDNs, err := allowedQueueDomainFQDNs(c, h.Platform, tenantID)
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return false
	}
	owner, ownerErr := h.Platform.PlatformQueueAuthenticatedTenant(c.Request.Context(), store.PlatformQueueAuthenticatedTenantParams{
		Stream:   h.Stream,
		Instance: h.Stream + "/postfix",
		QueueID:  target.QueueID,
		Column4:  timeutil.Micro(time.Unix(target.ArrivalTime, 0)),
	})
	if ownerErr != nil && !errors.Is(ownerErr, pgx.ErrNoRows) {
		authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
		return false
	}
	if ownerErr == nil && owner == tenantID {
		qctx, ctxErr := h.Platform.PlatformGetDeliveryQueueContext(c.Request.Context(), store.PlatformGetDeliveryQueueContextParams{
			Stream:   h.Stream,
			Instance: h.Stream + "/postfix",
			QueueID:  target.QueueID,
		})
		if ctxErr != nil && !errors.Is(ctxErr, pgx.ErrNoRows) {
			authError(c, http.StatusServiceUnavailable, "QUEUE_UNAVAILABLE")
			return false
		}
		if ctxErr == nil && addrInFQDNSet(qctx.AuthenticatedMailbox, allowedFQDNs) {
			return true
		}
	}
	if len(target.Recipients) > 0 {
		allInScope := true
		for _, r := range target.Recipients {
			if !addrInFQDNSet(r.Address, allowedFQDNs) {
				allInScope = false
				break
			}
		}
		if allInScope {
			return true
		}
	}
	authError(c, http.StatusForbidden, "DOMAIN_SCOPE_FORBIDDEN")
	return false
}
