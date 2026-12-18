package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	domainMail "github.com/bushixiucai/urmail/internal/domain/mail"
	"github.com/bushixiucai/urmail/internal/domain/passwordwork"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/mail/validation"
	"github.com/bushixiucai/urmail/internal/store"
	"github.com/bushixiucai/urmail/internal/timeutil"
)

// MailboxStore defines the tenant mail management contract.
type MailboxStore interface {
	ListMailboxesByTenant(ctx context.Context, tenantID int64) ([]store.ListMailboxesByTenantRow, error)
	GetMailboxByID(ctx context.Context, arg store.GetMailboxByIDParams) (store.GetMailboxByIDRow, error)
	GetDomainByID(ctx context.Context, arg store.GetDomainByIDParams) (store.GetDomainByIDRow, error)
	CreateMailbox(ctx context.Context, arg store.CreateMailboxParams) (store.CreateMailboxRow, error)
	UpdateMailboxPassword(ctx context.Context, arg store.UpdateMailboxPasswordParams) (store.UpdateMailboxPasswordRow, error)
	UpdateMailboxQuota(ctx context.Context, arg store.UpdateMailboxQuotaParams) (store.UpdateMailboxQuotaRow, error)
	UpdateMailboxSettings(ctx context.Context, arg store.UpdateMailboxSettingsParams) (store.UpdateMailboxSettingsRow, error)
	DeleteMailbox(ctx context.Context, arg store.DeleteMailboxParams) error
	CountMailboxesByTenant(ctx context.Context, tenantID int64) (int64, error)
	ListMailboxesWithLegalHold(ctx context.Context, tenantID int64) ([]pgtype.Int8, error)
}

// MailboxHandler defines the tenant mail management contract.
type MailboxHandler struct {
	Store     MailboxStore
	Reconcile ReconcileTrigger
	Vault     interface{ DeleteMailbox(int64, int64) }
	// PlatformPool lets a mailbox password change reach the bound administrator's
	// derived credential (tenant scope cannot write public.users).
	PlatformPool *db.Pool
}

// NewMailboxHandler handles the tenant mail management request.
func NewMailboxHandler(s MailboxStore, r ReconcileTrigger) *MailboxHandler {
	return &MailboxHandler{Store: s, Reconcile: r}
}

// callerMayManageBoundAdmins enforces that credential or lifecycle changes to
// a mailbox do not take over (or lock out) an administrator bound to it unless
// the caller is a super administrator or strictly outranks that administrator.
func (h *MailboxHandler) callerMayManageBoundAdmins(c *gin.Context, mailboxID int64) bool {
	if h == nil || h.PlatformPool == nil || h.PlatformPool.Pool == nil || mailboxID <= 0 {
		return true
	}
	bound, err := boundAdminsForMailbox(c.Request.Context(), h.PlatformPool, mailboxID)
	if err != nil {
		zap.L().Error("load bound administrators for mailbox failed", zap.Int64("mailbox_id", mailboxID), zap.Error(err))
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "DB_ERROR"}})
		return false
	}
	if !callerOutranksBoundAdmins(c, bound) {
		authError(c, http.StatusForbidden, "FORBIDDEN")
		return false
	}
	return true
}

// Persistent credentials are revoked by the mailbox status trigger. Never
// open a second transaction here: it would wait on our own session row locks.
func (h *MailboxHandler) evictMailboxAfterCommit(c *gin.Context, tenantID, mailboxID int64) {
	if h.Vault != nil {
		middleware.AfterCommit(c, func() { h.Vault.DeleteMailbox(tenantID, mailboxID) })
	}
}

// Re-resolve authority after waiting for the tenant writer lock. The
// original permission check alone cannot detect a concurrent revocation.
func (h *MailboxHandler) checkBatchAuthority(c *gin.Context, tenantID int64, ids []int64) bool {
	raw, ok := middleware.QueriesFromCtx(c)
	if !ok {
		return true
	}
	queries, ok := raw.(*store.Queries)
	if !ok {
		authError(c, http.StatusInternalServerError, "DB_ERROR")
		return false
	}
	if _, err := queries.LockMailboxBatch(c.Request.Context(), store.LockMailboxBatchParams{TenantID: tenantID, MailboxIds: ids}); err != nil {
		authError(c, http.StatusInternalServerError, "DB_ERROR")
		return false
	}
	if current := middleware.GetAdminAccess(c); current != nil && h.PlatformPool != nil {
		actor, ok := middleware.GetUserID(c)
		if !ok || actor <= 0 || actor != current.UserID {
			authError(c, http.StatusForbidden, "FORBIDDEN")
			return false
		}
		fresh, err := middleware.NewPGAdminAccessStore(h.PlatformPool).LoadAdminAccess(c.Request.Context(), actor)
		if err != nil {
			authError(c, http.StatusServiceUnavailable, "DB_ERROR")
			return false
		}
		if fresh == nil || !rbac.HasPermission(fresh.IsSuperAdmin, fresh.Permissions, rbac.PermMailboxesWrite) {
			authError(c, http.StatusForbidden, "FORBIDDEN")
			return false
		}
		c.Set(middleware.ContextAdminAccess, fresh)
	}
	return true
}

