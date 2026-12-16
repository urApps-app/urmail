package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/db/isolation"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/store"
)

// MasterDialAuditEvent captures non-sensitive metadata for Dovecot master-user
// IMAP dials and SMTP submissions (M0-A3 §1.1). Never contains tokens or content.
type MasterDialAuditEvent struct {
	Event        string `json:"event"`
	TenantID     int64  `json:"tenant_id"`
	MailboxID    int64  `json:"mailbox_id"`
	Source       string `json:"source"`
	ClientID     string `json:"client_id,omitempty"`
	DeviceIDHash string `json:"device_id_hash,omitempty"`
	JTIPrefix    string `json:"jti_prefix,omitempty"`
}

// MailboxOAuthRevoker revokes all active OAuth tokens for a mailbox on credential change.
type MailboxOAuthRevoker interface {
	RevokeMailboxTokens(ctx context.Context, tenantID, mailboxID int64) (int64, error)
}

type masterAddressCacheKey struct {
	tenantID  int64
	mailboxID int64
	address   string
}

type activeMailboxAddressCache struct {
	mu      sync.RWMutex
	entries map[masterAddressCacheKey]time.Time
}

func (c *activeMailboxAddressCache) get(key masterAddressCacheKey, now time.Time) bool {
	c.mu.RLock()
	exp, ok := c.entries[key]
	c.mu.RUnlock()
	return ok && now.Before(exp)
}

func (c *activeMailboxAddressCache) put(key masterAddressCacheKey, exp time.Time) {
	c.mu.Lock()
	if c.entries == nil {
		c.entries = make(map[masterAddressCacheKey]time.Time)
	}
	if len(c.entries) >= 4096 {
		clear(c.entries)
	}
	c.entries[key] = exp
	c.mu.Unlock()
}

var (
	masterAuditQueueOnce sync.Once
	masterAuditQueue     chan masterAuditJob
)

type masterAuditJob struct {
	pool  *db.Pool
	event MasterDialAuditEvent
}

func enqueueMasterAudit(pool *db.Pool, ev MasterDialAuditEvent) {
	if pool == nil || pool.Pool == nil {
		return
	}
	masterAuditQueueOnce.Do(func() {
		masterAuditQueue = make(chan masterAuditJob, 1024)
		go func() {
			for job := range masterAuditQueue {
				writeMasterAuditRow(job.pool, job.event)
			}
		}()
	})
	select {
	case masterAuditQueue <- masterAuditJob{pool: pool, event: ev}:
	default:
		// Non-blocking: never stall IMAP/SMTP if audit sink is saturated.
	}
}

func writeMasterAuditRow(pool *db.Pool, ev MasterDialAuditEvent) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	ctx = isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform})
	detail, err := json.Marshal(ev)
	if err != nil {
		return
	}
	q := db.Queries(pool.Pool)
	_, _ = q.CreateAuditLog(ctx, store.CreateAuditLogParams{
		TenantID:   pgtype.Int8{Int64: ev.TenantID, Valid: ev.TenantID > 0},
		Action:     ev.Event,
		TargetType: pgtype.Text{String: "mailbox", Valid: true},
		TargetID:   pgtype.Text{String: strconv.FormatInt(ev.MailboxID, 10), Valid: ev.MailboxID > 0},
		Detail:     detail,
	})
}

func hashDeviceIDForAudit(deviceID string) string {
	deviceID = strings.TrimSpace(deviceID)
	if deviceID == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(deviceID))
	return hex.EncodeToString(sum[:8])
}

func buildMasterAuditEvent(c *gin.Context, p principal.Principal, eventName string) MasterDialAuditEvent {
	ev := MasterDialAuditEvent{
		Event:     eventName,
		TenantID:  p.TenantID,
		MailboxID: p.MailboxID,
		Source:    "session",
	}
	if info, ok := middleware.GetOAuthInfo(c); ok {
		ev.Source = "oauth"
		ev.ClientID = info.ClientID
		ev.DeviceIDHash = hashDeviceIDForAudit(info.DeviceID)
		if c != nil {
			if prefix, ok := c.Get(middleware.ContextOAuthJTIPrefix); ok {
				ev.JTIPrefix, _ = prefix.(string)
			}
		}
	} else if p.AuthType == principal.AuthTypeOAuth {
		ev.Source = "oauth"
	} else if p.AuthType == "plugin" {
		ev.Source = "plugin"
	}
	return ev
}

