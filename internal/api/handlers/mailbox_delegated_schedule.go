package handlers

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxschedule"
	"github.com/bushixiucai/urmail/internal/store"
)

func delegatedScheduleJSON(row store.MailboxScheduledSends, prefix string) gin.H {
	result := scheduledSendJSON(row)
	result["draft_uid_validity"] = row.DraftUidvalidity
	result["server_time"] = time.Now().UTC().Format(time.RFC3339Nano)
	result["key"] = strings.TrimPrefix(row.IdempotencyKey, prefix)
	result["cancelled"] = row.Status == "cancelled" //nolint:misspell // Protocol status.
	return result
}

func (h *PluginMailInternalHandler) allowSchedule(c *gin.Context, pluginID string, linkID, mailboxID int64) bool {
	allowed, err := DelegatedMailAllowed(c.Request.Context(), h.PlatformPool, pluginID, linkID, mailboxID)
	if err != nil {
		authError(c, 503, "MAIL_POLICY_UNAVAILABLE")
		return false
	}
	if !allowed {
		authError(c, 403, "MAILBOX_AUTHORIZATION_DENIED")
		return false
	}
	return true
}

func (h *PluginMailInternalHandler) queryDelegated(c *gin.Context, pluginID string, linkID, mailboxID int64, key string, cancel bool) {
	if (key != "" || cancel) && !validScheduleKey(key) {
		authError(c, 400, "SCHEDULE_IDEMPOTENCY_REQUIRED")
		return
	}
	if !h.allowSchedule(c, pluginID, linkID, mailboxID) {
		return
	}
	ctx := platformCtx(c)
	prefix := mailboxschedule.DelegatedPrefix(pluginID, linkID)
	q := db.Queries(h.PlatformPool.Pool)
	if key == "" {
		rows, err := q.PlatformListDelegatedSchedules(ctx, store.PlatformListDelegatedSchedulesParams{TenantID: 1, MailboxID: mailboxID, KeyPrefix: prefix})
		if err != nil {
			authError(c, 503, "DB_ERROR")
			return
		}
		items := make([]gin.H, 0, len(rows))
		for _, r := range rows {
			items = append(items, delegatedScheduleJSON(store.MailboxScheduledSends{ID: r.ID, DraftFolder: r.DraftFolder, DraftUid: r.DraftUid, DraftUidvalidity: r.DraftUidvalidity, SendAt: r.SendAt, NextAttemptAt: r.NextAttemptAt, Status: r.Status, Attempts: r.Attempts, SentAt: r.SentAt, LastError: r.LastError, SentCopyState: r.SentCopyState, IdempotencyKey: r.IdempotencyKey, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt}, prefix))
		}
		c.JSON(http.StatusOK, gin.H{"items": items, "server_time": time.Now().UTC().Format(time.RFC3339Nano)})
		return
	}
	arg := store.PlatformGetMailboxScheduledSendByKeyParams{TenantID: 1, MailboxID: mailboxID, IdempotencyKey: prefix + key}
	row, err := q.PlatformGetMailboxScheduledSendByKey(ctx, arg)
	if err == nil && cancel {
		row, err = q.PlatformCancelMailboxScheduledSend(ctx, store.PlatformCancelMailboxScheduledSendParams{TenantID: 1, MailboxID: mailboxID, ID: row.ID})
		// A concurrent worker crossed the SMTP boundary. Return its current
		// status, never an optimistic acknowledgement of cancellation.
		if errors.Is(err, pgx.ErrNoRows) {
			row, err = q.PlatformGetMailboxScheduledSendByKey(ctx, arg)
		}
	}
	if errors.Is(err, pgx.ErrNoRows) {
		authError(c, 404, "NOT_FOUND")
		return
	}
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	c.JSON(http.StatusOK, delegatedScheduleJSON(row, prefix))
}