// MailboxResponse is the explicit public shape of a mailbox. The password
// hash and the Sieve script stay server-side; display_name is flattened from
// the nullable column into a plain string or null.
type MailboxResponse struct {
	ID          int64     `json:"id"`
	DomainID    int64     `json:"domain_id"`
	LocalPart   string    `json:"local_part"`
	Address     string    `json:"address"`
	DisplayName *string   `json:"display_name"`
	QuotaBytes  int64     `json:"quota_bytes"`
	Status      string    `json:"status"`
	SendEnabled bool      `json:"send_enabled"`
	CreatedAt   time.Time `json:"created_at"`
}

func newMailboxResponse(m store.Mailboxes) MailboxResponse {
	return MailboxResponse{
		ID:          m.ID,
		DomainID:    m.DomainID,
		LocalPart:   m.LocalPart,
		Address:     m.Address,
		DisplayName: textPtr(m.DisplayName),
		QuotaBytes:  m.QuotaBytes,
		Status:      m.Status,
		SendEnabled: m.SendEnabled,
		CreatedAt:   timeutil.FromMicro(m.CreatedAt),
	}
}

// List handles the tenant mail management request.
func (h *MailboxHandler) List(c *gin.Context) {
	q := requestStore(c, h.Store)
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": gin.H{"code": "UNAUTHORIZED"}})
		return
	}

	mailboxes, err := q.ListMailboxesByTenant(c.Request.Context(), tenantID)
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "DB_ERROR"}})
		return
	}

	p := parsePageParams(c, 20)
	domainFilter := int64(0)
	if raw := strings.TrimSpace(c.Query("domain_id")); raw != "" && raw != "all" {
		if v, err := strconv.ParseInt(raw, 10, 64); err == nil && v > 0 {
			domainFilter = v
		}
	}

	items := make([]MailboxResponse, 0, len(mailboxes))
	for _, m := range mailboxes {
		if !domainAllowed(c, m.DomainID) {
			continue
		}
		if domainFilter > 0 && m.DomainID != domainFilter {
			continue
		}
		if p.Status != "" && p.Status != "all" && m.Status != p.Status {
			continue
		}
		if p.Query != "" {
			dn := ""
			if m.DisplayName.Valid {
				dn = strings.ToLower(m.DisplayName.String)
			}
			if !strings.Contains(strings.ToLower(m.Address), p.Query) &&
				(dn == "" || !strings.Contains(dn, p.Query)) {
				continue
			}
		}
		items = append(items, newMailboxResponse(store.Mailboxes{
			ID: m.ID, TenantID: m.TenantID, DomainID: m.DomainID, LocalPart: m.LocalPart, Address: m.Address,
			DisplayName: m.DisplayName, PasswordHash: m.PasswordHash, QuotaBytes: m.QuotaBytes, Status: m.Status,
			SendEnabled: m.SendEnabled, SieveScript: m.SieveScript, CreatedAt: m.CreatedAt, BytesUsed: m.BytesUsed,
			UsageMeasuredAt: m.UsageMeasuredAt, UsageError: m.UsageError, PasswordVersion: m.PasswordVersion,
			PasswordRevokePending: m.PasswordRevokePending, SieveMode: m.SieveMode,
		}))
	}

	paged, total := slicePage(items, p.Page, p.PageSize)
	c.JSON(http.StatusOK, gin.H{
		"mailboxes": paged,
		"total":     total,
		"page":      p.Page,
		"page_size": p.PageSize,
	})
}

