package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

func newOAuthBrowserTestRouter(h *OAuthBrowserHandler) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/oauth/authorize", h.HandleAuthorize)
	r.GET("/.well-known/oauth-authorization-server", h.HandleAuthorizationServerMetadata)
	r.GET("/.well-known/oauth-protected-resource", h.HandleProtectedResourceMetadata)
	r.GET("/.well-known/oauth-protected-resource/mcp", h.HandleProtectedResourceMetadataMCP)
	r.POST("/api/open/v1/oauth/device/code", h.HandleDeviceCode)
	r.POST("/api/open/v1/oauth/device/approve", h.HandleDeviceApprove)
	return r
}

func TestOAuthBrowserAuthorizeRedirects(t *testing.T) {
	h := NewOAuthBrowserHandler(OAuthBrowserOptions{Issuer: "https://mail.example.com"})
	r := newOAuthBrowserTestRouter(h)

	// Default -> /console/oauth/authorize
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/oauth/authorize?response_type=code&client_id=cli-1&redirect_uri=https://app.example.com/cb&state=xyz&code_challenge=abc&code_challenge_method=S256", nil)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusFound {
		t.Fatalf("status = %d, want 302", rec.Code)
	}
	if loc := rec.Header().Get("Location"); !strings.HasPrefix(loc, "/console/oauth/authorize?") {
		t.Fatalf("Location = %q, want prefix /console/oauth/authorize?", loc)
	}

	// Mailbox cookie -> /oauth/consent
	reqMail := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "https://mail.example.com/oauth/authorize?response_type=code&client_id=cli-1&redirect_uri=https://app.example.com/cb&state=st1", nil)
	reqMail.AddCookie(&http.Cookie{Name: CookieMailSIDHost, Value: "mail-sid"})
	recMail := httptest.NewRecorder()
	r.ServeHTTP(recMail, reqMail)
	if recMail.Code != http.StatusFound {
		t.Fatalf("mailbox status = %d, want 302", recMail.Code)
	}
	if loc := recMail.Header().Get("Location"); !strings.HasPrefix(loc, "/oauth/consent?") || !strings.Contains(loc, "state=st1") {
		t.Fatalf("mailbox Location = %q, want prefix /oauth/consent? preserving query", loc)
	}

	// Explicit subject_type=mailbox -> /oauth/consent even without cookie
	reqSub := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "https://mail.example.com/oauth/authorize?response_type=code&client_id=urmail-official-app&subject_type=mailbox&redirect_uri=http://127.0.0.1:53121/callback", nil)
	recSub := httptest.NewRecorder()
	r.ServeHTTP(recSub, reqSub)
	if recSub.Code != http.StatusFound {
		t.Fatalf("subject_type=mailbox status = %d, want 302", recSub.Code)
	}
	if loc := recSub.Header().Get("Location"); !strings.HasPrefix(loc, "/oauth/consent?") {
		t.Fatalf("subject_type=mailbox Location = %q, want prefix /oauth/consent?", loc)
	}

	// Missing client_id -> 400
	reqBad := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/oauth/authorize?response_type=code&redirect_uri=https://app.example.com/cb", nil)
	recBad := httptest.NewRecorder()
	r.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("bad status = %d, want 400", recBad.Code)
	}
}

