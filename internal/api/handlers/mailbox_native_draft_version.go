package handlers

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxsend"
	"github.com/bushixiucai/urmail/internal/store"
)

func draftSourceExists(ctx context.Context, client mailbox.Client, folder string, uid, validity uint32) (bool, error) {
	if source, ok := client.(interface {
		SourceUIDExists(context.Context, string, uint32, uint32) (bool, error)
	}); ok {
		return source.SourceUIDExists(ctx, folder, uid, validity)
	}
	if accessor, ok := client.(mailbox.RawMessageAccessor); ok {
		_, generation, err := accessor.GetRawMessage(ctx, folder, uid)
		if errors.Is(err, mailbox.ErrMessageNotFound) {
			return false, nil
		}
		return generation == validity, err
	}
	message, err := client.GetMessage(ctx, folder, uid)
	if errors.Is(err, mailbox.ErrMessageNotFound) {
		return false, nil
	}
	return message != nil && message.UID == uid && message.UIDValidity == validity, err
}

const draftVersionHeader = "X-Draft-Version"

// Do not CREATE when an existing source disappears. An ambiguous SPECIAL-USE
// assignment cannot safely authorize a destructive replacement.
func existingDrafts(ctx context.Context, client mailbox.Client) (string, error) {
	folders, err := client.ListFolders(ctx)
	if err != nil {
		return "", err
	}
	return resolveExistingDrafts(folders)
}

func resolveExistingDrafts(folders []mailbox.Folder) (string, error) {
	resolved := mailbox.ResolveDraftsFolder(folders)
	if resolved == "" {
		return "", mailbox.ErrDraftChanged
	}
	count := 0
	for _, f := range folders {
		for _, flag := range f.Flags {
			if strings.EqualFold(flag, `\Drafts`) {
				count++
				break
			}
		}
	}
	if count > 1 {
		return "", mailbox.ErrDraftChanged
	}
	if count == 0 {
		for _, f := range folders {
			if strings.EqualFold(strings.TrimSpace(f.Name), mailbox.DraftsFolderName) {
				count++
			}
		}
		if count != 1 {
			return "", mailbox.ErrDraftChanged
		}
	}
	return resolved, nil
}

func draftVersionValue(s mailbox.Session, folder string, uid, validity uint32) string {
	return fmt.Sprintf("urmail:draft-version:v1:%d:%d:%d:%d:%s", s.TenantID, s.MailboxID, validity, uid, folder)
}

// Proof is sent outside JSON so reissuing it never changes business digests.
func (h *MailboxNativeHandler) issueDraftVersion(c *gin.Context, s mailbox.Session, folder string, uid, validity uint32) bool {
	proof, err := mailboxsend.Seal(h.Secrets, draftVersionValue(s, folder, uid, validity))
	if err != nil {
		authError(c, 503, "INTERNAL_ERROR")
		return false
	}
	c.Header(draftVersionHeader, proof)
	c.Header("Cache-Control", "private, no-store")
	return true
}

func (h *MailboxNativeHandler) verifyDraftVersion(c *gin.Context, s mailbox.Session, folder string, uid, validity uint32) bool {
	proof := c.GetHeader(draftVersionHeader)
	if uid != 0 && validity != 0 && h.Secrets != nil && strings.HasPrefix(proof, "enc:v1:") {
		plain, err := h.Secrets.DecryptString(proof)
		if err == nil && plain == draftVersionValue(s, folder, uid, validity) {
			return true
		}
	}
	authError(c, 409, "DRAFT_CHANGED")
	return false
}

func currentDraft(c *gin.Context, q *store.Queries, s mailbox.Session, folder string, uid, validity uint32, follow bool) (uint32, bool) {
	for i := 0; i < 64; i++ {
		next, err := mailboxsend.DraftSuccessor(platformCtx(c), q, s.TenantID, s.MailboxID, mailboxsend.DraftRef{Folder: folder, UID: uid, Validity: validity})
		if errors.Is(err, mailboxsend.ErrReplacementPending) {
			authError(c, 409, "DRAFT_SAVE_UNCERTAIN")
			return 0, false
		}
		if err != nil {
			authError(c, 503, "DB_ERROR")
			return 0, false
		}
		if next == 0 {
			return uid, true
		}
		if !follow {
			break
		}
		uid = next
	}
	authError(c, 409, "DRAFT_CHANGED")
	return 0, false
}

func (h *MailboxNativeHandler) readDraftVersion(c *gin.Context, client mailbox.Client, s mailbox.Session, folder string, uid, validity uint32) (uint32, bool) {
	actual, err := existingDrafts(c.Request.Context(), client)
	if err != nil && !errors.Is(err, mailbox.ErrDraftChanged) {
		authError(c, 502, "IMAP_UNAVAILABLE")
		return 0, false
	}
	if err != nil || actual != folder {
		authError(c, 409, "DRAFT_CHANGED")
		return 0, false
	}
	if h.Pool == nil || h.Pool.Pool == nil {
		authError(c, 503, "DB_ERROR")
		return 0, false
	}
	tx, err := h.Pool.MailboxTx(c.Request.Context(), s.TenantID, s.MailboxID)
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return 0, false
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	q := db.Queries(tx)
	latest, ok := currentDraft(c, q, s, folder, uid, validity, c.Query("latest") == "1")
	if !ok || h.draftSubmissionLocked(c, folder, latest, validity, q) {
		return 0, false
	}
	return latest, true
}
