package middleware

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxprincipal"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
)

type stubOAuthVerifier struct {
	tokens map[string]*oauth.AccessTokenInfo
	calls  int
}

func (s *stubOAuthVerifier) VerifyAccessToken(_ context.Context, raw string) (*oauth.AccessTokenInfo, error) {
	s.calls++
	if info, ok := s.tokens[raw]; ok {
		cloned := *info
		cloned.Scopes = append([]string(nil), info.Scopes...)
		return &cloned, nil
	}
	return nil, oauth.ErrInvalidToken
}

type stubMailboxIdentities struct {
	byKey map[[2]int64]MailboxIdentity
	err   error
}

func (s *stubMailboxIdentities) GetActiveMailboxIdentity(_ context.Context, tenantID, mailboxID int64) (MailboxIdentity, error) {
	if s.err != nil {
		return MailboxIdentity{}, s.err
	}
	ident, ok := s.byKey[[2]int64{tenantID, mailboxID}]
	if !ok {
		return MailboxIdentity{}, ErrMailboxInactive
	}
	return ident, nil
}

type stubBrandMatcher struct {
	allowed map[[2]int64]bool
}

func (s stubBrandMatcher) BrandTenantMatches(_ context.Context, tenantID, brandID int64) bool {
	return s.allowed[[2]int64{tenantID, brandID}]
}

type stubSessionLookup struct {
	sessions map[string]mailbox.Session
}

func (s *stubSessionLookup) GetMailboxSession(_ context.Context, tokenHash string) (mailbox.Session, error) {
	if sess, ok := s.sessions[tokenHash]; ok {
		return sess, nil
	}
	return mailbox.Session{}, errors.New("not found")
}

func decodeErrCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		return ""
	}
	return body.Error.Code
}