func TestOAuthBrowserAuthorizeConsentTargetRouting(t *testing.T) {
	h := NewOAuthBrowserHandler(OAuthBrowserOptions{Issuer: "https://mail.example.com"})
	r := newOAuthBrowserTestRouter(h)

	adminCookie := &http.Cookie{Name: CookieAdminSIDHost, Value: "admin-sid"}
	mailCookie := &http.Cookie{Name: CookieMailSIDHost, Value: "mail-sid"}

	tests := []struct {
		name       string
		target     string
		cookies    []*http.Cookie
		wantPrefix string
	}{
		{
			name:       "official public client with admin cookie routes to mailbox consent",
			target:     "https://mail.example.com/oauth/authorize?response_type=code&client_id=urmail-official-app&scope=mail:read+offline_access&redirect_uri=http://127.0.0.1:53121/callback",
			cookies:    []*http.Cookie{adminCookie},
			wantPrefix: "/oauth/consent?",
		},
		{
			name:       "official public client without cookies routes to mailbox consent",
			target:     "https://mail.example.com/oauth/authorize?response_type=code&client_id=urmail-official-app&scope=mail:read+calendar:read&redirect_uri=http://127.0.0.1:53121/callback",
			wantPrefix: "/oauth/consent?",
		},
		{
			name:       "official public client without scope and with admin cookie routes to mailbox consent",
			target:     "https://mail.example.com/oauth/authorize?response_type=code&client_id=urmail-official-app&redirect_uri=http://127.0.0.1:53121/callback",
			cookies:    []*http.Cookie{adminCookie},
			wantPrefix: "/oauth/consent?",
		},
		{
			name:       "non-official client with mailbox-only scopes and admin cookie routes to mailbox consent",
			target:     "https://mail.example.com/oauth/authorize?response_type=code&client_id=third-party-cli&scope=mail:read+calendar:write+contacts:read+directory:read+tasks:read+notes:read+apps:read+ai:run+workspace:read+offline_access&redirect_uri=https://app.example.com/cb",
			cookies:    []*http.Cookie{adminCookie},
			wantPrefix: "/oauth/consent?",
		},
		{
			name:       "non-official client with mailbox-only scopes and no cookies routes to mailbox consent",
			target:     "https://mail.example.com/oauth/authorize?response_type=code&client_id=third-party-cli&scope=mail:read+offline_access&redirect_uri=https://app.example.com/cb",
			wantPrefix: "/oauth/consent?",
		},
		{
			name:       "admin RBAC scopes with admin cookie routes to console authorize",
			target:     "https://mail.example.com/oauth/authorize?response_type=code&client_id=admin-cli&scope=domains:read&redirect_uri=https://app.example.com/cb",
			cookies:    []*http.Cookie{adminCookie},
			wantPrefix: "/console/oauth/authorize?",
		},
		{
			name:       "mixed member and admin scopes with admin cookie routes to console authorize",
			target:     "https://mail.example.com/oauth/authorize?response_type=code&client_id=admin-cli&scope=mail:read+domains:read&redirect_uri=https://app.example.com/cb",
			cookies:    []*http.Cookie{adminCookie, mailCookie},
			wantPrefix: "/console/oauth/authorize?",
		},
		{
			name:       "explicit subject_type=admin overrides official client and member scopes",
			target:     "https://mail.example.com/oauth/authorize?response_type=code&client_id=urmail-official-app&subject_type=admin&scope=mail:read&redirect_uri=https://app.example.com/cb",
			cookies:    []*http.Cookie{mailCookie},
			wantPrefix: "/console/oauth/authorize?",
		},
		{
			name:       "explicit actor=admin overrides member scopes",
			target:     "https://mail.example.com/oauth/authorize?response_type=code&client_id=third-party-cli&actor=admin&scope=mail:read&redirect_uri=https://app.example.com/cb",
			cookies:    []*http.Cookie{mailCookie},
			wantPrefix: "/console/oauth/authorize?",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, tc.target, nil)
			for _, ck := range tc.cookies {
				req.AddCookie(ck)
			}
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)
			if rec.Code != http.StatusFound {
				t.Fatalf("status = %d, want 302 (body=%s)", rec.Code, rec.Body.String())
			}
			if loc := rec.Header().Get("Location"); !strings.HasPrefix(loc, tc.wantPrefix) {
				t.Fatalf("Location = %q, want prefix %q", loc, tc.wantPrefix)
			}
		})
	}
}

