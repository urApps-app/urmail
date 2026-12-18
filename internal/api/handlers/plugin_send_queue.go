package handlers

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/store"
)

type pluginQueueRequest struct {
	UID           uint32                 `json:"uid"`
	UIDValidity   uint32                 `json:"uid_validity"`
	DraftUID      uint32                 `json:"draft_uid"`
	DraftValidity uint32                 `json:"draft_uid_validity"`
	DraftVersion  string                 `json:"draft_version"`
	Latest        bool                   `json:"latest"`
	Action        string                 `json:"action"`
	LinkID        int64                  `json:"link_id"`
	Key           string                 `json:"key"`
	To            []string               `json:"to"`
	Cc            []string               `json:"cc"`
	Bcc           []string               `json:"bcc"`
	Subject       string                 `json:"subject"`
	Body          string                 `json:"body"`
	InReplyTo     string                 `json:"in_reply_to"`
	References    string                 `json:"references"`
	Part          *mailboxSendAttachment `json:"part"`
	Parts         [][]string             `json:"parts"`
	Attachments   json.RawMessage        `json:"attachments"`
}

// SendQueue never submits SMTP directly. Every operation is scoped to the
// authenticated app, current link, mailbox and original submission key.
func (h *PluginMailInternalHandler) SendQueue(c *gin.Context) {
	pluginID := strings.TrimSpace(c.GetHeader("X-Plugin-ID"))
	mb, err := strconv.ParseInt(c.Param("id"), 10, 64)
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<20)
	var req pluginQueueRequest
	if err != nil || mb <= 0 || pluginID == "" || c.ShouldBindJSON(&req) != nil || req.LinkID <= 0 || (req.Action != "list" && req.Action != "draft_get" && !validScheduleKey(req.Key)) || len(req.Attachments) > 0 {
		authError(c, 400, "INVALID_PARAMS")
		return
	}
	if req.Action == "draft_get" || req.Action == "draft_save" || req.DraftUID != 0 {
		if !h.allowDraft(c, pluginID, req.LinkID, mb) {
			return
		}
	}
	switch req.Action {
	case "draft_get":
		h.readDelegatedDraft(c, pluginID, mb, req)
	case "list", "query", "cancel":
		if req.Action == "list" {
			req.Key = ""
		}
		h.queryDelegated(c, pluginID, req.LinkID, mb, req.Key, req.Action == "cancel")
		if c.Writer.Status() == 200 && req.Action == "cancel" {
			h.clearUploads(c, pluginID, mb, req)
		}
	case "stage", "submit", "draft_save":
		// Only accept delivery responsibility where a scheduler can run.
		// A disabled replica must not modify another instance's queue.
		if !h.QueueEnabled {
			authError(c, http.StatusServiceUnavailable, "WEBMAIL_DISABLED")
			return
		}
		if !h.allowSchedule(c, pluginID, req.LinkID, mb) {
			return
		}
		if h.Secrets == nil {
			authError(c, 503, "WEBMAIL_DISABLED")
			return
		}
		if req.Action == "stage" {
			h.stageUpload(c, pluginID, mb, req)
			return
		}
		if req.Part != nil || len(req.Parts) > maxSendAttachments || len(req.Subject) > 998 || strings.ContainsAny(req.Subject, "\r\n") || !validReplyHeader(req.InReplyTo) || !validReplyHeader(req.References) {
			authError(c, 400, "INVALID_PARAMS")
			return
		}
		to, cc, bcc, ok := parseRecipientFields(c, req.To, req.Cc, req.Bcc)
		if !ok {
			return
		}
		if req.Action == "submit" && len(to)+len(cc)+len(bcc) == 0 {
			authError(c, 400, "INVALID_PARAMS")
			return
		}
		refs := strings.TrimSpace(req.References)
		if refs == "" {
			refs = strings.TrimSpace(req.InReplyTo)
		}
		out := mailbox.Outgoing{To: to, Cc: cc, Bcc: bcc, Subject: req.Subject, Text: req.Body, InReplyTo: strings.TrimSpace(req.InReplyTo), References: refs}
		total := 0
		for _, refs := range req.Parts {
			if len(refs) == 0 || len(refs) > 20 {
				authError(c, 400, "INVALID_PARAMS")
				return
			}
			var file mailbox.OutgoingAttachment
			for i, partID := range refs {
				if len(partID) != 64 {
					authError(c, 400, "INVALID_PARAMS")
					return
				}
				sealed, e := db.Queries(h.PlatformPool.Pool).PlatformReadDeliveryUpload(platformCtx(c), store.PlatformReadDeliveryUploadParams{TenantID: 1, MailboxID: mb, PluginID: pluginID, LinkID: req.LinkID, SubmissionKey: req.Key, PartID: partID})
				if errors.Is(e, pgx.ErrNoRows) {
					authError(c, 409, "UPLOAD_EXPIRED")
					return
				}
				if e != nil {
					authError(c, 503, "DB_ERROR")
					return
				}
				raw, e := h.Secrets.DecryptString(sealed)
				var a mailboxSendAttachment
				if e != nil || uploadID(raw) != partID || json.Unmarshal([]byte(raw), &a) != nil {
					authError(c, 503, "UPLOAD_INVALID")
					return
				}
				decoded, ok := decodeSendAttachments(c, []mailboxSendAttachment{a})
				if !ok {
					return
				}
				total += len(decoded[0].Content)
				if total > maxSendTotalAttachmentBytes {
					authError(c, 413, "MAILBOX_MESSAGE_TOO_LARGE")
					return
				}
				chunk := decoded[0]
				if i == 0 {
					file = chunk
				} else {
					if chunk.Filename != file.Filename || chunk.ContentType != file.ContentType || chunk.Inline != file.Inline || chunk.ContentID != file.ContentID {
						authError(c, 400, "INVALID_PARAMS")
						return
					}
					file.Content = append(file.Content, chunk.Content...)
				}
				if len(file.Content) > maxSendAttachmentBytes {
					authError(c, 413, "MAILBOX_MESSAGE_TOO_LARGE")
					return
				}
			}
			out.Attachments = append(out.Attachments, file)
		}
		if req.Action == "draft_save" {
			req.DraftUID, req.DraftValidity = req.UID, req.UIDValidity
		}
		h.enqueueDelegated(c, pluginID, req.LinkID, mb, req.Key, out, req)
		if c.Writer.Status() == 200 && len(req.Parts) > 0 {
			h.clearUploads(c, pluginID, mb, req)
		}
	default:
		authError(c, 400, "INVALID_PARAMS")
	}
}