// CreateMailboxRequest defines the tenant mail management contract.
type CreateMailboxRequest struct {
	DomainID    int64  `json:"domain_id" binding:"required"`
	LocalPart   string `json:"local_part" binding:"required"`
	Password    string `json:"password" binding:"required,min=12,max=256"`
	DisplayName string `json:"display_name"`
	QuotaBytes  int64  `json:"quota_bytes"` // 0 = unlimited or plan default
}

// Create handles the tenant mail management request.
func (h *MailboxHandler) Create(c *gin.Context) {
	q := requestStore(c, h.Store)
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": gin.H{"code": "UNAUTHORIZED"}})
		return
	}

	var req CreateMailboxRequest
	if err := c.ShouldBindJSON(&req); err != nil || passwordwork.ValidateNew(req.Password) != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
		return
	}
	if !requireDomainInScope(c, req.DomainID) {
		return
	}

	domain, err := q.GetDomainByID(c.Request.Context(), store.GetDomainByIDParams{
		TenantID: tenantID,
		ID:       req.DomainID,
	})
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"code": "DOMAIN_NOT_FOUND"}})
		return
	}

	local := strings.ToLower(strings.TrimSpace(req.LocalPart))
	if len(local) > 64 || !validation.LocalPartRegex.MatchString(local) || strings.ContainsAny(local, "*?/\\") || local == "." || local == ".." {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"code": "INVALID_LOCAL_PART", "message": "mailbox.invalid_local_part"},
		})
		return
	}
	if req.QuotaBytes < -1 {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
		return
	}
	if len(req.DisplayName) > 255 {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
		return
	}

	if !quotaCheck(c, requestStore[QuotaStore](c, nil), tenantID, "mailbox") {
		return
	}

	address := fmt.Sprintf("%s@%s", local, domain.Fqdn)
	// An address that already belongs to a console user (for example an
	// unbound administrator) is reserved: creating a mailbox with that address
	// must never let the mailbox owner claim the administrator account.
	if h.PlatformPool != nil && h.PlatformPool.Pool != nil {
		var reserved bool
		if err := h.PlatformPool.QueryRow(platformScoped(c.Request.Context()),
			`SELECT EXISTS(SELECT 1 FROM public.users WHERE lower(email) = lower($1))`, address,
		).Scan(&reserved); err != nil {
			if respondConstraintError(c, err) {
				return
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "DB_ERROR"}})
			return
		}
		if reserved {
			c.JSON(http.StatusConflict, gin.H{
				"error": gin.H{"code": "MAILBOX_CONFLICT", "message": "mailbox.already_exists"},
			})
			return
		}
	}
	hash, err := domainMail.HashPasswordContext(c.Request.Context(), req.Password)
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "HASH_FAILED"}})
		return
	}

	mailbox, err := q.CreateMailbox(c.Request.Context(), store.CreateMailboxParams{
		TenantID:     tenantID,
		DomainID:     domain.ID,
		LocalPart:    local,
		Address:      address,
		DisplayName:  pgtype.Text{String: req.DisplayName, Valid: req.DisplayName != ""},
		PasswordHash: hash,
		QuotaBytes:   req.QuotaBytes,
		Status:       "active",
		SendEnabled:  true,
	})
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusConflict, gin.H{
			"error": gin.H{"code": "MAILBOX_CONFLICT", "message": "mailbox.already_exists"},
		})
		return
	}

	if h.Reconcile != nil {
		middleware.AfterCommit(c, h.Reconcile.Trigger)
	}

	c.JSON(http.StatusCreated, gin.H{"mailbox": newMailboxResponse(store.Mailboxes{
		ID:                    mailbox.ID,
		TenantID:              mailbox.TenantID,
		DomainID:              mailbox.DomainID,
		LocalPart:             mailbox.LocalPart,
		Address:               mailbox.Address,
		DisplayName:           mailbox.DisplayName,
		PasswordHash:          mailbox.PasswordHash,
		QuotaBytes:            mailbox.QuotaBytes,
		Status:                mailbox.Status,
		SendEnabled:           mailbox.SendEnabled,
		SieveScript:           mailbox.SieveScript,
		CreatedAt:             mailbox.CreatedAt,
		BytesUsed:             mailbox.BytesUsed,
		UsageMeasuredAt:       mailbox.UsageMeasuredAt,
		UsageError:            mailbox.UsageError,
		PasswordVersion:       mailbox.PasswordVersion,
		PasswordRevokePending: mailbox.PasswordRevokePending,
		SieveMode:             mailbox.SieveMode,
	})})
}

