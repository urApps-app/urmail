package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
	"github.com/bushixiucai/urmail/internal/services/identity/pat"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

type stubMCPServerSource struct {
	recs []plugin.PluginRecord
	err  error
}

func (s *stubMCPServerSource) ListPlugins(context.Context) ([]plugin.PluginRecord, error) {
	return s.recs, s.err
}

type stubMCPCaller struct {
	lastPlugin string
	lastReq    plugingo.ProviderRequest
	resp       plugingo.ProviderResponse
	err        error
	calls      int
}

func (c *stubMCPCaller) Call(_ context.Context, pluginID string, in plugingo.ProviderRequest) (plugingo.ProviderResponse, error) {
	c.calls++
	c.lastPlugin = pluginID
	c.lastReq = in
	return c.resp, c.err
}

type stubMCPAuthorizer struct {
	allowed map[int64]bool
	err     error
}

func (a *stubMCPAuthorizer) AuthorizeMCPMailbox(_ context.Context, _ plugin.PluginRecord, mailboxID int64) (bool, error) {
	if a.err != nil {
		return false, a.err
	}
	return a.allowed[mailboxID], nil
}

func activeMCPServerRecord() plugin.PluginRecord {
	decl, _ := json.Marshal(plugingo.MCPServerDecl{
		ID:               "mcp",
		ProtocolVersions: []string{"2025-03-26"},
		TimeoutMS:        15000,
	})
	return plugin.PluginRecord{
		ID:                 "urmail-mcp",
		Version:            "1.0.0",
		ActiveVersion:      "1.0.0",
		Publisher:          plugin.OfficialPublisher,
		Enabled:            true,
		ApprovedByOperator: true,
		Status:             plugin.StatusRunning,
		Manifest: plugin.Manifest{
			SchemaVersion: contracts.AppPlatformManifestVersion,
			ID:            "urmail-mcp",
			Publisher:     plugin.OfficialPublisher,
			Providers: &contracts.Providers{
				Ext: map[string][]json.RawMessage{
					plugingo.ProviderMCPServer: {decl},
				},
			},
		},
	}
}

