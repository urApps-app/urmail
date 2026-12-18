package handlers

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/bushixiucai/urmail/internal/db"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/mailboxschedule"
	"github.com/bushixiucai/urmail/internal/store"
)

// RepairScheduledSentCopy uses a fresh authenticated owner session, including
// after a password change. It cannot reach any SMTP submission code.
func (h *MailboxNativeHandler) RepairScheduledSentCopy(c *gin.Context) {
	if !h.requireEnabled(c) {
		return
	}
	if h.Pool == nil {
		authError(c, http.StatusServiceUnavailable, "WEBMAIL_DISABLED")
		return
	}
	session, ok := middleware.GetMailboxSession(c)
	if !ok {
		authError(c, http.StatusUnauthorized, "MAILBOX_AUTHORIZATION_DENIED")
		return
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		authError(c, http.StatusBadRequest, "INVALID_PARAMS")
		return
	}
	// Authenticate IMAP before acquiring a lease, so failed/expired sessions
	// cannot make repair unavailable to the current owner.
	client, _, ok := h.dialIMAP(c)
	if !ok {
		return
	}
	defer func() { _ = client.Close() }()
	q := db.Queries(h.Pool.Pool)
	pctx := platformCtx(c)
	row, err := q.PlatformClaimOwnedScheduledSentCopy(pctx, store.PlatformClaimOwnedScheduledSentCopyParams{TenantID: session.TenantID, MailboxID: session.MailboxID, ID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		current, getErr := q.PlatformGetMailboxScheduledSend(pctx, store.PlatformGetMailboxScheduledSendParams{TenantID: session.TenantID, MailboxID: session.MailboxID, ID: id})
		if errors.Is(getErr, pgx.ErrNoRows) {
			authError(c, http.StatusNotFound, "NOT_FOUND")
			return
		}
		if getErr == nil && current.Status == "sent" && current.SentCopyState == "complete" {
			c.JSON(http.StatusOK, gin.H{"item": scheduledSendJSON(current)})
			return
		}
		authError(c, http.StatusConflict, "SENT_COPY_PENDING")
		return
	}
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "DB_ERROR")
		return
	}
	ctx, cancel := context.WithTimeout(pctx, 90*time.Second)
	defer cancel()
	if err = mailboxschedule.RepairSentCopyWithAuthority(ctx, q, row, client, h.Secrets, h.copySessionAuthority(session)); err != nil {
		authError(c, http.StatusConflict, "SENT_COPY_PENDING")
		return
	}
	current, err := q.PlatformGetMailboxScheduledSend(pctx, store.PlatformGetMailboxScheduledSendParams{TenantID: session.TenantID, MailboxID: session.MailboxID, ID: id})
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "DB_ERROR")
		return
	}
	c.JSON(http.StatusOK, gin.H{"item": scheduledSendJSON(current)})
}