func (h *PluginMailInternalHandler) enqueueDelegated(c *gin.Context, pluginID string, linkID, mailboxID int64, key string, out mailbox.Outgoing, input pluginQueueRequest) {
	if !validScheduleKey(key) {
		authError(c, 400, "SCHEDULE_IDEMPOTENCY_REQUIRED")
		return
	}
	if !h.allowSchedule(c, pluginID, linkID, mailboxID) {
		return
	}
	if h.Secrets == nil || h.Dialer == nil {
		authError(c, 503, "WEBMAIL_DISABLED")
		return
	}
	ctx := platformCtx(c)
	prefix := mailboxschedule.DelegatedPrefix(pluginID, linkID)
	scoped := prefix + key
	if input.Action == "draft_save" {
		scoped = "autosave:" + scoped
	}
	q := db.Queries(h.PlatformPool.Pool)
	raw, err := json.Marshal(out)
	if err != nil {
		authError(c, 400, "INVALID_PARAMS")
		return
	}
	if input.DraftUID != 0 {
		raw = append(raw, []byte(fmt.Sprintf(":%d:%d", input.DraftUID, input.DraftValidity))...)
	}
	sum := sha256.Sum256(raw)
	digest := hex.EncodeToString(sum[:])
	reply := func(row store.MailboxScheduledSends) {
		if row.RequestHash != digest {
			authError(c, 409, "SCHEDULE_CONFLICT")
			return
		}
		c.JSON(http.StatusOK, delegatedScheduleJSON(row, prefix))
	}
	arg := store.PlatformGetMailboxScheduledSendByKeyParams{TenantID: 1, MailboxID: mailboxID, IdempotencyKey: scoped}
	row, err := q.PlatformGetMailboxScheduledSendByKey(ctx, arg)
	if err == nil {
		reply(row)
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		authError(c, 503, "DB_ERROR")
		return
	}
	auth, err := q.PlatformDelegatedScheduleCredential(ctx, store.PlatformDelegatedScheduleCredentialParams{TenantID: 1, MailboxID: mailboxID, PluginID: pluginID, ID: linkID})
	if err != nil || auth.SealedSecret == "" {
		authError(c, 403, "MAILBOX_AUTHORIZATION_DENIED")
		return
	}
	if out.From != "" && !strings.EqualFold(normalizeFromCandidate(out.From), auth.Address) {
		authError(c, 403, "MAILBOX_FROM_NOT_AUTHORIZED")
		return
	}
	password, err := h.Secrets.DecryptString(auth.SealedSecret)
	if err != nil || password == "" {
		authError(c, 403, "MAILBOX_REAUTH_REQUIRED")
		return
	}
	client, err := h.Dialer.Dial(ctx, auth.Address, password)
	if err != nil {
		authError(c, 502, "IMAP_UNAVAILABLE")
		return
	}
	defer func() { _ = client.Close() }()
	owner := mailbox.Session{TenantID: 1, MailboxID: mailboxID, Address: auth.Address}
	native := MailboxNativeHandler{Pool: h.PlatformPool, SelfSettings: h.SelfSettings, Secrets: h.Secrets, HookInvoker: h.HookInvoker}
	identity, ok := native.deliveryIdentity(c, owner, auth.Address)
	if !ok {
		return
	}
	out.From = identity.Header
	// The durable APPEND journal resolves a response lost before queue
	// insertion. Replaying a key with changed content never appends again.
	draftKey := sha256.Sum256([]byte("delegated-draft:" + scoped))
	source := mailboxDraftRequest{UID: input.DraftUID, UIDValidity: input.DraftValidity, delegatedOwner: prefix}
	if !h.prepareDraftSource(c, client, owner, source, input.DraftVersion) {
		return
	}
	draft, ok := native.saveDraftWithKey(c, client, owner, source, out, hex.EncodeToString(draftKey[:]), digest)
	if !ok {
		return
	}
	if input.Action == "draft_save" {
		h.returnDelegatedDraft(c, owner, prefix, draft, nil)
		return
	}
	if h.MaySend != nil {
		allowed, e := h.MaySend(ctx, 1, mailboxID)
		if e != nil {
			authError(c, 503, "MAIL_POLICY_UNAVAILABLE")
			return
		}
		if !allowed {
			authError(c, 403, "MAIL_SENDING_SUSPENDED")
			return
		}
	}
	identity.Apply(&out)
	// The internal caller's address belongs to the gateway, not the author.
	if !runComposeCheck(c, h.HookInvoker, owner, "", &out, false) {
		return
	}
	sealed, err := mailboxschedule.SealCredential(h.Secrets, password, identity)
	if err != nil || sealed == "" {
		authError(c, 503, "WEBMAIL_DISABLED")
		return
	}
	req := mailboxScheduleRequest{DraftUID: draft.UID, DraftUIDValidity: draft.UIDValidity, UndoSeconds: 5}
	native.persistSchedule(c, owner, client, draft.Folder, req, time.Time{}, sealed, scoped, digest, reply)
}