func TestRequireMemberAuthOAuthScopesAndSessionOnlyRoutes(t *testing.T) {
	gin.SetMode(gin.TestMode)

	now := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	verifier := &stubOAuthVerifier{
		tokens: map[string]*oauth.AccessTokenInfo{
			"uro_at_read_only": {
				ClientID:         oauth.OfficialPublicClientID,
				TenantID:         1,
				SubType:          oauth.SubTypeMailbox,
				MailboxID:        42,
				AccountProfileID: 7,
				DeviceID:         "mac-01",
				Scopes:           []string{"mail:read"},
				ExpiresAt:        now.Add(time.Hour),
			},
			"uro_at_full": {
				ClientID:         oauth.OfficialPublicClientID,
				TenantID:         1,
				SubType:          oauth.SubTypeMailbox,
				MailboxID:        42,
				AccountProfileID: 7,
				DeviceID:         "mac-01",
				Scopes:           oauth.SupportedMemberScopes(),
				ExpiresAt:        now.Add(time.Hour),
			},
			"uro_at_admin": {
				ClientID:  "admin-cli",
				TenantID:  1,
				SubType:   oauth.SubTypeAdmin,
				UserID:    9,
				Scopes:    []string{"mail:read"},
				ExpiresAt: now.Add(time.Hour),
			},
			"uro_at_cal_only": {
				ClientID:  oauth.OfficialPublicClientID,
				TenantID:  1,
				SubType:   oauth.SubTypeMailbox,
				MailboxID: 42,
				Scopes:    []string{"calendar:read"},
				ExpiresAt: now.Add(time.Hour),
			},
		},
	}
	identities := &stubMailboxIdentities{
		byKey: map[[2]int64]MailboxIdentity{
			{1, 42}: {
				TenantID:         1,
				MailboxID:        42,
				Address:          "alice@example.test",
				Status:           "active",
				MailReady:        true,
				AccountProfileID: 7,
			},
		},
	}
	cache := NewOAuthTokenCache(30*time.Second, 64)
	mw := RequireMemberAuth(MemberAuthDeps{
		Sessions:   &stubSessionLookup{},
		OAuth:      verifier,
		Mailboxes:  identities,
		ScopeRules: DefaultMemberScopeTable(),
		TokenCache: cache,
		Now:        func() time.Time { return now },
	})

	r := gin.New()
	v1 := r.Group("/api/v1", mw, RequireCSRF())
	okHandler := func(c *gin.Context) {
		sess, _ := GetMailboxSession(c)
		c.JSON(http.StatusOK, gin.H{
			"mailbox_id":  sess.MailboxID,
			"address":     sess.Address,
			"token_hash":  sess.TokenHash,
			"auth_source": c.GetString(ContextAuthSource),
		})
	}
	v1.GET("/mailbox/folders", okHandler)
	v1.GET("/mailbox/messages", okHandler)
	v1.POST("/mailbox/folders/:name/messages/flags", okHandler)
	v1.POST("/mailbox/password", okHandler)
	v1.GET("/mailbox/app-passwords", okHandler)
	v1.POST("/mailbox/forwarding-targets", okHandler)
	v1.GET("/mailbox/mfa/status", okHandler)
	v1.POST("/mailbox/connected-apps/:plugin_id/bind-token", okHandler)
	v1.POST("/mailbox/rules/takeover", okHandler)
	v1.POST("/mailbox/data/import/:action", okHandler)
	v1.DELETE("/mailbox/session", okHandler)
	v1.GET("/mailbox/preferences/appearance", okHandler)
	v1.PATCH("/mailbox/preferences/appearance", okHandler)
	v1.POST("/workspace/ai/tasks/:task", okHandler)
	v1.GET("/workspace/notifications", okHandler)
	v1.POST("/workspace/search", okHandler)
	v1.GET("/workspace/dav-sources", okHandler)
	v1.PATCH("/workspace/dav-sources/:id/sync", okHandler)
	v1.GET("/mailbox/apps/:id/views", okHandler)
	v1.POST("/mailbox/apps/:id/actions", okHandler)
	v1.GET("/mailbox/unregistered-secret-route", okHandler)
	r.GET("/_plugin-ui/:plugin_id/*path", mw, okHandler)

	// 1. mail:read token allows GET folders & messages, sets passwordless session & auth_source=oauth.
	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/v1/mailbox/folders", nil)
	req.Header.Set("Authorization", "Bearer uro_at_read_only")
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /mailbox/folders = %d (%s), want 200", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &payload)
	if payload["address"] != "alice@example.test" || payload["token_hash"] != "" || payload["auth_source"] != "oauth" {
		t.Fatalf("unexpected oauth context payload: %+v", payload)
	}

	// 2. mail:read token denied on POST flags -> 403 OAUTH_SCOPE_DENIED.
	recFlags := httptest.NewRecorder()
	reqFlags := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/v1/mailbox/folders/INBOX/messages/flags", nil)
	reqFlags.Header.Set("Authorization", "Bearer uro_at_read_only")
	r.ServeHTTP(recFlags, reqFlags)
	if recFlags.Code != http.StatusForbidden || decodeErrCode(t, recFlags) != "OAUTH_SCOPE_DENIED" {
		t.Fatalf("POST flags = %d %q, want 403 OAUTH_SCOPE_DENIED", recFlags.Code, recFlags.Body.String())
	}

	// 3. Session-only credential/sensitive endpoints permanently return 403 OAUTH_SESSION_REQUIRED even with full scopes.
	sessionOnly := []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/v1/mailbox/password"},
		{http.MethodGet, "/api/v1/mailbox/app-passwords"},
		{http.MethodPost, "/api/v1/mailbox/forwarding-targets"},
		{http.MethodGet, "/api/v1/mailbox/mfa/status"},
		{http.MethodPost, "/api/v1/mailbox/connected-apps/tg/bind-token"},
		{http.MethodPost, "/api/v1/mailbox/rules/takeover"},
		{http.MethodPost, "/api/v1/mailbox/data/import/start"},
		{http.MethodDelete, "/api/v1/mailbox/session"},
		{http.MethodPatch, "/api/v1/workspace/dav-sources/1/sync"},
	}
	for _, tc := range sessionOnly {
		w := httptest.NewRecorder()
		q := httptest.NewRequestWithContext(context.Background(), tc.method, tc.path, nil)
		q.Header.Set("Authorization", "Bearer uro_at_full")
		r.ServeHTTP(w, q)
		if w.Code != http.StatusForbidden || decodeErrCode(t, w) != "OAUTH_SESSION_REQUIRED" {
			t.Errorf("%s %s = %d %q, want 403 OAUTH_SESSION_REQUIRED", tc.method, tc.path, w.Code, w.Body.String())
		}
	}

	// 4. PAT (urp_) and API Key (urk_) must be rejected with 401 MEMBER_CREDENTIAL_UNSUPPORTED.
	for _, tok := range []string{"urp_secret_pat_token", "urk_secret_api_key"} {
		w := httptest.NewRecorder()
		q := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/v1/mailbox/folders", nil)
		q.Header.Set("Authorization", "Bearer "+tok)
		r.ServeHTTP(w, q)
		if w.Code != http.StatusUnauthorized || decodeErrCode(t, w) != "MEMBER_CREDENTIAL_UNSUPPORTED" {
			t.Errorf("token %s: got %d %q, want 401 MEMBER_CREDENTIAL_UNSUPPORTED", tok, w.Code, w.Body.String())
		}
	}

	// 5. Admin-subject OAuth token rejected on member surface (401).
	wAdmin := httptest.NewRecorder()
	qAdmin := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/v1/mailbox/folders", nil)
	qAdmin.Header.Set("Authorization", "Bearer uro_at_admin")
	r.ServeHTTP(wAdmin, qAdmin)
	if wAdmin.Code != http.StatusUnauthorized {
		t.Fatalf("admin OAuth token on member route = %d, want 401", wAdmin.Code)
	}

	// 6. Unregistered route denied by default (403 OAUTH_SCOPE_DENIED) even with all scopes.
	wUnreg := httptest.NewRecorder()
	qUnreg := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/v1/mailbox/unregistered-secret-route", nil)
	qUnreg.Header.Set("Authorization", "Bearer uro_at_full")
	r.ServeHTTP(wUnreg, qUnreg)
	if wUnreg.Code != http.StatusForbidden || decodeErrCode(t, wUnreg) != "OAUTH_SCOPE_DENIED" {
		t.Fatalf("unregistered route = %d %q, want 403 OAUTH_SCOPE_DENIED", wUnreg.Code, wUnreg.Body.String())
	}

	// 7. New M0-A3 scopes & B-UX-01/B-UX-02 routes succeed with full scopes (including bypassing CSRF even with stale csrf cookie).
	allowedWithFull := []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/v1/mailbox/preferences/appearance"},
		{http.MethodPatch, "/api/v1/mailbox/preferences/appearance"},
		{http.MethodPost, "/api/v1/workspace/ai/tasks/summary"},
		{http.MethodGet, "/api/v1/workspace/notifications"},
		{http.MethodPost, "/api/v1/workspace/search"},
		{http.MethodGet, "/api/v1/workspace/dav-sources"},
		{http.MethodGet, "/api/v1/mailbox/apps/local.crm/views"},
		{http.MethodPost, "/api/v1/mailbox/apps/local.crm/actions"},
		{http.MethodGet, "/_plugin-ui/demo/index.html"},
	}
	for _, tc := range allowedWithFull {
		w := httptest.NewRecorder()
		q := httptest.NewRequestWithContext(context.Background(), tc.method, tc.path, nil)
		q.Header.Set("Authorization", "Bearer uro_at_full")
		q.AddCookie(&http.Cookie{Name: CSRFCookieName, Value: "stale-csrf"})
		r.ServeHTTP(w, q)
		if w.Code != http.StatusOK {
			t.Errorf("%s %s = %d %q, want 200", tc.method, tc.path, w.Code, w.Body.String())
		}
	}

	// 8. /workspace/dav-sources requires BOTH calendar:read AND contacts:read.
	wDav := httptest.NewRecorder()
	qDav := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/v1/workspace/dav-sources", nil)
	qDav.Header.Set("Authorization", "Bearer uro_at_cal_only")
	r.ServeHTTP(wDav, qDav)
	if wDav.Code != http.StatusForbidden || decodeErrCode(t, wDav) != "OAUTH_SCOPE_DENIED" {
		t.Fatalf("dav-sources with only calendar:read = %d %q, want 403 OAUTH_SCOPE_DENIED", wDav.Code, wDav.Body.String())
	}

	// 9. Cross-mailbox / cross-profile query parameters rejected (Security Invariant #1).
	for _, tc := range []struct {
		query string
		code  string
	}{
		{"mailbox_id=999", "CROSS_MAILBOX_DENIED"},
		{"tenant_id=2", "CROSS_MAILBOX_DENIED"},
		{"account_profile_id=999", "PROFILE_MISMATCH"},
	} {
		w := httptest.NewRecorder()
		q := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/v1/mailbox/folders?"+tc.query, nil)
		q.Header.Set("Authorization", "Bearer uro_at_read_only")
		r.ServeHTTP(w, q)
		if w.Code != http.StatusForbidden || decodeErrCode(t, w) != tc.code {
			t.Errorf("query %s = %d %q, want 403 %s", tc.query, w.Code, w.Body.String(), tc.code)
		}
	}
}

