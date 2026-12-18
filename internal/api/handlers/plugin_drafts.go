package handlers

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxschedule"
	"github.com/bushixiucai/urmail/internal/mailboxsend"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/store"
)

// A send grant alone never permits opening arbitrary mailbox drafts.
func (h *PluginMailInternalHandler) allowDraft(c *gin.Context, id string, linkID, mb int64) bool {
	if !h.allowSchedule(c, id, linkID, mb) {
		return false
	}
	if h.Secrets == nil || h.Dialer == nil {
		authError(c, 503, "WEBMAIL_DISABLED")
		return false
	}
	link, err := plugin.NewPGStore(h.PlatformPool.Pool).GetAccountLink(c.Request.Context(), 1, linkID)
	if err != nil || link.PluginID != id || link.MailboxID != mb || !slices.Contains(link.DelegatedScopes, "mail:read") {
		authError(c, 403, "MAILBOX_AUTHORIZATION_DENIED")
		return false
	}
	return true
}

// Only a journal receipt created by this link can mint a version proof.
// Webmail and other links cannot use this proof, even for the same UID.
func (h *PluginMailInternalHandler) prepareDraftSource(c *gin.Context, client mailbox.Client, s mailbox.Session, src mailboxDraftRequest, version string) bool {
	if src.UID == 0 && src.UIDValidity == 0 && version == "" {
		return true
	}
	folder, err := existingDrafts(c.Request.Context(), client)
	if err != nil || src.UID == 0 || src.UIDValidity == 0 || version == "" {
		authError(c, 409, "DRAFT_CHANGED")
		return false
	}
	nativeProof := draftVersionValue(s, folder, src.UID, src.UIDValidity)
	v, err := h.Secrets.DecryptString(version)
	if err != nil || v != src.delegatedOwner+nativeProof {
		authError(c, 409, "DRAFT_CHANGED")
		return false
	}
	proof, err := mailboxsend.Seal(h.Secrets, nativeProof)
	if err != nil {
		authError(c, 503, "INTERNAL_ERROR")
		return false
	}
	c.Request.Header.Set(draftVersionHeader, proof)
	c.Set(middleware.ContextMailboxSession, s)
	return true
}

func (h *PluginMailInternalHandler) readDelegatedDraft(c *gin.Context, id string, mb int64, req pluginQueueRequest) {
	if req.UID == 0 || req.UIDValidity == 0 {
		authError(c, 400, "INVALID_PARAMS")
		return
	}
	ctx := c.Request.Context()
	q := db.Queries(h.PlatformPool.Pool)
	cred, err := q.PlatformDelegatedScheduleCredential(platformCtx(c), store.PlatformDelegatedScheduleCredentialParams{TenantID: 1, MailboxID: mb, PluginID: id, ID: req.LinkID})
	if err != nil || cred.SealedSecret == "" {
		authError(c, 403, "MAILBOX_AUTHORIZATION_DENIED")
		return
	}
	secret, err := h.Secrets.DecryptString(cred.SealedSecret)
	if err != nil || secret == "" {
		authError(c, 403, "MAILBOX_REAUTH_REQUIRED")
		return
	}
	client, err := h.Dialer.Dial(ctx, cred.Address, secret)
	if err != nil {
		authError(c, 502, "IMAP_UNAVAILABLE")
		return
	}
	defer func() { _ = client.Close() }()
	s := mailbox.Session{TenantID: 1, MailboxID: mb, Address: cred.Address}
	c.Set(middleware.ContextMailboxSession, s)
	folder, err := existingDrafts(ctx, client)
	if err != nil {
		authError(c, 409, "DRAFT_CHANGED")
		return
	}
	generation, e := client.FolderUIDValidity(ctx, folder)
	if e != nil || generation != req.UIDValidity {
		authError(c, 409, "DRAFT_CHANGED")
		return
	}
	native := MailboxNativeHandler{Pool: h.PlatformPool, Secrets: h.Secrets}
	tx, err := h.PlatformPool.MailboxTx(ctx, 1, mb)
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	scoped := db.Queries(tx)
	uid, ok := currentDraft(c, scoped, s, folder, req.UID, generation, req.Latest)
	if !ok || native.draftSubmissionLocked(c, folder, uid, generation, scoped) {
		return
	}
	prefix := mailboxschedule.DelegatedPrefix(id, req.LinkID)
	owned, err := scoped.PlatformOwnDelegatedDraft(platformCtx(c), store.PlatformOwnDelegatedDraftParams{
		TenantID: 1, MailboxID: mb, DelegatedOwner: prefix, Folder: folder, Uid: fmt.Sprint(uid), Validity: strconv.FormatUint(uint64(generation), 10),
	})
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	if !owned {
		authError(c, 403, "DRAFT_WEBMAIL_REQUIRED")
		return
	}
	if tx.Commit(ctx) != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	out, e := mailbox.EditableDraft(ctx, client, folder, uid)
	if e != nil || out.HTML != "" {
		authError(c, 409, "DRAFT_CHANGED")
		return
	}
	h.returnDelegatedDraft(c, s, prefix, mailbox.DraftSaveResult{Folder: folder, UID: uid, UIDValidity: generation}, &out)
}

func (h *PluginMailInternalHandler) returnDelegatedDraft(c *gin.Context, s mailbox.Session, prefix string, d mailbox.DraftSaveResult, out *mailbox.Outgoing) {
	proof, err := mailboxsend.Seal(h.Secrets, prefix+draftVersionValue(s, d.Folder, d.UID, d.UIDValidity))
	if err != nil {
		authError(c, 503, "INTERNAL_ERROR")
		return
	}
	result := gin.H{"uid": d.UID, "uid_validity": d.UIDValidity, "folder": d.Folder, "draft_version": proof, "cleanup_pending": d.CleanupPending}
	if out != nil {
		result["to"] = append([]string{}, out.To...)
		result["cc"] = append([]string{}, out.Cc...)
		result["bcc"] = append([]string{}, out.Bcc...)
		result["subject"] = out.Subject
		result["body"] = out.Text
		result["in_reply_to"] = out.InReplyTo
		result["references"] = out.References
		parts := make([]mailboxSendAttachment, 0, len(out.Attachments))
		for _, a := range out.Attachments {
			if a.Inline || a.ContentID != "" || len(a.Content) > 2<<20 {
				authError(c, 413, "DRAFT_WEBMAIL_REQUIRED")
				return
			}
			parts = append(parts, mailboxSendAttachment{Filename: a.Filename, ContentType: a.ContentType, ContentB64: base64.StdEncoding.EncodeToString(a.Content)})
		}
		result["attachments"] = parts
	}
	data, err := json.Marshal(result)
	if err != nil || len(data) > 3<<20 {
		authError(c, 413, "DRAFT_WEBMAIL_REQUIRED")
		return
	}
	c.Header("Cache-Control", "private, no-store")
	c.Data(200, "application/json", data)
}
