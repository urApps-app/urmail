package handlers

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/db"
)

const (
	// HeaderDovecotPushSecret authenticates Dovecot OX push_notification callbacks
	// when sent via HTTP header (Basic Auth password is also accepted for native Dovecot ox driver).
	HeaderDovecotPushSecret = "X-Urmail-Dovecot-Push-Secret" //nolint:gosec // HTTP header name, not a credential.

	// OutboxEventClientMailChanged is emitted into integration.outbox_events when
	// Dovecot reports a new message or flag change via push_notification.
	OutboxEventClientMailChanged = "client.mail_changed"

	// PGChannelClientEvents is the PostgreSQL NOTIFY channel consumed by ClientEventBroker.
	PGChannelClientEvents = "urmail_client_events"
)

// DovecotPushTarget holds non-PII IDs resolved for a Dovecot mailbox notification.
type DovecotPushTarget struct {
	TenantID         int64
	MailboxID        int64
	AccountProfileID int64
}

// DovecotPushStore resolves mailbox IDs and records client.mail_changed outbox + PG NOTIFY.
type DovecotPushStore interface {
	ResolveAndNotifyMailChanged(ctx context.Context, userEmail, folder, event string) (DovecotPushTarget, bool, error)
}

// PGDovecotPushStore implements DovecotPushStore against PostgreSQL.
type PGDovecotPushStore struct {
	Platform *db.Pool
}

// ResolveAndNotifyMailChanged resolves (tenant_id, mailbox_id, account_profile_id) for userEmail,
// inserts an integration.outbox_events row ('client.mail_changed'), and emits pg_notify('urmail_client_events').
// Payloads carry IDs and folder/event metadata only (zero message content or email address).
func (s *PGDovecotPushStore) ResolveAndNotifyMailChanged(ctx context.Context, userEmail, folder, event string) (DovecotPushTarget, bool, error) {
	if s == nil || s.Platform == nil {
		return DovecotPushTarget{}, false, errors.New("dovecot push store unavailable")
	}
	email := strings.ToLower(strings.TrimSpace(userEmail))
	if email == "" {
		return DovecotPushTarget{}, false, nil
	}

	tx, err := s.Platform.Begin(ctx)
	if err != nil {
		return DovecotPushTarget{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var (
		target DovecotPushTarget
		profID pgtype.Int8
	)
	err = tx.QueryRow(ctx, `
		SELECT m.tenant_id, m.id, ap.id
		FROM public.mailboxes m
		LEFT JOIN mailbox.account_profiles ap
		       ON ap.tenant_id = m.tenant_id AND ap.primary_mailbox_id = m.id
		WHERE lower(m.address) = $1
		  AND m.status = 'active'
		LIMIT 1
	`, email).Scan(&target.TenantID, &target.MailboxID, &profID)
	if errors.Is(err, pgx.ErrNoRows) {
		return DovecotPushTarget{}, false, nil
	}
	if err != nil {
		return DovecotPushTarget{}, false, err
	}
	if profID.Valid {
		target.AccountProfileID = profID.Int64
	}

	outboxPayload, err := json.Marshal(map[string]any{
		"tenant_id":          target.TenantID,
		"mailbox_id":         target.MailboxID,
		"account_profile_id": target.AccountProfileID,
		"folder":             folder,
		"event":              event,
	})
	if err != nil {
		return DovecotPushTarget{}, false, err
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO integration.outbox_events (tenant_id, event_type, payload)
		VALUES ($1, $2, $3::jsonb)
	`, target.TenantID, OutboxEventClientMailChanged, outboxPayload); err != nil {
		return DovecotPushTarget{}, false, err
	}

	notifyPayload := fmt.Sprintf("%d:%d:mail", target.TenantID, target.MailboxID)
	if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, PGChannelClientEvents, notifyPayload); err != nil {
		return DovecotPushTarget{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return DovecotPushTarget{}, false, err
	}
	return target, true, nil
}

// DovecotPushHandler handles POST /api/v1/internal/dovecot/push callbacks from Dovecot's
// ox push_notification driver.
type DovecotPushHandler struct {
	Secret        string
	Store         DovecotPushStore
	OnMailChanged func(target DovecotPushTarget, folder, event string)
	Logger        *zap.Logger
}

type dovecotOXPushRequest struct {
	User    string `json:"user"`
	Mailbox string `json:"mailbox"`
	Folder  string `json:"folder"`
	Event   string `json:"event"`
}

// Handle validates URMAIL_DOVECOT_PUSH_SECRET and enqueues client.mail_changed + pg_notify.
func (h *DovecotPushHandler) Handle(c *gin.Context) {
	if h == nil || strings.TrimSpace(h.Secret) == "" {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "DOVECOT_PUSH_UNCONFIGURED"})
		return
	}
	if !h.authorize(c.Request) {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "INVALID_PUSH_SECRET"})
		return
	}

	var req dovecotOXPushRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"code": "INVALID_PAYLOAD"})
		return
	}
	user := strings.TrimSpace(req.User)
	if user == "" {
		c.JSON(http.StatusBadRequest, gin.H{"code": "USER_REQUIRED"})
		return
	}
	folder := strings.TrimSpace(req.Mailbox)
	if folder == "" {
		folder = strings.TrimSpace(req.Folder)
	}
	if folder == "" {
		folder = "INBOX"
	}
	event := strings.TrimSpace(req.Event)
	if event == "" {
		event = "MessageNew"
	}

	if h.Store == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "STORE_UNAVAILABLE"})
		return
	}
	target, found, err := h.Store.ResolveAndNotifyMailChanged(c.Request.Context(), user, folder, event)
	if err != nil {
		if h.Logger != nil {
			h.Logger.Warn("dovecot push callback failed", zap.Error(err))
		}
		c.JSON(http.StatusInternalServerError, gin.H{"code": "PUSH_NOTIFY_FAILED"})
		return
	}
	if !found {
		c.Status(http.StatusNoContent)
		return
	}
	if h.OnMailChanged != nil {
		h.OnMailChanged(target, folder, event)
	}
	c.JSON(http.StatusAccepted, gin.H{
		"status":     "accepted",
		"mailbox_id": target.MailboxID,
	})
}

func (h *DovecotPushHandler) authorize(r *http.Request) bool {
	expected := []byte(strings.TrimSpace(h.Secret))
	if len(expected) == 0 {
		return false
	}
	if hdr := strings.TrimSpace(r.Header.Get(HeaderDovecotPushSecret)); hdr != "" {
		return subtle.ConstantTimeCompare([]byte(hdr), expected) == 1
	}
	if _, pass, ok := r.BasicAuth(); ok && pass != "" {
		return subtle.ConstantTimeCompare([]byte(pass), expected) == 1
	}
	return false
}