func TestRequireMemberAuthBrandHostMismatchAndRevocationCache(t *testing.T) {
	gin.SetMode(gin.TestMode)

	now := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	verifier := &stubOAuthVerifier{
		tokens: map[string]*oauth.AccessTokenInfo{
			"uro_at_cached": {
				ClientID:  oauth.OfficialPublicClientID,
				TenantID:  1,
				SubType:   oauth.SubTypeMailbox,
				MailboxID: 42,
				Scopes:    []string{"mail:read"},
				ExpiresAt: now.Add(time.Hour),
			},
		},
	}
	identities := &stubMailboxIdentities{
		byKey: map[[2]int64]MailboxIdentity{
			{1, 42}: {TenantID: 1, MailboxID: 42, Address: "alice@example.test", Status: "active", MailReady: true},
		},
	}
	cache := NewOAuthTokenCache(30*time.Second, 64)
	brandID := int64(99)

	r := gin.New()
	r.Use(func(c *gin.Context) {
		if brandID > 0 {
			c.Set(ContextBrandID, brandID)
		}
		c.Next()
	})
	r.Use(RequireMemberAuth(MemberAuthDeps{
		OAuth:        verifier,
		Mailboxes:    identities,
		BrandMatcher: stubBrandMatcher{allowed: map[[2]int64]bool{{1, 5}: true}},
		TokenCache:   cache,
		Now:          func() time.Time { return now },
	}))
	r.GET("/api/v1/mailbox/folders", func(c *gin.Context) { c.Status(http.StatusOK) })

	// 1. Mismatched brand host -> 403 BRAND_HOST_TENANT_MISMATCH.
	w1 := httptest.NewRecorder()
	q1 := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/v1/mailbox/folders", nil)
	q1.Header.Set("Authorization", "Bearer uro_at_cached")
	r.ServeHTTP(w1, q1)
	if w1.Code != http.StatusForbidden || decodeErrCode(t, w1) != "BRAND_HOST_TENANT_MISMATCH" {
		t.Fatalf("brand mismatch = %d %q, want 403 BRAND_HOST_TENANT_MISMATCH", w1.Code, w1.Body.String())
	}

	// 2. Matching brand host hits cache without calling verifier a second time.
	brandID = 5
	w2 := httptest.NewRecorder()
	q2 := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/v1/mailbox/folders", nil)
	q2.Header.Set("Authorization", "Bearer uro_at_cached")
	r.ServeHTTP(w2, q2)
	if w2.Code != http.StatusOK {
		t.Fatalf("matching brand = %d, want 200", w2.Code)
	}
	if verifier.calls != 1 {
		t.Fatalf("verifier.calls = %d, want 1 (cached)", verifier.calls)
	}

	// 3. Revocation notification invalidates cache immediately; deleted token returns 401.
	delete(verifier.tokens, "uro_at_cached")
	cache.HandleRevocationPayload(`{"reason":"mailbox","mailbox_id":42}`)
	w3 := httptest.NewRecorder()
	q3 := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/v1/mailbox/folders", nil)
	q3.Header.Set("Authorization", "Bearer uro_at_cached")
	r.ServeHTTP(w3, q3)
	if w3.Code != http.StatusUnauthorized {
		t.Fatalf("after revocation notify = %d, want 401", w3.Code)
	}
}

