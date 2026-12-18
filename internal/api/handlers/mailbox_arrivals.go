package handlers

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/mailbox"
)

// Arrivals returns only an authenticated inbox count and its exclusive watermark.
func (h *MailboxNativeHandler) Arrivals(c *gin.Context) {
	folder, ok := h.folderParam(c)
	if !ok {
		return
	}
	validity, errV := strconv.ParseUint(c.Query("uid_validity"), 10, 32)
	from, errF := strconv.ParseUint(c.Query("from"), 10, 32)
	if !strings.EqualFold(folder, "INBOX") || errV != nil || validity == 0 || errF != nil || from == 0 {
		authError(c, http.StatusBadRequest, "INVALID_PARAMS")
		return
	}
	client, _, ok := h.dialIMAP(c)
	if !ok {
		return
	}
	defer func() { _ = client.Close() }()
	reader, ok := client.(interface {
		Arrivals(context.Context, string, uint32, uint32) (uint32, int, error)
	})
	if !ok {
		authError(c, 503, "IMAP_UNAVAILABLE")
		return
	}
	next, count, err := reader.Arrivals(c.Request.Context(), folder, uint32(validity), uint32(from))
	if errors.Is(err, mailbox.ErrSelectionGeneration) {
		authError(c, 409, "FOLDER_CONFLICT")
		return
	}
	if err != nil {
		authError(c, 502, "IMAP_UNAVAILABLE")
		return
	}
	c.Header("Cache-Control", "private, no-store")
	c.JSON(http.StatusOK, gin.H{"uid_next": next, "count": count})
}