func TestMCPThinGateway_FullMatrix(t *testing.T) {
	oauthStore := newV2TestOAuthStore()
	oauthSvc, err := oauth.NewService(oauthStore, "mcp-gateway-test-pepper")
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	if _, err := oauthSvc.EnsureOfficialPublicClient(t.Context()); err != nil {
		t.Fatalf("EnsureOfficialPublicClient: %v", err)
	}
	patSvc, err := pat.NewService(newMemPATStore(), "mcp-pat-pepper")
	if err != nil {
		t.Fatalf("pat.NewService: %v", err)
	}

	// Create a valid member OAuth token cleanly using device code flow.
	dc, err := oauthSvc.StartDeviceAuthorization(t.Context(), oauth.DeviceAuthorizationRequest{
		ClientID:        oauth.OfficialPublicClientID,
		Scopes:          []string{"mail:read", "calendar:read"},
		SubType:         oauth.SubTypeMailbox,
		DeviceID:        "test-dev",
		VerificationURI: "https://mail.example.com/oauth/device",
	})
	if err != nil {
		t.Fatalf("StartDeviceAuthorization: %v", err)
	}
	if err := oauthSvc.ApproveDeviceCode(t.Context(), oauth.ApproveDeviceCodeRequest{
		UserCode:  dc.UserCode,
		TenantID:  1,
		SubType:   oauth.SubTypeMailbox,
		MailboxID: 77,
	}); err != nil {
		t.Fatalf("ApproveDeviceCode: %v", err)
	}
	memberOAuthPair, err := oauthSvc.PollDeviceToken(t.Context(), oauth.DeviceTokenRequest{
		ClientID:   oauth.OfficialPublicClientID,
		DeviceCode: dc.DeviceCode,
	})
	if err != nil {
		t.Fatalf("PollDeviceToken: %v", err)
	}

	// Admin OAuth token (client_credentials / SubType=admin, MailboxID=0).
	tid := int64(1)
	adminClient, err := oauthSvc.RegisterInternalClient(t.Context(), oauth.DynamicClientRegistrationRequest{
		TenantID:   &tid,
		ClientName: "admin-cli",
		GrantTypes: []string{oauth.GrantClientCredentials},
		Scopes:     []string{"domains:read"},
	})
	if err != nil {
		t.Fatalf("RegisterInternalClient admin: %v", err)
	}
	adminOAuthPair, err := oauthSvc.ClientCredentials(t.Context(), oauth.ClientCredentialsRequest{
		ClientID:     adminClient.Client.ClientID,
		ClientSecret: adminClient.ClientSecret,
		Scopes:       []string{"domains:read"},
	})
	if err != nil {
		t.Fatalf("ClientCredentials admin: %v", err)
	}

	// Member PAT (urp_).
	patCreated, err := patSvc.Create(t.Context(), pat.CreateParams{
		TenantID:  1,
		UserID:    77,
		MailboxID: 77,
		Name:      "mcp-cli",
		Scopes:    []string{"mail:read", "mail:draft"},
	})
	if err != nil {
		t.Fatalf("pat.Create: %v", err)
	}

	src := &stubMCPServerSource{}
	caller := &stubMCPCaller{}
	authz := &stubMCPAuthorizer{allowed: map[int64]bool{77: true}}
	safeMode := false
	var safeErr error
	var audits []MCPHTTPAuditEvent

	svc, err := New(Options{
		MCPResourceBaseURL: "https://mail.example.com",
		MCPServerSource:    src,
		MCPCaller:          caller,
		MCPAuthorizer:      authz,
		SafeMode:           func(context.Context) (bool, error) { return safeMode, safeErr },
		MailboxAddress: func(_ context.Context, _, mbID int64) (string, error) {
			if mbID == 77 {
				return "alice@example.com", nil
			}
			return "", errors.New("not found")
		},
		MCPAudit: func(_ context.Context, ev MCPHTTPAuditEvent) {
			audits = append(audits, ev)
		},
		OpenAPI: &OpenAPIDeps{
			OAuth: oauthSvc,
			PATs:  patSvc,
			SessionResolver: func(_ context.Context, _ *http.Request) (*principal.Principal, error) {
				// Even if SessionResolver succeeds on cookies, /mcp MUST reject cookie auth!
				return &principal.Principal{TenantID: 1, MailboxID: 77, SubType: principal.SubTypeMailbox}, nil
			},
		},
	})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}

	// 1. Uninstalled / disabled mcp.server@1 -> 404 on /mcp AND 404 on /.well-known/oauth-protected-resource/mcp.
	for _, target := range []struct{ method, path string }{
		{http.MethodPost, "/mcp"},
		{http.MethodGet, "/mcp"},
		{http.MethodGet, "/.well-known/oauth-protected-resource/mcp"},
	} {
		req := httptest.NewRequestWithContext(t.Context(), target.method, target.path, nil)
		w := httptest.NewRecorder()
		svc.Router().ServeHTTP(w, req)
		if w.Code != http.StatusNotFound {
			t.Fatalf("%s %s without plugin: status=%d, want 404 (body=%s)", target.method, target.path, w.Code, w.Body.String())
		}
	}

	// Activate mcp.server@1 plugin.
	src.recs = []plugin.PluginRecord{activeMCPServerRecord()}

	// 2. /.well-known/oauth-protected-resource/mcp returns RFC 9728 metadata when active.
	prmReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/.well-known/oauth-protected-resource/mcp", nil)
	prmRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(prmRec, prmReq)
	if prmRec.Code != http.StatusOK {
		t.Fatalf("GET /.well-known/oauth-protected-resource/mcp status=%d, want 200", prmRec.Code)
	}
	var prm struct {
		Resource             string   `json:"resource"`
		AuthorizationServers []string `json:"authorization_servers"`
		ScopesSupported      []string `json:"scopes_supported"`
	}
	if err := json.Unmarshal(prmRec.Body.Bytes(), &prm); err != nil {
		t.Fatalf("unmarshal PRM: %v", err)
	}
	if prm.Resource != "https://mail.example.com/mcp" || !slices.Equal(prm.AuthorizationServers, []string{"https://mail.example.com"}) {
		t.Fatalf("unexpected PRM: %+v", prm)
	}
	if !slices.Equal(prm.ScopesSupported, oauth.SupportedMemberScopes()) {
		t.Fatalf("PRM scopes_supported mismatch: got %v, want %v", prm.ScopesSupported, oauth.SupportedMemberScopes())
	}

	// 3. Safe Mode active -> 503.
	safeMode = true
	smReq := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/mcp", strings.NewReader(`{}`))
	smReq.Header.Set("Authorization", "Bearer "+memberOAuthPair.AccessToken)
	smRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(smRec, smReq)
	if smRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("safe mode POST /mcp status=%d, want 503", smRec.Code)
	}
	safeMode = false

	// 4. GET /mcp (and PUT /mcp) -> 405 with Allow: POST, DELETE.
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		mReq := httptest.NewRequestWithContext(t.Context(), method, "/mcp", nil)
		mRec := httptest.NewRecorder()
		svc.Router().ServeHTTP(mRec, mReq)
		if mRec.Code != http.StatusMethodNotAllowed || mRec.Header().Get("Allow") != "POST, DELETE" {
			t.Fatalf("%s /mcp status=%d Allow=%q, want 405 Allow=POST, DELETE", method, mRec.Code, mRec.Header().Get("Allow"))
		}
	}

	// 5. Missing Bearer & Cookie-only -> 401 with RFC 9728 WWW-Authenticate header.
	wantWWW := `Bearer resource_metadata="https://mail.example.com/.well-known/oauth-protected-resource/mcp"`
	for _, name := range []string{"no_auth", "cookie_only", "invalid_bearer"} {
		uReq := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/mcp", strings.NewReader(`{}`))
		switch name {
		case "cookie_only":
			uReq.AddCookie(&http.Cookie{Name: CookieMailSID, Value: "session-cookie"})
		case "invalid_bearer":
			uReq.Header.Set("Authorization", "Bearer invalid-token")
		}
		uRec := httptest.NewRecorder()
		svc.Router().ServeHTTP(uRec, uReq)
		if uRec.Code != http.StatusUnauthorized {
			t.Fatalf("%s POST /mcp status=%d, want 401", name, uRec.Code)
		}
		if got := uRec.Header().Get("WWW-Authenticate"); got != wantWWW {
			t.Fatalf("%s WWW-Authenticate = %q, want %q", name, got, wantWWW)
		}
	}

	// 6. urk_ API key and admin OAuth token rejected with 403.
	for _, tc := range []struct {
		name  string
		token string
	}{
		{"api_key_urk", "urk_live_secret"},
		{"admin_oauth", adminOAuthPair.AccessToken},
	} {
		aReq := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/mcp", strings.NewReader(`{}`))
		aReq.Header.Set("Authorization", "Bearer "+tc.token)
		aRec := httptest.NewRecorder()
		svc.Router().ServeHTTP(aRec, aReq)
		if aRec.Code != http.StatusForbidden {
			t.Fatalf("%s POST /mcp status=%d, want 403 (body=%s)", tc.name, aRec.Code, aRec.Body.String())
		}
	}

	// 7. Member without plugin grant / enablement -> 403.
	authz.allowed[77] = false
	dReq := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/mcp", strings.NewReader(`{}`))
	dReq.Header.Set("Authorization", "Bearer "+memberOAuthPair.AccessToken)
	dRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(dRec, dReq)
	if dRec.Code != http.StatusForbidden {
		t.Fatalf("member not enabled POST /mcp status=%d, want 403", dRec.Code)
	}
	authz.allowed[77] = true

	// 8. Happy path POST /mcp (OAuth 2.1) with strict response header allowlist.
	respData, _ := json.Marshal(plugingo.MCPHTTPResponse{
		Status: http.StatusOK,
		Headers: map[string]string{
			"Content-Type":         "application/json; charset=utf-8",
			"Mcp-Session-Id":       "sess-123",
			"MCP-Protocol-Version": "2025-03-26",
			"Cache-Control":        "no-store",
			"Retry-After":          "5",
			"Set-Cookie":           "evil=1",
			"X-Evil-Header":        "nope",
			"Location":             "https://evil.example/",
		},
		Body: `{"jsonrpc":"2.0","id":1,"result":{"ok":true}}`,
	})
	caller.resp = plugingo.ProviderResponse{OK: true, Data: respData}

	okReq := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	okReq.Header.Set("Authorization", "Bearer "+memberOAuthPair.AccessToken)
	okReq.Header.Set("Content-Type", "application/json")
	okReq.Header.Set("Accept", "application/json, text/event-stream")
	okReq.Header.Set("Mcp-Session-Id", "sess-prev")
	okReq.Header.Set("MCP-Protocol-Version", "2025-03-26")
	okRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(okRec, okReq)

	if okRec.Code != http.StatusOK {
		t.Fatalf("happy path POST /mcp status=%d body=%s", okRec.Code, okRec.Body.String())
	}
	if okRec.Header().Get("Content-Type") != "application/json; charset=utf-8" ||
		okRec.Header().Get("Mcp-Session-Id") != "sess-123" ||
		okRec.Header().Get("MCP-Protocol-Version") != "2025-03-26" ||
		okRec.Header().Get("Cache-Control") != "no-store" ||
		okRec.Header().Get("Retry-After") != "5" {
		t.Fatalf("missing allowlisted headers: %+v", okRec.Header())
	}
	for _, forbidden := range []string{"Set-Cookie", "X-Evil-Header", "Location"} {
		if okRec.Header().Get(forbidden) != "" {
			t.Fatalf("forbidden header %s leaked: %q", forbidden, okRec.Header().Get(forbidden))
		}
	}
	if caller.lastPlugin != "urmail-mcp" || !caller.lastReq.EnforceCallerScopes ||
		caller.lastReq.CallerAuthType != "oauth" || caller.lastReq.Contract != plugingo.ProviderMCPServer ||
		caller.lastReq.MailboxID != 77 || !slices.Equal(caller.lastReq.CallerScopes, []string{"mail:read", "calendar:read"}) {
		t.Fatalf("unexpected ProviderRequest: plugin=%q req=%+v", caller.lastPlugin, caller.lastReq)
	}
	var forwardedReq plugingo.MCPHTTPRequest
	if err := json.Unmarshal(caller.lastReq.Payload, &forwardedReq); err != nil {
		t.Fatalf("unmarshal forwarded MCPHTTPRequest: %v", err)
	}
	if forwardedReq.Principal.MailboxAddress != "alice@example.com" || forwardedReq.Headers.MCPSessionID != "sess-prev" {
		t.Fatalf("unexpected forwarded MCPHTTPRequest: %+v", forwardedReq)
	}

	// 9. Happy path DELETE /mcp with PAT (urp_) returning 202 Accepted + invalid Content-Type stripped.
	delData, _ := json.Marshal(plugingo.MCPHTTPResponse{
		Status: http.StatusAccepted,
		Headers: map[string]string{
			"Content-Type": "text/html", // MUST be stripped!
		},
	})
	caller.resp = plugingo.ProviderResponse{OK: true, Data: delData}
	delReq := httptest.NewRequestWithContext(t.Context(), http.MethodDelete, "/mcp", nil)
	delReq.Header.Set("Authorization", "Bearer "+patCreated.Plaintext)
	delReq.Header.Set("Mcp-Session-Id", "sess-123")
	delRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusAccepted {
		t.Fatalf("PAT DELETE /mcp status=%d, want 202", delRec.Code)
	}
	if delRec.Header().Get("Content-Type") != "" {
		t.Fatalf("non-allowlisted text/html Content-Type should be stripped, got %q", delRec.Header().Get("Content-Type"))
	}
	if caller.lastReq.CallerAuthType != "pat" || !caller.lastReq.EnforceCallerScopes {
		t.Fatalf("PAT ProviderRequest mismatch: %+v", caller.lastReq)
	}

	// 10. Body > 1 MiB -> 413 Payload Too Large.
	bigReq := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/mcp", strings.NewReader(strings.Repeat("x", (1<<20)+10)))
	bigReq.Header.Set("Authorization", "Bearer "+patCreated.Plaintext)
	bigRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(bigRec, bigReq)
	if bigRec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body status=%d, want 413", bigRec.Code)
	}

	// 11. Metadata-only audit recorded for calls (no body/args fields exist on MCPHTTPAuditEvent).
	var sawOAuth200, sawPAT202 bool
	for _, a := range audits {
		if a.PluginID == "urmail-mcp" && a.MailboxID == 77 && a.AuthType == "oauth" && a.Status == http.StatusOK {
			sawOAuth200 = true
		}
		if a.PluginID == "urmail-mcp" && a.MailboxID == 77 && a.AuthType == "pat" && a.Status == http.StatusAccepted {
			sawPAT202 = true
		}
	}
	if !sawOAuth200 || !sawPAT202 {
		t.Fatalf("expected oauth 200 and pat 202 audit events, got %+v", audits)
	}
}

func TestIsMailboxSafePATScope_DelegatesToCanonicalOAuth(t *testing.T) {
	for _, s := range []string{"mail:draft", "mail:delete", "calendar:delete", "directory:read", "apps:read", "apps:write", "apps:destructive", "pats:read"} {
		if !isMailboxSafePATScope(s) {
			t.Errorf("isMailboxSafePATScope(%q) = false, want true", s)
		}
	}
	for _, s := range []string{"offline_access", "domains:write", "directory:sync", "plugins:write"} {
		if isMailboxSafePATScope(s) {
			t.Errorf("isMailboxSafePATScope(%q) = true, want false", s)
		}
	}
}
