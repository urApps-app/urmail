package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/store"
)

// F-75d049b6d5: corporate directory search must reject queries over 100
// runes instead of passing them to the database unbounded.
func TestCorporateDirectorySearchRejectsOverlongQuery(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := &MailboxCorporateDirectoryHandler{Store: fakeCorpDirStore{settings: store.TenantDirectorySettings{Enabled: true}}}
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: 1, MailboxID: 2})
		c.Next()
	})
	RegisterMailboxCorporateDirectoryRoutes(r.Group("/api/v1/mailbox"), h)

	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequestWithContext(context.Background(), http.MethodGet,
		"/api/v1/mailbox/corporate-directory/search?q="+strings.Repeat("a", 101), nil))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("overlong query accepted: %d %s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequestWithContext(context.Background(), http.MethodGet,
		"/api/v1/mailbox/corporate-directory/search?q="+strings.Repeat("a", 100), nil))
	if w.Code != http.StatusOK {
		t.Fatalf("100-rune query rejected: %d %s", w.Code, w.Body.String())
	}
}
