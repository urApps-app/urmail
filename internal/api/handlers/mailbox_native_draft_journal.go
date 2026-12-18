package handlers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxsend"
	"github.com/bushixiucai/urmail/internal/store"
)

type draftSaveReceipt struct {
	DelegatedOwner   string                  `json:"delegated_owner,omitempty"`
	Digest           string                  `json:"digest"`
	MessageID        string                  `json:"message_id"`
	RawDigest        string                  `json:"raw_digest"`
	PreviousFolder   string                  `json:"previous_folder"`
	PreviousUID      uint32                  `json:"previous_uid"`
	PreviousValidity uint32                  `json:"previous_validity"`
	Result           mailbox.DraftSaveResult `json:"result"`
}

// lockDraftEdit uses the same PostgreSQL lock as submission. It spans the IMAP
// mutation; the uncertain journal is committed independently before APPEND.
func (h *MailboxNativeHandler) lockDraftEdit(c *gin.Context, session mailbox.Session, folder string, uid, validity uint32) (pgx.Tx, bool) {
	if h.Pool == nil {
		authError(c, 503, "DB_ERROR")
		return nil, false
	}
	tx, err := h.Pool.MailboxTx(c.Request.Context(), session.TenantID, session.MailboxID)
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return nil, false
	}
	if err = mailboxsend.LockDraft(platformCtx(c), db.Queries(tx), session.TenantID, session.MailboxID, mailboxsend.DraftRef{Folder: folder, UID: uid, Validity: validity}); err != nil {
		_ = tx.Rollback(context.Background())
		authError(c, 503, "DB_ERROR")
		return nil, false
	}
	return tx, true
}

// A session lock spans two committed transactions on one acquired connection.
// It shares its key with send's transaction lock and is always explicitly released.
func (h *MailboxNativeHandler) acquireDraftJournal(c *gin.Context, session mailbox.Session, folder string, uid, validity uint32) (*db.Lease, func(), bool) {
	if h.Pool == nil {
		authError(c, 503, "DB_ERROR")
		return nil, nil, false
	}
	conn, err := h.Pool.AcquireBudgeted(platformCtx(c))
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return nil, nil, false
	}
	args := store.PlatformAcquireDraftSessionLockParams{TenantID: strconv.FormatInt(session.TenantID, 10), MailboxID: strconv.FormatInt(session.MailboxID, 10), Folder: folder, Uid: strconv.FormatUint(uint64(uid), 10), Validity: strconv.FormatUint(uint64(validity), 10)}
	if err = db.Queries(conn).PlatformAcquireDraftSessionLock(platformCtx(c), args); err != nil {
		conn.Release()
		authError(c, 503, "DB_ERROR")
		return nil, nil, false
	}
	// PG released the session advisory lock by discarding the leased connection.
	// SQLite has no session lock: the port holds a process-wide keyed mutex, and
	// releasing the connection alone would leak it. Explicit release first, then
	// return the connection to the pool.
	release := func() {
		_, _ = db.Queries(conn).PlatformReleaseDraftSessionLock(context.Background(), store.PlatformReleaseDraftSessionLockParams(args))
		conn.Release()
	}
	return conn, release, true
}

func beginDraftJournal(ctx context.Context, conn interface {
	Begin(context.Context) (pgx.Tx, error)
}, session mailbox.Session) (pgx.Tx, error) {
	tx, err := conn.Begin(ctx)
	if err != nil {
		return nil, err
	}
	err = db.Queries(tx).PlatformSetDraftSaveScope(ctx, store.PlatformSetDraftSaveScopeParams{TenantID: strconv.FormatInt(session.TenantID, 10), MailboxID: strconv.FormatInt(session.MailboxID, 10)})
	if err != nil {
		_ = tx.Rollback(context.Background())
		return nil, err
	}
	return tx, nil
}

func (h *MailboxNativeHandler) saveDraftJournal(c *gin.Context, client mailbox.Client, session mailbox.Session, req mailboxDraftRequest, out mailbox.Outgoing) (mailbox.DraftSaveResult, bool) {
	body, _ := json.Marshal(req)
	sum := sha256.Sum256(body)
	return h.saveDraftWithKey(c, client, session, req, out, c.GetHeader("Idempotency-Key"), hex.EncodeToString(sum[:]))
}