func (h *MailboxNativeHandler) emitMasterAudit(c *gin.Context, p principal.Principal, eventName string) {
	ev := buildMasterAuditEvent(c, p, eventName)
	if h.MasterAuditFunc != nil {
		h.MasterAuditFunc(ev)
		return
	}
	enqueueMasterAudit(h.Pool, ev)
}

func (h *MailboxNativeHandler) resolveMasterCredentials() (masterUser, masterSecret string) {
	masterSecret = strings.TrimSpace(os.Getenv("URMAIL_DOVECOT_MASTER_SECRET"))
	if masterSecret == "" && h.Secrets != nil {
		if deriver, ok := h.Secrets.(interface{ DeriveKey(string) []byte }); ok {
			if derived := deriver.DeriveKey("urmail-dovecot-master-user-v1"); len(derived) > 0 {
				masterSecret = hex.EncodeToString(derived)
			}
		}
	}
	if masterSecret == "" {
		return "", ""
	}
	masterUser = strings.TrimSpace(os.Getenv("URMAIL_DOVECOT_MASTER_USER"))
	if masterUser == "" {
		masterUser = "urmail-master"
	}
	return masterUser, masterSecret
}

func (h *MailboxNativeHandler) checkActiveMailboxAddress(ctx context.Context, p principal.Principal, targetAddress string) bool {
	if p.TenantID <= 0 || p.MailboxID <= 0 {
		return false
	}
	norm := strings.ToLower(strings.TrimSpace(targetAddress))
	if norm == "" {
		return false
	}
	if h.Pool == nil || h.Pool.Pool == nil {
		return false
	}
	key := masterAddressCacheKey{tenantID: p.TenantID, mailboxID: p.MailboxID, address: norm}
	now := time.Now()
	if h.masterAddrCache.get(key, now) {
		return true
	}
	var exists int
	err := h.Pool.Pool.QueryRow(
		isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform}),
		`SELECT 1
		 FROM public.mailboxes
		 WHERE id = $1
		   AND tenant_id = $2
		   AND lower(address) = $3
		   AND status = 'active'`,
		p.MailboxID, p.TenantID, norm,
	).Scan(&exists)
	if err != nil || exists != 1 {
		return false
	}
	h.masterAddrCache.put(key, now.Add(30*time.Second))
	return true
}

// PGMailboxIdentityLookup verifies active mailbox + domain readiness against PostgreSQL
// for OAuth 2.1 member requests (matching Dovecot password_query conditions).
type PGMailboxIdentityLookup struct {
	Pool *db.Pool
}

// GetActiveMailboxIdentity returns the active mailbox identity or middleware.ErrMailboxInactive.
func (l PGMailboxIdentityLookup) GetActiveMailboxIdentity(ctx context.Context, tenantID, mailboxID int64) (middleware.MailboxIdentity, error) {
	if l.Pool == nil || l.Pool.Pool == nil {
		return middleware.MailboxIdentity{}, middleware.ErrMailboxInactive
	}
	var ident middleware.MailboxIdentity
	err := l.Pool.Pool.QueryRow(
		isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform}),
		`SELECT m.tenant_id,
		        m.id,
		        m.address,
		        m.status,
		        (t.status = 'active' AND d.status = 'active' AND urmail_domain_mail_ready(d.tenant_id, d.id)) AS mail_ready,
		        COALESCE(ap.id, 0)
		 FROM public.mailboxes m
		 JOIN public.tenants t ON t.id = m.tenant_id
		 JOIN public.domains d ON d.tenant_id = m.tenant_id AND d.id = m.domain_id
		 LEFT JOIN mailbox.account_profiles ap ON ap.tenant_id = m.tenant_id AND ap.primary_mailbox_id = m.id
		 WHERE m.tenant_id = $1 AND m.id = $2`,
		tenantID, mailboxID,
	).Scan(
		&ident.TenantID,
		&ident.MailboxID,
		&ident.Address,
		&ident.Status,
		&ident.MailReady,
		&ident.AccountProfileID,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return middleware.MailboxIdentity{}, middleware.ErrMailboxInactive
		}
		return middleware.MailboxIdentity{}, err
	}
	if ident.Status != "active" || !ident.MailReady {
		return ident, middleware.ErrMailboxInactive
	}
	return ident, nil
}
