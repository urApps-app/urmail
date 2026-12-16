package handlers

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxschedule"
	"github.com/bushixiucai/urmail/internal/mailboxsend"
	"github.com/bushixiucai/urmail/internal/store"
	"github.com/bushixiucai/urmail/internal/timeutil"
)

func lockWebSchedule(c *gin.Context, q *store.Queries, s mailbox.Session) bool {
	address, err := q.PlatformLockWebScheduleAuthority(platformCtx(c), store.PlatformLockWebScheduleAuthorityParams{TenantID: s.TenantID, MailboxID: s.MailboxID, TokenHash: s.TokenHash})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		authError(c, 503, "DB_ERROR")
		return false
	}
	if err != nil || address != s.Address {
		authError(c, 403, "MAILBOX_AUTHORIZATION_DENIED")
		return false
	}
	return true
}

// ReviewScheduledSend reauthorizes only a previously paused, unsubmitted web
// intention. Reconstruct the preview on both requests, including hidden Bcc.
func (h *MailboxNativeHandler) ReviewScheduledSend(c *gin.Context) {
	if !h.requireEnabled(c) {
		return
	}
	c.Header("Cache-Control", "private, no-store")
	owner, ok := middleware.GetMailboxSession(c)
	if !ok {
		authError(c, 401, "MAILBOX_AUTHORIZATION_DENIED")
		return
	}
	if !h.WebScheduleGrants || h.Pool == nil || h.Secrets == nil || h.resolveMasterDialer(c, owner.Address) == nil {
		authError(c, 503, "WEBMAIL_DISABLED")
		return
	}
	id, e := strconv.ParseInt(c.Param("id"), 10, 64)
	var req struct {
		Proof   string `json:"proof"`
		SendAt  string `json:"send_at"`
		Confirm bool   `json:"confirm"`
	}
	if e != nil || id < 1 || c.ShouldBindJSON(&req) != nil {
		authError(c, 400, "INVALID_PARAMS")
		return
	}
	ctx := platformCtx(c)
	q := db.Queries(h.Pool)
	row, err := q.PlatformGetMailboxScheduledSend(ctx, store.PlatformGetMailboxScheduledSendParams{ID: id, TenantID: owner.TenantID, MailboxID: owner.MailboxID})
	if errors.Is(err, pgx.ErrNoRows) {
		authError(c, 404, "NOT_FOUND")
		return
	}
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	if row.Status != "review" || !validScheduleKey(row.IdempotencyKey) {
		authError(c, 409, "SCHEDULE_CONFLICT")
		return
	}
	if h.MaySend != nil {
		allowed, e := h.MaySend(ctx, owner.TenantID, owner.MailboxID)
		if e != nil {
			authError(c, 503, "MAIL_POLICY_UNAVAILABLE")
			return
		}
		if !allowed {
			authError(c, 403, "MAIL_SENDING_SUSPENDED")
			return
		}
	}
	old, err := mailboxschedule.ReviewIdentity(h.Secrets, row, owner.Address)
	if err != nil {
		authError(c, 409, "DRAFT_CHANGED")
		return
	}
	client, _, ok := h.dialIMAP(c)
	if !ok {
		return
	}
	defer func() { _ = client.Close() }()
	folder, e := existingDrafts(ctx, client)
	if e != nil || folder != row.DraftFolder {
		authError(c, 409, "DRAFT_CHANGED")
		return
	}
	validity, err := client.FolderUIDValidity(ctx, folder)
	if err != nil || validity == 0 || int64(validity) != row.DraftUidvalidity {
		authError(c, 409, "DRAFT_CHANGED")
		return
	}
	if row.DraftUid < 1 || row.DraftUid > math.MaxUint32 {
		authError(c, 409, "DRAFT_CHANGED")
		return
	}
	uid := uint32(row.DraftUid)
	out, err := mailbox.OutgoingFromDraft(ctx, client, folder, uid)
	if err != nil {
		authError(c, 409, "DRAFT_CHANGED")
		return
	}
	identity, ok := h.deliveryIdentity(c, owner, out.From)
	if !ok {
		return
	}
	if old.Address != "" && !strings.EqualFold(old.Address, identity.Address) {
		authError(c, 409, "DRAFT_CHANGED")
		return
	}
	bcc, version, err := mailboxschedule.CurrentAutoBcc(ctx, q, owner.TenantID, owner.MailboxID, identity.Address)
	if err != nil || bcc != identity.AutoBcc {
		authError(c, 409, "SCHEDULE_CONFLICT")
		return
	}
	preview := gin.H{"from": identity.Header, "subject": out.Subject, "to": out.To, "cc": out.Cc, "old_bcc": mailboxschedule.EffectiveBcc(old, out), "bcc": mailboxschedule.EffectiveBcc(identity, out), "send_at": timeutil.FromMicro(row.SendAt).UTC().Format(time.RFC3339Nano)}
	payload, _ := json.Marshal([]any{"web-review-v1", owner.TenantID, owner.MailboxID, owner.TokenHash, row.ID, row.ClaimToken, row.RequestHash, identity, version, preview})
	digest := fmt.Sprintf("review:%x", sha256.Sum256(payload))
	if !req.Confirm {
		proof, e := mailboxsend.Seal(h.Secrets, digest)
		if e != nil {
			authError(c, 503, "INTERNAL_ERROR")
			return
		}
		preview["proof"] = proof
		c.JSON(200, preview)
		return
	}
	proof, e := h.Secrets.DecryptString(req.Proof)
	if e != nil || proof != digest {
		authError(c, 409, "SCHEDULE_CONFLICT")
		return
	}
	at, e := time.Parse(time.RFC3339Nano, req.SendAt)
	if e != nil || !at.After(time.Now().Add(5*time.Second)) {
		authError(c, 400, "INVALID_PARAMS")
		return
	}
	identity.Apply(&out)
	if !runComposeCheck(c, h.HookInvoker, owner, c.ClientIP(), &out, false) {
		return
	}
	sealed, err := mailboxschedule.SealWebGrant(h.Secrets, owner, folder, uid, validity, row.IdempotencyKey, identity)
	if err != nil {
		authError(c, 503, "INTERNAL_ERROR")
		return
	}
	tx, err := h.Pool.PlatformTx(ctx)
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	locked := db.Queries(tx)
	if err = mailboxsend.LockDraft(ctx, locked, owner.TenantID, owner.MailboxID, mailboxsend.DraftRef{Folder: folder, UID: uid, Validity: validity}); err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	if _, ok := currentDraft(c, locked, owner, folder, uid, validity, false); !ok {
		return
	}
	if !scheduleDraftExists(ctx, client, folder, uid, validity) {
		authError(c, 409, "DRAFT_CHANGED")
		return
	}
	if !lockWebSchedule(c, locked, owner) {
		return
	}
	updated, err := locked.PlatformConfirmWebSchedule(ctx, store.PlatformConfirmWebScheduleParams{ID: id, TenantID: owner.TenantID, MailboxID: owner.MailboxID, ClaimToken: row.ClaimToken, SettingsVersion: version, GrantSecret: sealed, SendAt: timeutil.Micro(at)})
	if errors.Is(err, pgx.ErrNoRows) {
		authError(c, 409, "SCHEDULE_CONFLICT")
		return
	}
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	if err = tx.Commit(ctx); err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	c.JSON(200, scheduledSendJSON(updated))
}