func (h *MailboxNativeHandler) saveDraftWithKey(c *gin.Context, client mailbox.Client, session mailbox.Session, req mailboxDraftRequest, out mailbox.Outgoing, key, digest string) (mailbox.DraftSaveResult, bool) {
	if !validScheduleKey(key) {
		authError(c, 400, "INVALID_PARAMS")
		return mailbox.DraftSaveResult{}, false
	}
	appender, ok := client.(mailbox.DraftAppender)
	if !ok {
		authError(c, 503, "IMAP_UNAVAILABLE")
		return mailbox.DraftSaveResult{}, false
	}
	var folder string
	var err error
	if req.UID != 0 {
		folder, err = existingDrafts(c.Request.Context(), client)
		if errors.Is(err, mailbox.ErrDraftChanged) {
			authError(c, 409, "DRAFT_CHANGED")
			return mailbox.DraftSaveResult{}, false
		}
	} else {
		folder, err = client.EnsureDraftsFolder(c.Request.Context())
	}
	if err != nil {
		authError(c, 502, "IMAP_UNAVAILABLE")
		return mailbox.DraftSaveResult{}, false
	}
	if h.Pool == nil && h.SendLedger != nil {
		if req.UID != 0 {
			authError(c, 409, "DRAFT_CHANGED")
			return mailbox.DraftSaveResult{}, false
		}
		return h.saveDraftJournalSlice(c, appender, client, session, req, out, folder)
	}
	conn, release, ok := h.acquireDraftJournal(c, session, folder, req.UID, req.UIDValidity)
	if !ok {
		return mailbox.DraftSaveResult{}, false
	}
	defer release()
	original := c.Request
	defer func() { c.Request = original }()
	c.Request = c.Request.WithContext(conn.Context())
	tx, err := beginDraftJournal(platformCtx(c), conn, session)
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return mailbox.DraftSaveResult{}, false
	}
	defer func() {
		if tx != nil {
			_ = tx.Rollback(context.Background())
		}
	}()
	q := db.Queries(tx)
	ctx := platformCtx(c)

	row, err := q.PlatformGetDataImportReceipt(ctx, store.PlatformGetDataImportReceiptParams{TenantID: session.TenantID, MailboxID: session.MailboxID, Kind: "draft_save", IdempotencyKey: key})
	var receipt draftSaveReceipt
	deferCleanup := false
	if err == nil {
		if json.Unmarshal(row.Payload, &receipt) != nil {
			authError(c, 503, "DB_ERROR")
			return mailbox.DraftSaveResult{}, false
		}
		if receipt.Digest != digest {
			authError(c, 409, "IDEMPOTENCY_CONFLICT")
			return mailbox.DraftSaveResult{}, false
		}
		if receipt.PreviousFolder != "" && receipt.PreviousFolder != folder || receipt.Result.Folder != "" && receipt.Result.Folder != folder {
			authError(c, 409, "DRAFT_CHANGED")
			return mailbox.DraftSaveResult{}, false
		}
		if row.Status == "done" && !receipt.Result.CleanupPending {
			return receipt.Result, true
		}
		// The original authorized intent can be reconciled after a reload,
		// even though the new document has no in-memory proof. Without proof
		// this replay may confirm the new copy but cannot delete its predecessor.
		if req.UID != 0 {
			if receipt.PreviousFolder == "" {
				authError(c, 409, "DRAFT_SAVE_UNCERTAIN")
				return mailbox.DraftSaveResult{}, false
			}
			deferCleanup = c.GetHeader(draftVersionHeader) == ""
			if !deferCleanup && !h.verifyDraftVersion(c, session, folder, req.UID, req.UIDValidity) {
				return mailbox.DraftSaveResult{}, false
			}
		}
		result, found, findErr := appender.FindDraftCopy(ctx, folder, receipt.MessageID, receipt.RawDigest)
		if findErr != nil || !found {
			authError(c, 409, "DRAFT_SAVE_UNCERTAIN")
			return result, false
		}
		receipt.Result = result
	} else {
		if !errors.Is(err, pgx.ErrNoRows) {
			authError(c, 503, "DB_ERROR")
			return mailbox.DraftSaveResult{}, false
		}
		if req.UID != 0 {
			if h.draftSubmissionLocked(c, folder, req.UID, req.UIDValidity, q) || !h.verifyDraftVersion(c, session, folder, req.UID, req.UIDValidity) {
				return mailbox.DraftSaveResult{}, false
			}
			if _, ok := currentDraft(c, q, session, folder, req.UID, req.UIDValidity, false); !ok {
				return mailbox.DraftSaveResult{}, false
			}
			actual, e := existingDrafts(ctx, client)
			if e != nil && !errors.Is(e, mailbox.ErrDraftChanged) {
				authError(c, 502, "IMAP_UNAVAILABLE")
				return mailbox.DraftSaveResult{}, false
			}
			if e != nil || actual != folder {
				authError(c, 409, "DRAFT_CHANGED")
				return mailbox.DraftSaveResult{}, false
			}
			exists, readErr := draftSourceExists(ctx, client, folder, req.UID, req.UIDValidity)
			if readErr != nil {
				authError(c, 502, "IMAP_UNAVAILABLE")
				return mailbox.DraftSaveResult{}, false
			}
			if !exists {
				authError(c, 409, "DRAFT_CHANGED")
				return mailbox.DraftSaveResult{}, false
			}
		}
		random := make([]byte, 16)
		if _, err = rand.Read(random); err != nil {
			authError(c, 503, "INTERNAL_ERROR")
			return mailbox.DraftSaveResult{}, false
		}
		out.MessageID = fmt.Sprintf("<draft.%x@urmail.invalid>", random)
		raw := []byte(mailbox.BuildDraftMIME(out.From, out))
		rawSum := sha256.Sum256(raw)
		receipt = draftSaveReceipt{DelegatedOwner: req.delegatedOwner, Digest: digest, MessageID: out.MessageID, RawDigest: hex.EncodeToString(rawSum[:]), PreviousFolder: folder, PreviousUID: req.UID, PreviousValidity: req.UIDValidity}
		data, _ := json.Marshal(receipt)
		// Commit intent on the same connection before APPEND. The session lock
		// remains held, so no second pool connection or lock gap is needed.
		err = q.PlatformClaimDraftSave(ctx, store.PlatformClaimDraftSaveParams{TenantID: session.TenantID, MailboxID: session.MailboxID, IdempotencyKey: key, Payload: data})
		if err == nil {
			err = tx.Commit(ctx)
		}
		if err != nil {
			authError(c, 503, "DB_ERROR")
			return mailbox.DraftSaveResult{}, false
		}
		tx, err = beginDraftJournal(ctx, conn, session)
		if err != nil {
			authError(c, 409, "DRAFT_SAVE_UNCERTAIN")
			return mailbox.DraftSaveResult{}, false
		}
		q = db.Queries(tx)

		result, appendErr := appender.AppendPreparedDraft(ctx, folder, raw)
		if appendErr != nil {
			authError(c, 409, "DRAFT_SAVE_UNCERTAIN")
			return result, false
		}
		receipt.Result = result
	}
	if receipt.PreviousUID != 0 {
		if receipt.Result.UID <= receipt.PreviousUID || receipt.Result.Folder != folder || receipt.Result.UIDValidity != receipt.PreviousValidity {
			authError(c, 409, "DRAFT_SAVE_UNCERTAIN")
			return receipt.Result, false
		}
		current, checkErr := client.FolderUIDValidity(ctx, folder)
		role, roleErr := existingDrafts(ctx, client)
		receipt.Result.CleanupPending = deferCleanup || checkErr != nil || current != receipt.PreviousValidity || roleErr != nil || role != folder || client.DeleteMessages(ctx, folder, []uint32{receipt.PreviousUID}, true) != nil
		h.RenderCache.InvalidateMessage(session.MailboxID, folder, req.UID, req.UIDValidity)
	}
	// Finish independently of the response lifetime after APPEND is known.
	finish, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	payload, _ := json.Marshal(receipt)
	count, completeErr := q.PlatformCompleteDraftSave(finish, store.PlatformCompleteDraftSaveParams{TenantID: session.TenantID, MailboxID: session.MailboxID, IdempotencyKey: key, Payload: payload})
	if completeErr != nil || count != 1 || tx.Commit(finish) != nil {
		authError(c, http.StatusConflict, "DRAFT_SAVE_UNCERTAIN")
		return receipt.Result, false
	}
	return receipt.Result, true
}