func TestOAuthDiscoveryMetadata(t *testing.T) {
	src := &stubMCPServerSource{}
	h := NewOAuthBrowserHandler(OAuthBrowserOptions{
		Issuer:          "https://mail.example.com",
		MCPServerSource: src,
	})
	r := newOAuthBrowserTestRouter(h)

	// RFC 8414
	reqAS := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/.well-known/oauth-authorization-server", nil)
	recAS := httptest.NewRecorder()
	r.ServeHTTP(recAS, reqAS)
	if recAS.Code != http.StatusOK {
		t.Fatalf("RFC 8414 status = %d, want 200", recAS.Code)
	}
	var asMeta map[string]any
	if err := json.Unmarshal(recAS.Body.Bytes(), &asMeta); err != nil {
		t.Fatalf("unmarshal RFC 8414: %v", err)
	}
	if asMeta["issuer"] != "https://mail.example.com" || asMeta["device_authorization_endpoint"] != "https://mail.example.com/api/open/v1/oauth/device/code" {
		t.Fatalf("unexpected RFC 8414 metadata: %+v", asMeta)
	}
	if _, hasReg := asMeta["registration_endpoint"]; hasReg {
		t.Fatalf("registration_endpoint should be omitted when DCR is not enabled: %+v", asMeta)
	}
	h.SetDynamicRegistrationChecker(func(context.Context) bool { return true })
	recASOn := httptest.NewRecorder()
	r.ServeHTTP(recASOn, reqAS)
	var asMetaOn map[string]any
	if err := json.Unmarshal(recASOn.Body.Bytes(), &asMetaOn); err != nil {
		t.Fatalf("unmarshal RFC 8414 (DCR on): %v", err)
	}
	if asMetaOn["registration_endpoint"] != "https://mail.example.com/api/open/v1/oauth/register" {
		t.Fatalf("registration_endpoint missing when DCR enabled: %+v", asMetaOn)
	}

	// RFC 9728 (root)
	reqPR := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/.well-known/oauth-protected-resource", nil)
	recPR := httptest.NewRecorder()
	r.ServeHTTP(recPR, reqPR)
	if recPR.Code != http.StatusOK {
		t.Fatalf("RFC 9728 status = %d, want 200", recPR.Code)
	}
	var prMeta struct {
		Resource        string   `json:"resource"`
		ScopesSupported []string `json:"scopes_supported"`
	}
	if err := json.Unmarshal(recPR.Body.Bytes(), &prMeta); err != nil {
		t.Fatalf("unmarshal RFC 9728: %v", err)
	}
	if prMeta.Resource != "https://mail.example.com/api/open/v1" {
		t.Fatalf("unexpected RFC 9728 metadata: %+v", prMeta)
	}
	if !slices.Equal(prMeta.ScopesSupported, oauth.SupportedMemberScopes()) {
		t.Fatalf("RFC 9728 scopes_supported mismatch: got %v, want %v", prMeta.ScopesSupported, oauth.SupportedMemberScopes())
	}

	// RFC 9728 (/mcp) -> 404 when no active mcp.server@1 plugin.
	reqMCP404 := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/.well-known/oauth-protected-resource/mcp", nil)
	recMCP404 := httptest.NewRecorder()
	r.ServeHTTP(recMCP404, reqMCP404)
	if recMCP404.Code != http.StatusNotFound {
		t.Fatalf("RFC 9728 /mcp without plugin status = %d, want 404", recMCP404.Code)
	}

	// RFC 9728 (/mcp) -> 200 when mcp.server@1 plugin is active.
	src.recs = []plugin.PluginRecord{activeMCPServerRecord()}
	reqMCP200 := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/.well-known/oauth-protected-resource/mcp", nil)
	recMCP200 := httptest.NewRecorder()
	r.ServeHTTP(recMCP200, reqMCP200)
	if recMCP200.Code != http.StatusOK {
		t.Fatalf("RFC 9728 /mcp with plugin status = %d, want 200", recMCP200.Code)
	}
	var mcpPR struct {
		Resource             string   `json:"resource"`
		AuthorizationServers []string `json:"authorization_servers"`
		ScopesSupported      []string `json:"scopes_supported"`
	}
	if err := json.Unmarshal(recMCP200.Body.Bytes(), &mcpPR); err != nil {
		t.Fatalf("unmarshal RFC 9728 /mcp: %v", err)
	}
	if mcpPR.Resource != "https://mail.example.com/mcp" || !slices.Equal(mcpPR.AuthorizationServers, []string{"https://mail.example.com"}) || !slices.Equal(mcpPR.ScopesSupported, oauth.SupportedMemberScopes()) {
		t.Fatalf("unexpected RFC 9728 /mcp metadata: %+v", mcpPR)
	}
}

func TestOAuthDeviceCodeAndApprove(t *testing.T) {
	h := NewOAuthBrowserHandler(OAuthBrowserOptions{
		Issuer: "https://mail.example.com",
		SessionResolver: func(_ context.Context, _ *http.Request) (*principal.Principal, error) {
			return &principal.Principal{TenantID: 1, UserID: 5, SubType: principal.SubTypeAdmin}, nil
		},
	})
	r := newOAuthBrowserTestRouter(h)

	codeReq := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/open/v1/oauth/device/code", bytes.NewBufferString(`{"client_id":"cli-dev","scope":"openmail:read"}`))
	codeReq.Header.Set("Content-Type", "application/json")
	codeRec := httptest.NewRecorder()
	r.ServeHTTP(codeRec, codeReq)
	if codeRec.Code != http.StatusOK {
		t.Fatalf("device/code status = %d, want 200 (%s)", codeRec.Code, codeRec.Body.String())
	}
	var codeResp map[string]any
	if err := json.Unmarshal(codeRec.Body.Bytes(), &codeResp); err != nil {
		t.Fatalf("unmarshal device/code: %v", err)
	}
	userCode, _ := codeResp["user_code"].(string)
	if userCode == "" || codeResp["device_code"] == "" {
		t.Fatalf("missing codes in response: %+v", codeResp)
	}

	approveReq := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/open/v1/oauth/device/approve", bytes.NewBufferString(`{"user_code":"`+userCode+`","approved":true}`))
	approveReq.Header.Set("Content-Type", "application/json")
	approveRec := httptest.NewRecorder()
	r.ServeHTTP(approveRec, approveReq)
	if approveRec.Code != http.StatusOK {
		t.Fatalf("device/approve status = %d, want 200 (%s)", approveRec.Code, approveRec.Body.String())
	}
	var approveResp map[string]any
	if err := json.Unmarshal(approveRec.Body.Bytes(), &approveResp); err != nil {
		t.Fatalf("unmarshal device/approve: %v", err)
	}
	if approveResp["status"] != "approved" {
		t.Fatalf("device/approve status = %v, want approved", approveResp["status"])
	}
}

