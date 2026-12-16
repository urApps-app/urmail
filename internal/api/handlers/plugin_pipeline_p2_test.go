package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
)

// F-54e3e0db22: ApplyMessageActions must reject oversized action lists and
// collapse duplicate actions before dialing the mailbox.
func TestDedupePluginMessageActions(t *testing.T) {
	in := []string{" read", "delete", "READ", "star", "", "delete "}
	out := dedupePluginMessageActions(in)
	if !reflect.DeepEqual(out, []string{" read", "delete", "star"}) {
		t.Fatalf("dedupe=%q", out)
	}
}

// X-fe480eda57 / F-28b8054c86 / F-8596871ccc: domain-scoped admins must not
// reach the pipeline stats, findings or export listing endpoints.
func TestPluginPipelineEndpointsRejectDomainScopedAdmins(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := &PluginPipelineHandler{}
	r := gin.New()
	selected := &middleware.AdminAccess{UserID: 3, IsSuperAdmin: false, DomainScope: rbac.DomainScopeSelected, AllowedDomainIDs: []int64{9}}
	r.Use(func(c *gin.Context) {
		c.Set(middleware.ContextAdminAccess, selected)
		c.Next()
	})
	r.GET("/p/:id", h.Get)
	r.GET("/p/:id/findings", h.Findings)
	r.GET("/exports", h.ListExports)

	for _, path := range []string{"/p/some-plugin", "/p/some-plugin/findings", "/exports"} {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodGet, path, nil))
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s for domain-scoped admin: %d want 403", path, rec.Code)
		}
	}
}
