package mailboxsend

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/store"
)

// ErrReplacementPending means APPEND may already have happened.
var ErrReplacementPending = errors.New("draft replacement unresolved")

// DraftSuccessor checks the committed journal even when IMAP cleanup failed
// and the old UID remains readable. Writers must hold LockDraft.
func DraftSuccessor(ctx context.Context, q *store.Queries, tenantID, mailboxID int64, ref DraftRef) (uint32, error) {
	row, err := q.PlatformDraftSuccessor(ctx, store.PlatformDraftSuccessorParams{
		TenantID: tenantID, MailboxID: mailboxID, Folder: ref.Folder,
		PreviousUid: strconv.FormatUint(uint64(ref.UID), 10), PreviousValidity: strconv.FormatUint(uint64(ref.Validity), 10),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	var payload struct {
		Result mailbox.DraftSaveResult `json:"result"`
	}
	if row.Status != "done" || json.Unmarshal(row.Payload, &payload) != nil || payload.Result.Folder != ref.Folder || payload.Result.UIDValidity != ref.Validity || payload.Result.UID <= ref.UID {
		return 0, ErrReplacementPending
	}
	return payload.Result.UID, nil
}