func TestOAuthBrowserDeviceCodeUnifiedWithOAuthServiceAcrossRestart(t *testing.T) {
	store := newV2TestOAuthStore()
	svc, err := oauth.NewService(store, "test-pepper")
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	if _, err := svc.EnsureOfficialPublicClient(context.Background()); err != nil {
		t.Fatalf("EnsureOfficialPublicClient: %v", err)
	}

	sessionResolver := func(_ context.Context, _ *http.Request) (*principal.Principal, error) {
		return &principal.Principal{
			TenantID:         1,
			MailboxID:        42,
			AccountProfileID: 9,
			SubType:          principal.SubTypeMailbox,
		}, nil
	}

	// Handler instance 1 issues the device code into the shared oauth.Service store.
	h1 := NewOAuthBrowserHandler(OAuthBrowserOptions{
		Issuer:          "https://mail.example.com",
		DeviceStore:     NewOAuthServiceDeviceCodeStore(svc),
		SessionResolver: sessionResolver,
	})
	r1 := newOAuthBrowserTestRouter(h1)

	codeReq := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/open/v1/oauth/device/code",
		bytes.NewBufferString(`{"client_id":"urmail-official-app","scope":"mail:read offline_access"}`))
	codeReq.Header.Set("Content-Type", "application/json")
	codeRec := httptest.NewRecorder()
	r1.ServeHTTP(codeRec, codeReq)
	if codeRec.Code != http.StatusOK {
		t.Fatalf("device/code status = %d, body = %s", codeRec.Code, codeRec.Body.String())
	}
	var codeResp struct {
		DeviceCode string `json:"device_code"`
		UserCode   string `json:"user_code"`
	}
	if err := json.Unmarshal(codeRec.Body.Bytes(), &codeResp); err != nil {
		t.Fatalf("decode device/code: %v", err)
	}
	if codeResp.DeviceCode == "" || codeResp.UserCode == "" {
		t.Fatalf("missing codes: %+v", codeResp)
	}

	// Handler instance 2 (simulating process restart backed by same PG store) approves the user_code.
	h2 := NewOAuthBrowserHandler(OAuthBrowserOptions{
		Issuer:          "https://mail.example.com",
		DeviceStore:     NewOAuthServiceDeviceCodeStore(svc),
		SessionResolver: sessionResolver,
	})
	r2 := newOAuthBrowserTestRouter(h2)

	approveReq := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/open/v1/oauth/device/approve",
		bytes.NewBufferString(`{"user_code":"`+codeResp.UserCode+`","approved":true}`))
	approveReq.Header.Set("Content-Type", "application/json")
	approveRec := httptest.NewRecorder()
	r2.ServeHTTP(approveRec, approveReq)
	if approveRec.Code != http.StatusOK {
		t.Fatalf("device/approve status = %d, body = %s", approveRec.Code, approveRec.Body.String())
	}

	// Token polling via oauth.Service succeeds and returns tokens bound to mailbox 42 / profile 9.
	pair, err := svc.PollDeviceToken(context.Background(), oauth.DeviceTokenRequest{
		ClientID:   oauth.OfficialPublicClientID,
		DeviceCode: codeResp.DeviceCode,
	})
	if err != nil {
		t.Fatalf("PollDeviceToken: %v", err)
	}
	if pair.AccessToken == "" || pair.RefreshToken == "" || pair.MailboxID != 42 || pair.AccountProfileID != 9 {
		t.Fatalf("unexpected token pair: %+v", pair)
	}
}
