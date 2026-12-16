package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/mailbox"
)

func TestMailboxImportAcquireSlotFullDoesNotDrainActiveSlot(t *testing.T) {
	gin.SetMode(gin.TestMode)

	h := &MailboxImports{
		slots:      make(chan struct{}, 1),
		perMailbox: make(map[int64]struct{}),
	}

	// First mailbox acquires the sole global slot.
	c1, _ := gin.CreateTestContext(httptest.NewRecorder())
	c1.Request = httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/import", nil)
	if !h.acquireSlot(c1, mailbox.Session{MailboxID: 1}) {
		t.Fatal("expected first acquireSlot to succeed")
	}
	if len(h.slots) != 1 {
		t.Fatalf("expected 1 slot occupied, got %d", len(h.slots))
	}

	// Second mailbox is rejected because global slots are full; it must NOT
	// drain the first mailbox's slot and must clean up its own perMailbox entry.
	w2 := httptest.NewRecorder()
	c2, _ := gin.CreateTestContext(w2)
	c2.Request = httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/import", nil)
	if h.acquireSlot(c2, mailbox.Session{MailboxID: 2}) {
		t.Fatal("expected second acquireSlot to be rejected when slots are full")
	}
	if w2.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 MAIL_IMPORT_BUSY, got %d", w2.Code)
	}
	if len(h.slots) != 1 {
		t.Fatalf("failed acquireSlot drained an active slot: len(slots)=%d want 1", len(h.slots))
	}
	if _, leaked := h.perMailbox[2]; leaked {
		t.Fatal("failed acquireSlot leaked mailbox 2 in perMailbox")
	}
}
