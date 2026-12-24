package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
)

type stubAIOAuthVerifier struct {
	info *oauth.AccessTokenInfo
}

func (s stubAIOAuthVerifier) VerifyAccessToken(_ context.Context, raw string) (*oauth.AccessTokenInfo, error) {
	if raw == "uro_valid_ai_token" && s.info != nil {
		return s.info, nil
	}
	return nil, oauth.ErrInvalidToken
}

type stubAIMailboxIdentityLookup struct{}

func (stubAIMailboxIdentityLookup) GetActiveMailboxIdentity(_ context.Context, tenantID, mailboxID int64) (middleware.MailboxIdentity, error) {
	return middleware.MailboxIdentity{
		TenantID:         tenantID,
		MailboxID:        mailboxID,
		Address:          "alice@example.test",
		Status:           "active",
		MailReady:        true,
		AccountProfileID: 9,
	}, nil
}

func TestWorkspaceAISummaryRouteAcceptsOAuthBearer(t *testing.T) {
	t.Parallel()
	gin.SetMode(gin.TestMode)

	newRouter := func(scopes []string) *gin.Engine {
		r := gin.New()
		v1 := r.Group("/api/v1")
		memberAuth := middleware.RequireMemberAuth(middleware.MemberAuthDeps{
			OAuth: stubAIOAuthVerifier{info: &oauth.AccessTokenInfo{
				TenantID:         1,
				MailboxID:        42,
				AccountProfileID: 9,
				SubType:          oauth.SubTypeMailbox,
				ClientID:         oauth.OfficialPublicClientID,
				Scopes:           scopes,
				ExpiresAt:        time.Now().Add(time.Hour),
			}},
			Mailboxes:  stubAIMailboxIdentityLookup{},
			ScopeRules: middleware.DefaultMemberScopeTable(),
		})
		ws := v1.Group("")
		ws.Use(memberAuth, middleware.RequireCSRF())
		ai := &WorkspaceAIHandler{Platform: &WorkspacePlatformHandler{}}
		ai.RegisterMemberRoutes(ws)
		return r
	}

	t.Run("with ai:run scope passes auth and CSRF", func(t *testing.T) {
		r := newRouter(oauth.SupportedMemberScopes())
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/workspace/ai/tasks/summary", strings.NewReader(`{}`))
		req.Header.Set("Authorization", "Bearer uro_valid_ai_token")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code == http.StatusUnauthorized || w.Code == http.StatusForbidden {
			t.Fatalf("expected OAuth Bearer with ai:run to pass auth & CSRF, got %d body=%s", w.Code, w.Body.String())
		}
	})

	t.Run("without ai:run scope returns 403 OAUTH_SCOPE_DENIED", func(t *testing.T) {
		r := newRouter([]string{"mail:read"})
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/workspace/ai/tasks/summary", strings.NewReader(`{}`))
		req.Header.Set("Authorization", "Bearer uro_valid_ai_token")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403; body=%s", w.Code, w.Body.String())
		}
	})
}