// UpdatePasswordRequest defines the tenant mail management contract.
type UpdatePasswordRequest struct {
	Password string `json:"password" binding:"required,min=12,max=256"`
}

// UpdatePassword handles the tenant mail management request.
func (h *MailboxHandler) UpdatePassword(c *gin.Context) {
	q := requestStore(c, h.Store)
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": gin.H{"code": "UNAUTHORIZED"}})
		return
	}

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_ID"}})
		return
	}

	var req UpdatePasswordRequest
	if err := c.ShouldBindJSON(&req); err != nil || passwordwork.ValidateNew(req.Password) != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
		return
	}
	if existing, lookupErr := q.GetMailboxByID(c.Request.Context(), store.GetMailboxByIDParams{TenantID: tenantID, ID: id}); lookupErr == nil {
		if !requireDomainInScope(c, existing.DomainID) {
			return
		}
	}
	if !h.callerMayManageBoundAdmins(c, id) {
		return
	}

	hash, err := domainMail.HashPasswordContext(c.Request.Context(), req.Password)
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "HASH_FAILED"}})
		return
	}

	mailbox, err := q.UpdateMailboxPassword(c.Request.Context(), store.UpdateMailboxPasswordParams{
		TenantID:     tenantID,
		ID:           id,
		PasswordHash: hash,
	})
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"code": "MAILBOX_NOT_FOUND"}})
		return
	}

	if h.Vault != nil {
		middleware.AfterCommit(c, func() { h.Vault.DeleteMailbox(tenantID, id) })
	}
	if h.PlatformPool != nil {
		mirrorCtx, mirrorPassword := context.WithoutCancel(c.Request.Context()), req.Password
		middleware.AfterCommit(c, func() {
			if mirrorErr := mirrorMailboxPasswordToAdmins(mirrorCtx, h.PlatformPool, id, mirrorPassword); mirrorErr != nil {
				zap.L().Warn("mirror mailbox password to administrator failed; it self-heals on next login", zap.Int64("mailbox_id", id), zap.Error(mirrorErr))
			}
		})
	}
	c.JSON(http.StatusOK, gin.H{"mailbox": newMailboxResponse(store.Mailboxes{
		ID: mailbox.ID, TenantID: mailbox.TenantID, DomainID: mailbox.DomainID, LocalPart: mailbox.LocalPart, Address: mailbox.Address,
		DisplayName: mailbox.DisplayName, PasswordHash: mailbox.PasswordHash, QuotaBytes: mailbox.QuotaBytes, Status: mailbox.Status,
		SendEnabled: mailbox.SendEnabled, SieveScript: mailbox.SieveScript, CreatedAt: mailbox.CreatedAt, BytesUsed: mailbox.BytesUsed,
		UsageMeasuredAt: mailbox.UsageMeasuredAt, UsageError: mailbox.UsageError, PasswordVersion: mailbox.PasswordVersion,
		PasswordRevokePending: mailbox.PasswordRevokePending, SieveMode: mailbox.SieveMode,
	})})
}

// UpdateQuotaRequest defines the tenant mail management contract.
type UpdateQuotaRequest struct {
	QuotaBytes int64 `json:"quota_bytes" binding:"min=-1"`
}

// UpdateQuota handles the tenant mail management request.
func (h *MailboxHandler) UpdateQuota(c *gin.Context) {
	q := requestStore(c, h.Store)
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": gin.H{"code": "UNAUTHORIZED"}})
		return
	}

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_ID"}})
		return
	}

	var req UpdateQuotaRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
		return
	}
	if existing, lookupErr := q.GetMailboxByID(c.Request.Context(), store.GetMailboxByIDParams{TenantID: tenantID, ID: id}); lookupErr == nil {
		if !requireDomainInScope(c, existing.DomainID) {
			return
		}
	}

	mailbox, err := q.UpdateMailboxQuota(c.Request.Context(), store.UpdateMailboxQuotaParams{
		TenantID:   tenantID,
		ID:         id,
		QuotaBytes: req.QuotaBytes,
	})
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"code": "MAILBOX_NOT_FOUND"}})
		return
	}

	c.JSON(http.StatusOK, gin.H{"mailbox": newMailboxResponse(store.Mailboxes{
		ID: mailbox.ID, TenantID: mailbox.TenantID, DomainID: mailbox.DomainID, LocalPart: mailbox.LocalPart, Address: mailbox.Address,
		DisplayName: mailbox.DisplayName, PasswordHash: mailbox.PasswordHash, QuotaBytes: mailbox.QuotaBytes, Status: mailbox.Status,
		SendEnabled: mailbox.SendEnabled, SieveScript: mailbox.SieveScript, CreatedAt: mailbox.CreatedAt, BytesUsed: mailbox.BytesUsed,
		UsageMeasuredAt: mailbox.UsageMeasuredAt, UsageError: mailbox.UsageError, PasswordVersion: mailbox.PasswordVersion,
		PasswordRevokePending: mailbox.PasswordRevokePending, SieveMode: mailbox.SieveMode,
	})})
}