func uploadID(data string) string {
	sum := sha256.Sum256([]byte(data))
	return hex.EncodeToString(sum[:])
}

func (h *PluginMailInternalHandler) clearUploads(c *gin.Context, id string, mb int64, req pluginQueueRequest) {
	// The timed reaper covers a failed cleanup or a lost response.
	_ = db.Queries(h.PlatformPool.Pool).PlatformClearDeliveryUploads(platformCtx(c), store.PlatformClearDeliveryUploadsParams{TenantID: 1, MailboxID: mb, PluginID: id, LinkID: req.LinkID, SubmissionKey: req.Key})
}

func (h *PluginMailInternalHandler) stageUpload(c *gin.Context, id string, mb int64, req pluginQueueRequest) {
	if req.Part == nil || len(req.Part.Filename) > 1024 || len(req.Part.ContentType) > 256 {
		authError(c, 400, "INVALID_PARAMS")
		return
	}
	parts, ok := decodeSendAttachments(c, []mailboxSendAttachment{*req.Part})
	if !ok {
		return
	}
	raw, err := json.Marshal(req.Part)
	if err != nil {
		authError(c, 400, "INVALID_PARAMS")
		return
	}
	sealed, err := h.Secrets.EncryptString(string(raw))
	if err != nil {
		authError(c, 503, "UPLOAD_FAILED")
		return
	}
	ctx := platformCtx(c)
	tx, err := h.PlatformPool.Pool.Begin(ctx)
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	q := store.New(tx)
	ref := uploadID(string(raw))
	if err = q.PlatformLockDeliveryUploads(ctx, mb); err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	size := len(parts[0].Content)
	if size < 1 || size > maxSendAttachmentBytes {
		authError(c, 413, "MAILBOX_MESSAGE_TOO_LARGE")
		return
	}
	if err = q.PlatformStageDeliveryUpload(ctx, store.PlatformStageDeliveryUploadParams{
		TenantID: 1, MailboxID: mb, PluginID: id, LinkID: req.LinkID,
		SubmissionKey: req.Key, PartID: ref, SealedBody: sealed, SizeBytes: int32(size),
	}); err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	usage, err := q.PlatformDeliveryUsage(ctx, store.PlatformDeliveryUsageParams{TenantID: 1, MailboxID: mb})
	if err != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	if usage.Parts > 160 || usage.Total > 4*maxSendTotalAttachmentBytes {
		authError(c, 413, "UPLOAD_QUOTA")
		return
	}
	if tx.Commit(ctx) != nil {
		authError(c, 503, "DB_ERROR")
		return
	}
	c.JSON(200, gin.H{"part_id": ref})
}
