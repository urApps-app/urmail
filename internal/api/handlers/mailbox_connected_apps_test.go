package handlers

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestIntersectAllowedScopes(t *testing.T) {
	declared := []string{"mail:read", "mail:send", "mail:write", "auth:challenge:respond"}
	approved := []string{"mail:send", "mail:read"}

	got := intersectAllowedScopes(declared, approved)
	want := []string{"mail:read", "mail:send"}
	if !slices.Equal(got, want) {
		t.Fatalf("intersectAllowedScopes = %v, want %v", got, want)
	}
}

func TestValidateRequestedLinkScopes(t *testing.T) {
	declared := []string{"mail:read", "mail:send", "mail:write", "auth:challenge:respond"}
	approved := []string{"mail:read", "mail:send", "mail:write"}

	t.Run("accepts approved subset in canonical manifest order", func(t *testing.T) {
		got, ok := validateRequestedLinkScopes(declared, approved, []string{"mail:write", "mail:read", "mail:read"})
		if !ok {
			t.Fatal("expected valid scopes")
		}
		want := []string{"mail:read", "mail:write"}
		if !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
	})

	t.Run("rejects unapproved scope", func(t *testing.T) {
		if _, ok := validateRequestedLinkScopes(declared, approved, []string{"mail:read", "auth:challenge:respond"}); ok {
			t.Fatal("expected unapproved scope to be rejected")
		}
	})

	t.Run("rejects undeclared scope", func(t *testing.T) {
		if _, ok := validateRequestedLinkScopes(declared, approved, []string{"mail:read", "ops:admin"}); ok {
			t.Fatal("expected undeclared scope to be rejected")
		}
	})

	t.Run("rejects empty selection when plugin declares scopes", func(t *testing.T) {
		if _, ok := validateRequestedLinkScopes(declared, approved, []string{}); ok {
			t.Fatal("expected empty scope list to be rejected")
		}
	})
}

func TestUpdateLinkScopesRejectsUnauthenticated(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	h := &MailboxConnectedAppsHandler{}
	r.PATCH("/connected-apps/links/:id/scopes", h.UpdateLinkScopes)

	req := httptest.NewRequestWithContext(t.Context(), http.MethodPatch, "/connected-apps/links/42/scopes", bytes.NewBufferString(`{"delegated_scopes":["mail:read"]}`))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
}
