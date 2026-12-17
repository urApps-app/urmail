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
	out, err := proxy.SendQueue(c.Request.Context(), id, req)
	if err != nil {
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
