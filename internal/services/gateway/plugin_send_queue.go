package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/problem"
)

// Rebuild only proven outcomes. Never forward hook text, provider errors or
// arbitrary fields from the internal service to a plugin.
type queueVerdict struct {
	status         int
	code, category string
}

func (e queueVerdict) Error() string { return e.code }

func queueResponseError(status int, raw []byte) error {
	var result struct {
		Error struct {
			Code    string `json:"code"`
			Details struct {
				Stage    string `json:"stage"`
				Queued   *bool  `json:"queued"`
				Category string `json:"category"`
			} `json:"details"`
		} `json:"error"`
	}
	if json.Unmarshal(raw, &result) == nil {
		code, d := result.Error.Code, result.Error.Details
		if status == http.StatusConflict && (code == "IDEMPOTENCY_CONFLICT" || code == "SCHEDULE_CONFLICT") {
			return queueVerdict{status: status, code: "IDEMPOTENCY_CONFLICT"}
		}
		if status == http.StatusConflict && (code == "DRAFT_CHANGED" || code == "DRAFT_SEND_LOCKED") {
			return queueVerdict{status: status, code: "DRAFT_CHANGED"}
		}
		if code == "COMPOSE_HOOK_REJECTED" && d.Stage == "preflight" && d.Queued != nil && !*d.Queued &&
			((status == http.StatusBadRequest && (d.Category == "reject" || d.Category == "defer")) ||
				(status == http.StatusServiceUnavailable && d.Category == "unavailable")) {
			return queueVerdict{status: status, code: code, category: d.Category}
		}
	}
	return queueError(status)
}

type queueError int

func (e queueError) Error() string { return http.StatusText(int(e)) }

func (p *pgPluginMailProxy) SendQueue(ctx context.Context, id int64, body json.RawMessage) (json.RawMessage, error) {
	var out json.RawMessage
	err := p.doInternal(ctx, http.MethodPost, fmt.Sprintf("/mailboxes/%d/send-queue", id), body, &out)
	return out, err
}

func (h *pluginHostHandler) sendQueue(c *gin.Context) {
	ident, _ := pluginIdentityFromContext(c)
	id, err := parsePositiveInt64(c.Param("id"))
	if err != nil {
		problem.Write(c, problem.BadRequest("INVALID_MAILBOX_ID", "Bad Request", "invalid mailbox id"))
		return
	}
	if !h.authorizeMailboxOperation(c, ident, id, "mail:send", ContentPolicyAllowSend) {
		return
	}
	proxy, ok := h.deps.Mail.(interface {
		SendQueue(context.Context, int64, json.RawMessage) (json.RawMessage, error)
	})
	if !ok {
		problem.Write(c, problem.New(503, "QUEUE_UNAVAILABLE", "Service Unavailable", "mail queue unavailable"))
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<20)
	var req json.RawMessage
	if c.ShouldBindJSON(&req) != nil {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "invalid queue request"))
		return
	}
	var intent struct {
		Action   string `json:"action"`
		DraftUID uint32 `json:"draft_uid"`
	}
	if json.Unmarshal(req, &intent) != nil {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "invalid queue request"))
		return
	}
	if (intent.Action == "draft_get" || intent.Action == "draft_save" || intent.DraftUID != 0) && !h.authorizeMailboxOperation(c, ident, id, "mail:read", ContentPolicyFullBody) {
		return
	}
	out, err := proxy.SendQueue(c.Request.Context(), id, req)
	if err != nil {
		var verdict queueVerdict
		if errors.As(err, &verdict) {
			body := gin.H{"code": verdict.code}
			if verdict.category != "" {
				body["details"] = gin.H{"stage": "preflight", "queued": false, "category": verdict.category}
			}
			c.JSON(verdict.status, gin.H{"error": body})
			return
		}
		var status queueError
		if errors.As(err, &status) {
			problem.Write(c, problem.New(int(status), "MAIL_QUEUE_ERROR", status.Error(), "queue request failed"))
			return
		}
		writePluginStoreError(c, err)
		return
	}
	c.JSON(200, out)
}