// Delete handles the tenant mail management request.
func (h *MailboxHandler) Delete(c *gin.Context) {
	q := requestStore(c, h.Store)
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": gin.H{"code": "UNAUTHORIZED"}})
		return
	}

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_ID"}})
		return
	}

	if existing, lookupErr := q.GetMailboxByID(c.Request.Context(), store.GetMailboxByIDParams{TenantID: tenantID, ID: id}); lookupErr == nil {
		if !requireDomainInScope(c, existing.DomainID) {
			return
		}
	}
	if !h.callerMayManageBoundAdmins(c, id) {
		return
	}

	// Compliance: a mailbox with archive entries under legal hold must not
	// be deleted.
	held, err := mailboxUnderLegalHold(c, q, tenantID, id)
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "DB_ERROR"}})
		return
	}
	if held {
		c.JSON(http.StatusForbidden, gin.H{
			"error": gin.H{"code": "LEGAL_HOLD", "message": "error.LEGAL_HOLD"},
		})
		return
	}

	if err := q.DeleteMailbox(c.Request.Context(), store.DeleteMailboxParams{
		TenantID: tenantID,
		ID:       id,
	}); err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "DELETE_FAILED"}})
		return
	}
	h.evictMailboxAfterCommit(c, tenantID, id)

	if h.Reconcile != nil {
		middleware.AfterCommit(c, h.Reconcile.Trigger)
	}

	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// UpdateMailboxSettingsRequest defines the tenant mail management contract.
type UpdateMailboxSettingsRequest struct {
	DisplayName *string `json:"display_name"`
	Status      string  `json:"status"`
	SendEnabled *bool   `json:"send_enabled"`
}

// UpdateSettings handles the tenant mail management request.
func (h *MailboxHandler) UpdateSettings(c *gin.Context) {
	q := requestStore(c, h.Store)
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": gin.H{"code": "UNAUTHORIZED"}})
		return
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_ID"}})
		return
	}
	current, err := q.GetMailboxByID(c.Request.Context(), store.GetMailboxByIDParams{TenantID: tenantID, ID: id})
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"code": "MAILBOX_NOT_FOUND"}})
		return
	}
	if !requireDomainInScope(c, current.DomainID) {
		return
	}
	var req UpdateMailboxSettingsRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
		return
	}
	status := req.Status
	if status == "" {
		status = current.Status
	}
	if status != "active" && status != "disabled" {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
		return
	}
	display := current.DisplayName
	if req.DisplayName != nil {
		value := strings.TrimSpace(*req.DisplayName)
		switch {
		case value == "":
			display = pgtype.Text{}
		case len(value) > 255:
			c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
			return
		default:
			display = pgtype.Text{String: value, Valid: true}
		}
	}
	sendEnabled := current.SendEnabled
	if req.SendEnabled != nil {
		sendEnabled = *req.SendEnabled
	}
	if status != "active" && !h.callerMayManageBoundAdmins(c, id) {
		return
	}
	updated, err := q.UpdateMailboxSettings(c.Request.Context(), store.UpdateMailboxSettingsParams{
		TenantID: tenantID, ID: id, DisplayName: display, Status: status, SendEnabled: sendEnabled,
	})
	if err != nil {
		if respondConstraintError(c, err) {
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "DB_ERROR"}})
		return
	}
	if status != "active" {
		h.evictMailboxAfterCommit(c, tenantID, id)
	}
	if h.Reconcile != nil {
		middleware.AfterCommit(c, h.Reconcile.Trigger)
	}
	c.JSON(http.StatusOK, gin.H{"mailbox": MailboxResponse{
		ID: updated.ID, DomainID: updated.DomainID, LocalPart: updated.LocalPart,
		Address: updated.Address, DisplayName: textPtr(updated.DisplayName),
		QuotaBytes: updated.QuotaBytes, Status: updated.Status,
		SendEnabled: updated.SendEnabled, CreatedAt: timeutil.FromMicro(updated.CreatedAt),
	}})
}