func TestRequireMemberAuthPreservesLegacyCookieAndBearerSessions(t *testing.T) {
	gin.SetMode(gin.TestMode)

	rawSess := "legacy-session-token-123"
	hash := mailboxprincipal.HashToken(rawSess)
	sessions := &stubSessionLookup{
		sessions: map[string]mailbox.Session{
			hash: {
				TokenHash: hash,
				TenantID:  1,
				MailboxID: 42,
				Address:   "alice@example.test",
				ExpiresAt: time.Now().Add(time.Hour),
			},
		},
	}

	r := gin.New()
	r.Use(RequireMemberAuth(MemberAuthDeps{
		Sessions: sessions,
		OAuth:    &stubOAuthVerifier{},
	}), RequireCSRF())
	r.POST("/api/v1/mailbox/password", func(c *gin.Context) { c.Status(http.StatusOK) })

	// Cookie session WITHOUT CSRF token must still be blocked by RequireCSRF (403).
	wNoCSRF := httptest.NewRecorder()
	qNoCSRF := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/v1/mailbox/password", nil)
	qNoCSRF.AddCookie(&http.Cookie{Name: MailboxSessionCookieFallback, Value: rawSess})
	r.ServeHTTP(wNoCSRF, qNoCSRF)
	if wNoCSRF.Code != http.StatusForbidden {
		t.Fatalf("cookie session without CSRF = %d, want 403", wNoCSRF.Code)
	}

	// Cookie session WITH matching CSRF token succeeds even on session-only /mailbox/password!
	wWithCSRF := httptest.NewRecorder()
	qWithCSRF := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/v1/mailbox/password", nil)
	qWithCSRF.AddCookie(&http.Cookie{Name: MailboxSessionCookieFallback, Value: rawSess})
	qWithCSRF.AddCookie(&http.Cookie{Name: CSRFCookieName, Value: "csrf-ok"})
	qWithCSRF.Header.Set(CSRFHeader, "csrf-ok")
	r.ServeHTTP(wWithCSRF, qWithCSRF)
	if wWithCSRF.Code != http.StatusOK {
		t.Fatalf("cookie session with CSRF on /mailbox/password = %d, want 200", wWithCSRF.Code)
	}
}
