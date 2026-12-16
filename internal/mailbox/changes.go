package mailbox

import "context"

// FolderChanges captures the metadata-only delta for a single IMAP folder
// since a prior (UIDValidity, HighestModSeq) checkpoint (M0-B2 §2.3).
type FolderChanges struct {
	Folder        string
	UIDValidity   uint32
	HighestModSeq uint64
	ResetRequired bool
	Upserts       []MessageSummary
	Vanished      []uint32
}

// ChangesSinceClient is an optional capability on IMAP Client implementations
// that executes ENABLE QRESYNC / STATUS (UIDVALIDITY HIGHESTMODSEQ) /
// UID FETCH 1:* (FLAGS) (CHANGEDSINCE ms VANISHED).
type ChangesSinceClient interface {
	ChangesSince(ctx context.Context, folder string, uidValidity uint32, sinceModSeq uint64, limit int) (FolderChanges, error)
}