// BatchMailboxesRequest defines batch operations on mailboxes.
type BatchMailboxesRequest struct {
	Action     string  `json:"action" binding:"required"`
	IDs        []int64 `json:"ids" binding:"required,min=1,max=100"`
	QuotaBytes *int64  `json:"quota_bytes"`
}

// Batch executes enable, disable, set_quota, or delete across up to 100 authorized mailboxes.
func (h *MailboxHandler) Batch(c *gin.Context) {
	q := requestStore(c, h.Store)
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": gin.H{"code": "UNAUTHORIZED"}})
		return
	}
	var req BatchMailboxesRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
		return
	}
	switch req.Action {
	case "enable", "disable", "delete":
	case "set_quota":
		if req.QuotaBytes == nil || *req.QuotaBytes < -1 {
			c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
			return
		}
	default:
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "INVALID_PARAMS"}})
		return
	}

	if !h.checkBatchAuthority(c, tenantID, req.IDs) {
		return
	}
	heldSet := map[int64]bool{}
	if req.Action == "delete" {
		heldIDs, err := q.ListMailboxesWithLegalHold(c.Request.Context(), tenantID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "DB_ERROR"}})
			return
		}
		for _, hID := range heldIDs {
			if hID.Valid {
				heldSet[hID.Int64] = true
			}
		}
	}

	var affected int
	targets := make([]store.GetMailboxByIDRow, 0, len(req.IDs))
	skippedIDs := make([]int64, 0)
	seen := make(map[int64]bool, len(req.IDs))
	for _, id := range req.IDs {
		if id <= 0 || seen[id] {
			continue
		}
		seen[id] = true
		mb, err := q.GetMailboxByID(c.Request.Context(), store.GetMailboxByIDParams{TenantID: tenantID, ID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			skippedIDs = append(skippedIDs, id)
			continue
		}
		if err != nil {
			authError(c, http.StatusInternalServerError, "DB_ERROR")
			return
		}
		if !domainAllowed(c, mb.DomainID) {
			c.JSON(http.StatusForbidden, gin.H{"error": gin.H{"code": "DOMAIN_SCOPE_FORBIDDEN", "message": "error.DOMAIN_SCOPE_FORBIDDEN"}})
			return
		}
		if req.Action == "disable" || req.Action == "delete" {
			if !h.callerMayManageBoundAdmins(c, id) {
				return
			}
		}
		targets = append(targets, mb)
	}
	// No side effects until every target has passed its scope and hierarchy checks.
	for _, mb := range targets {
		id := mb.ID
		switch req.Action {
		case "enable", "disable":
			status := "active"
			if req.Action == "disable" {
				status = "disabled"
			}
			if _, err := q.UpdateMailboxSettings(c.Request.Context(), store.UpdateMailboxSettingsParams{
				TenantID:    tenantID,
				ID:          id,
				DisplayName: mb.DisplayName,
				Status:      status,
				SendEnabled: mb.SendEnabled,
			}); err != nil {
				authError(c, http.StatusInternalServerError, "DB_ERROR")
				return
			}
			if req.Action == "disable" {
				h.evictMailboxAfterCommit(c, tenantID, id)
			}
			affected++
		case "set_quota":
			if _, err := q.UpdateMailboxQuota(c.Request.Context(), store.UpdateMailboxQuotaParams{
				TenantID:   tenantID,
				ID:         id,
				QuotaBytes: *req.QuotaBytes,
			}); err != nil {
				authError(c, http.StatusInternalServerError, "DB_ERROR")
				return
			}
			affected++
		case "delete":
			if heldSet[id] {
				skippedIDs = append(skippedIDs, id)
				continue
			}
			if err := q.DeleteMailbox(c.Request.Context(), store.DeleteMailboxParams{
				TenantID: tenantID,
				ID:       id,
			}); err != nil {
				authError(c, http.StatusInternalServerError, "DB_ERROR")
				return
			}
			h.evictMailboxAfterCommit(c, tenantID, id)
			affected++
		}
	}

	if affected > 0 && h.Reconcile != nil {
		middleware.AfterCommit(c, h.Reconcile.Trigger)
	}
	c.JSON(http.StatusOK, gin.H{
		"affected":    affected,
		"skipped_ids": skippedIDs,
	})
}
