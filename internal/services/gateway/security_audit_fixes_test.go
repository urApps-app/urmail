package gateway

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/services/identity/apikey"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
	"github.com/bushixiucai/urmail/internal/services/identity/pat"
	"github.com/bushixiucai/urmail/internal/services/identity/sso"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/services/integration/webhook"
)

func TestSecurityAudit_P0_1_OAuthAuthorizeAndDeviceLookupRejectNonInteractiveCreds(t *testing.T) {
	ctx := context.Background()
	oauthStore := newV2TestOAuthStore()
	oauthSvc, err := oauth.NewService(oauthStore, "audit-pepper")
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	if _, err := oauthSvc.EnsureOfficialPublicClient(ctx); err != nil {
		t.Fatalf("EnsureOfficialPublicClient: %v", err)
	}
	tid := int64(1)
	adminClient, err := oauthSvc.RegisterInternalClient(ctx, oauth.DynamicClientRegistrationRequest{
		TenantID:                &tid,
		ClientName:              "admin-cli",
		RedirectURIs:            []string{"https://app.example.test/cb"},
		GrantTypes:              []string{oauth.GrantAuthorizationCode, oauth.GrantRefreshToken},
		Scopes:                  []string{"domains:read", "oauth:write"},
		TokenEndpointAuthMethod: oauth.TokenAuthMethodNone,
	})
	if err != nil {
		t.Fatalf("RegisterInternalClient: %v", err)
	}

	apiKeySvc, err := apikey.NewService(newMemAPIKeyStore(), "audit-key-pepper")
	if err != nil {
		t.Fatalf("apikey.NewService: %v", err)
	}
	issuedKey, err := apiKeySvc.Create(ctx, apikey.CreateParams{
		TenantID:        &tid,
		CreatedByUserID: 7,
		Name:            "super-admin-key",
		ScopeLevel:      apikey.ScopeLevelTenant,
		Scopes:          []string{"domains:read", "oauth:write"},
	})
	if err != nil {
		t.Fatalf("apiKeySvc.Create: %v", err)
	}

	svc, err := New(Options{
		PrincipalSecret: "audit-principal-secret-32-bytes-long",
		OpenAPI: &OpenAPIDeps{
			OAuth:   oauthSvc,
			APIKeys: apiKeySvc,
			AdminScopeResolver: func(context.Context, int64) (bool, string, []int64, []string, error) {
				return true, "all", nil, nil, nil
			},
		},
	})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}

	sum := sha256.Sum256([]byte("abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])

	// Super-admin urk_ API key MUST be rejected (403) for both admin and mailbox sub_type on POST /oauth/authorize.
	for _, subType := range []string{oauth.SubTypeAdmin, oauth.SubTypeMailbox} {
		payload, _ := json.Marshal(map[string]any{
			"client_id":             adminClient.Client.ClientID,
			"sub_type":              subType,
			"redirect_uri":          "https://app.example.test/cb",
			"scopes":                []string{"domains:read"},
			"code_challenge":        challenge,
			"code_challenge_method": "S256",
		})
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/open/v1/oauth/authorize", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+issuedKey.Plaintext)
		rec := httptest.NewRecorder()
		svc.Router().ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("POST /oauth/authorize (sub_type=%s) with urk_ API key = %d, want 403; body=%s", subType, rec.Code, rec.Body.String())
		}
	}

	// Non-interactive urk_ API key MUST also be rejected on GET /oauth/device/lookup and POST /oauth/device/approve.
	lookupReq := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/open/v1/oauth/device/lookup?user_code=ABCD-EFGH", nil)
	lookupReq.Header.Set("Authorization", "Bearer "+issuedKey.Plaintext)
	lookupRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(lookupRec, lookupReq)
	if lookupRec.Code != http.StatusForbidden {
		t.Fatalf("GET /oauth/device/lookup with urk_ API key = %d, want 403; body=%s", lookupRec.Code, lookupRec.Body.String())
	}

	approveReq := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/open/v1/oauth/device/approve", strings.NewReader(`{"user_code":"ABCD-EFGH","approved":true}`))
	approveReq.Header.Set("Content-Type", "application/json")
	approveReq.Header.Set("Authorization", "Bearer "+issuedKey.Plaintext)
	approveRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(approveRec, approveReq)
	if approveRec.Code != http.StatusForbidden {
		t.Fatalf("POST /oauth/device/approve with urk_ API key = %d, want 403; body=%s", approveRec.Code, approveRec.Body.String())
	}
}

func TestSecurityAudit_P0_2_DeleteOAuthDeviceScopedToCallerSubject(t *testing.T) {
	ctx := context.Background()
	oauthStore := newV2TestOAuthStore()
	oauthSvc, err := oauth.NewService(oauthStore, "audit-pepper")
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	if _, err := oauthSvc.EnsureOfficialPublicClient(ctx); err != nil {
		t.Fatalf("EnsureOfficialPublicClient: %v", err)
	}

	verifier := "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])

	issueMailboxToken := func(mbID, profID int64, deviceID string) string {
		t.Helper()
		authRes, err := oauthSvc.Authorize(ctx, oauth.AuthorizeRequest{
			ClientID:            oauth.OfficialPublicClientID,
			TenantID:            1,
			SubType:             oauth.SubTypeMailbox,
			MailboxID:           mbID,
			AccountProfileID:    profID,
			DeviceID:            deviceID,
			RedirectURI:         "http://127.0.0.1:53121/callback",
			Scopes:              []string{"mail:read", "offline_access"},
			CodeChallenge:       challenge,
			CodeChallengeMethod: oauth.CodeChallengeMethodS256,
		})
		if err != nil {
			t.Fatalf("Authorize: %v", err)
		}
		pair, err := oauthSvc.ExchangeAuthorizationCode(ctx, oauth.AuthorizationCodeTokenRequest{
			ClientID:     oauth.OfficialPublicClientID,
			Code:         authRes.Code,
			RedirectURI:  "http://127.0.0.1:53121/callback",
			CodeVerifier: verifier,
		})
		if err != nil {
			t.Fatalf("Exchange: %v", err)
		}
		return pair.AccessToken
	}

	tokA := issueMailboxToken(11, 111, "shared-dev")
	tokB := issueMailboxToken(22, 222, "shared-dev")

	svc, err := New(Options{
		PrincipalSecret: "audit-principal-secret-32-bytes-long",
		OpenAPI: &OpenAPIDeps{
			OAuth: oauthSvc,
			SessionResolver: func(_ context.Context, r *http.Request) (*principal.Principal, error) {
				if r.Header.Get("Authorization") == "Bearer mb-a-session" {
					return &principal.Principal{
						TenantID:         1,
						MailboxID:        11,
						AccountProfileID: 111,
						SubType:          principal.SubTypeMailbox,
						Role:             "mailbox_user",
						AuthType:         principal.AuthTypeSession,
					}, nil
				}
				return nil, ErrSessionNotFound
			},
		},
	})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}

	// Mailbox A revokes "shared-dev" -> must revoke ONLY mailbox A's token, NOT mailbox B's.
	delReq := httptest.NewRequestWithContext(ctx, http.MethodDelete, "/api/open/v1/oauth/devices/shared-dev", nil)
	delReq.Header.Set("Authorization", "Bearer mb-a-session")
	delRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE /oauth/devices/shared-dev = %d, want 200; body=%s", delRec.Code, delRec.Body.String())
	}
	if _, err := oauthSvc.VerifyAccessToken(ctx, tokA); err == nil {
		t.Fatal("mailbox A token should have been revoked")
	}
	if _, err := oauthSvc.VerifyAccessToken(ctx, tokB); err != nil {
		t.Fatalf("mailbox B token must stay valid after mailbox A revokes same device_id: %v", err)
	}

	// OAuth token bound to "shared-dev" cannot revoke a different device_id.
	otherDel := httptest.NewRequestWithContext(ctx, http.MethodDelete, "/api/open/v1/oauth/devices/other-dev", nil)
	otherDel.Header.Set("Authorization", "Bearer "+tokB)
	otherRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(otherRec, otherDel)
	if otherRec.Code != http.StatusForbidden {
		t.Fatalf("OAuth token deleting different device_id = %d, want 403; body=%s", otherRec.Code, otherRec.Body.String())
	}

	// Unbound OAuth token (DeviceID == "") MUST NOT revoke any device, even for the same mailbox.
	unboundTokB := issueMailboxToken(22, 222, "")
	unboundDel := httptest.NewRequestWithContext(ctx, http.MethodDelete, "/api/open/v1/oauth/devices/shared-dev", nil)
	unboundDel.Header.Set("Authorization", "Bearer "+unboundTokB)
	unboundRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(unboundRec, unboundDel)
	if unboundRec.Code != http.StatusForbidden {
		t.Fatalf("unbound OAuth token deleting device = %d, want 403; body=%s", unboundRec.Code, unboundRec.Body.String())
	}
	if _, err := oauthSvc.VerifyAccessToken(ctx, tokB); err != nil {
		t.Fatalf("mailbox B shared-dev token must remain valid after rejected unbound OAuth delete: %v", err)
	}
}

func TestSecurityAudit_P0_3_ClientBFFAuthTypeAndScopeEnforcement(t *testing.T) {
	ctx := context.Background()
	oauthStore := newV2TestOAuthStore()
	oauthSvc, err := oauth.NewService(oauthStore, "audit-pepper")
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	if _, err := oauthSvc.EnsureOfficialPublicClient(ctx); err != nil {
		t.Fatalf("EnsureOfficialPublicClient: %v", err)
	}
	patSvc, err := pat.NewService(newMemPATStore(), "audit-pat-pepper")
	if err != nil {
		t.Fatalf("pat.NewService: %v", err)
	}
	issuedPAT, err := patSvc.Create(ctx, pat.CreateParams{
		TenantID:  1,
		MailboxID: 55,
		UserID:    55,
		Name:      "cli-pat",
		Scopes:    []string{"mail:read", "mail:write"},
	})
	if err != nil {
		t.Fatalf("patSvc.Create: %v", err)
	}

	verifier := "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])

	authRes, err := oauthSvc.Authorize(ctx, oauth.AuthorizeRequest{
		ClientID:            oauth.OfficialPublicClientID,
		TenantID:            1,
		SubType:             oauth.SubTypeMailbox,
		MailboxID:           55,
		AccountProfileID:    550,
		DeviceID:            "dev-1",
		RedirectURI:         "http://127.0.0.1:53121/callback",
		Scopes:              []string{"mail:read"},
		CodeChallenge:       challenge,
		CodeChallengeMethod: oauth.CodeChallengeMethodS256,
	})
	if err != nil {
		t.Fatalf("Authorize: %v", err)
	}
	mailReadPair, err := oauthSvc.ExchangeAuthorizationCode(ctx, oauth.AuthorizationCodeTokenRequest{
		ClientID:     oauth.OfficialPublicClientID,
		Code:         authRes.Code,
		RedirectURI:  "http://127.0.0.1:53121/callback",
		CodeVerifier: verifier,
	})
	if err != nil {
		t.Fatalf("Exchange: %v", err)
	}

	svc, err := New(Options{
		PrincipalSecret: "audit-principal-secret-32-bytes-long",
		OpenAPI: &OpenAPIDeps{
			OAuth: oauthSvc,
			PATs:  patSvc,
		},
	})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}

	// 1. urp_ PAT is rejected on /api/client/v1/sync/delta with 403.
	patReq := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/client/v1/sync/delta", nil)
	patReq.Header.Set("Authorization", "Bearer "+issuedPAT.Plaintext)
	patRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(patRec, patReq)
	if patRec.Code != http.StatusForbidden {
		t.Fatalf("PAT on /api/client/v1/sync/delta = %d, want 403; body=%s", patRec.Code, patRec.Body.String())
	}

	// 2. mail:read-only OAuth token is rejected on collections=calendar,notes (403 INSUFFICIENT_SCOPE).
	calReq := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/client/v1/sync/delta?collections=calendar,notes", nil)
	calReq.Header.Set(HeaderClientProtocol, ClientProtocolVersion)
	calReq.Header.Set("Authorization", "Bearer "+mailReadPair.AccessToken)
	calRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(calRec, calReq)
	if calRec.Code != http.StatusForbidden || !strings.Contains(calRec.Body.String(), "INSUFFICIENT_SCOPE") {
		t.Fatalf("mail:read token requesting calendar,notes = %d %s, want 403 INSUFFICIENT_SCOPE", calRec.Code, calRec.Body.String())
	}

	// 3. mail:read-only OAuth token succeeds on collections=mail.
	mailReq := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/client/v1/sync/delta?collections=mail", nil)
	mailReq.Header.Set(HeaderClientProtocol, ClientProtocolVersion)
	mailReq.Header.Set("Authorization", "Bearer "+mailReadPair.AccessToken)
	mailRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(mailRec, mailReq)
	if mailRec.Code != http.StatusOK {
		t.Fatalf("mail:read token requesting mail = %d %s, want 200", mailRec.Code, mailRec.Body.String())
	}

	// 4. Empty-scope OAuth token fails closed on batch and devices (never len(p.Scopes)>0 bypass).
	bff, err := newTestStubClientBFFHandler("audit-principal-secret-32-bytes-long")
	if err != nil {
		t.Fatalf("newTestStubClientBFFHandler: %v", err)
	}
	r := gin.New()
	rg := r.Group("/api/client/v1", func(c *gin.Context) {
		c.Request = c.Request.WithContext(principal.WithContext(c.Request.Context(), principal.Principal{
			TenantID:         1,
			MailboxID:        55,
			AccountProfileID: 550,
			SubType:          principal.SubTypeMailbox,
			AuthType:         principal.AuthTypeOAuth,
			Scopes:           nil, // empty scopes!
		}))
		c.Next()
	})
	bff.RegisterRoutes(rg)

	batchReq := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/client/v1/sync/batch", strings.NewReader(`{
		"operations":[{"op_id":"op-1","collection":"mail","action":"mark_read","linked_account_id":1,"message_id":"m1"}]
	}`))
	batchReq.Header.Set("Content-Type", "application/json")
	batchReq.Header.Set(HeaderIdempotencyKey, "idem-empty-scope")
	batchRec := httptest.NewRecorder()
	r.ServeHTTP(batchRec, batchReq)
	if batchRec.Code != http.StatusOK {
		t.Fatalf("batch status = %d, want 200 with forbidden op result; body=%s", batchRec.Code, batchRec.Body.String())
	}
	var batchResp SyncBatchResponse
	if err := json.Unmarshal(batchRec.Body.Bytes(), &batchResp); err != nil {
		t.Fatalf("decode batchResp: %v", err)
	}
	if len(batchResp.Results) != 1 || batchResp.Results[0].Status != "forbidden" || batchResp.Results[0].Code != "INSUFFICIENT_SCOPE" {
		t.Fatalf("empty-scope OAuth batch bypassed scope check: %+v", batchResp)
	}

	devReq := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/client/v1/devices", nil)
	devRec := httptest.NewRecorder()
	r.ServeHTTP(devRec, devReq)
	if devRec.Code != http.StatusForbidden {
		t.Fatalf("empty-scope OAuth GET /devices = %d, want 403", devRec.Code)
	}
}

func TestSecurityAudit_P1_5_InvalidBearerNeverFallsBackToCookieBypassingCSRF(t *testing.T) {
	ctx := context.Background()
	now := time.Now().UTC()
	adminTok := "valid-admin-cookie-secret"
	resolver := NewLocalSessionResolver(&stubSessionLookup{
		admins: map[string]*AdminSessionRecord{
			HashSessionToken(adminTok): {
				TenantID:     1,
				UserID:       10,
				IsSuperAdmin: true,
				DomainScope:  "all",
				ExpiresAt:    now.Add(time.Hour),
			},
		},
	}, nil, WithSessionClock(func() time.Time { return now }))

	svc, err := New(Options{
		PrincipalSecret: "audit-principal-secret-32-bytes-long",
		OpenAPI: &OpenAPIDeps{
			Webhooks:        &webhook.Dispatcher{},
			SessionResolver: resolver.Resolve,
		},
	})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}

	// Invalid Authorization: Bearer header + valid admin session cookie + NO CSRF token MUST return 401.
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/open/v1/webhooks", strings.NewReader(`{"url":"https://evil.test/hook","event_types":["mail.received"]}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer invalid-bearer-token")
	req.AddCookie(&http.Cookie{Name: CookieAdminSID, Value: adminTok})
	rec := httptest.NewRecorder()
	svc.Router().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("invalid Bearer + valid Cookie without CSRF = %d, want 401; body=%s", rec.Code, rec.Body.String())
	}
}

func TestSecurityAudit_P1_6_WebhooksAndSAMLMetadataRejectSelectedDomainAdmin(t *testing.T) {
	ctx := context.Background()
	svc, err := New(Options{
		PrincipalSecret: "audit-principal-secret-32-bytes-long",
		OpenAPI: &OpenAPIDeps{
			Webhooks: &webhook.Dispatcher{},
			// Non-nil *sso.Service registers the /sso/saml/metadata route; the
			// handler rejects selected-domain admins before touching SSO internals.
			SSO: &sso.Service{},
			SessionResolver: func(context.Context, *http.Request) (*principal.Principal, error) {
				return &principal.Principal{
					TenantID:         1,
					UserID:           9,
					Role:             "admin",
					AuthType:         principal.AuthTypeSession,
					DomainScope:      "selected",
					AllowedDomainIDs: []int64{10},
					Scopes:           []string{"webhooks:read", "webhooks:write", "sso:read"},
				}, nil
			},
		},
	})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}

	cases := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/open/v1/webhooks", ""},
		{http.MethodPost, "/api/open/v1/webhooks", `{"url":"https://hooks.example.test","event_types":["mail.received"]}`},
		{http.MethodPatch, "/api/open/v1/webhooks/1", `{"enabled":false}`},
		{http.MethodDelete, "/api/open/v1/webhooks/1", ""},
		{http.MethodGet, "/api/open/v1/webhooks/1/deliveries", ""},
		{http.MethodPost, "/api/open/v1/webhooks/deliveries/1/replay", ""},
		{http.MethodGet, "/api/open/v1/sso/saml/metadata?provider_id=1", ""},
	}
	for _, tc := range cases {
		req := httptest.NewRequestWithContext(ctx, tc.method, tc.path, strings.NewReader(tc.body))
		req.Header.Set("Authorization", "Bearer selected-domain-admin-session")
		if tc.body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		svc.Router().ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s for selected-domain admin = %d, want 403; body=%s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
}

func TestSecurityAudit_P1_8_P2_13_OAuthRFCComplianceAndHostSanitization(t *testing.T) {
	ctx := context.Background()
	oauthStore := newV2TestOAuthStore()
	oauthSvc, err := oauth.NewService(oauthStore, "audit-pepper",
		oauth.WithPolicy(oauth.Policy{DynamicRegistrationEnabled: false}),
	)
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	tid := int64(1)
	clientA, err := oauthSvc.RegisterInternalClient(ctx, oauth.DynamicClientRegistrationRequest{
		TenantID:                &tid,
		ClientName:              "client-a",
		GrantTypes:              []string{oauth.GrantClientCredentials},
		Scopes:                  []string{"mail:read"},
		TokenEndpointAuthMethod: oauth.TokenAuthMethodClientSecretBasic,
	})
	if err != nil {
		t.Fatalf("RegisterInternalClient A: %v", err)
	}

	svc, err := New(Options{
		PrincipalSecret: "audit-principal-secret-32-bytes-long",
		MCPServerSource: &stubMCPServerSource{recs: []plugin.PluginRecord{activeMCPServerRecord()}},
		OpenAPI:         &OpenAPIDeps{OAuth: oauthSvc},
	})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}

	// 1. POST /oauth/token sets Cache-Control: no-store, Pragma: no-cache, and returns RFC 6749 "scope" string.
	form := url.Values{
		"grant_type": {oauth.GrantClientCredentials},
		"scope":      {"mail:read"},
	}
	tokReq := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/open/v1/oauth/token", strings.NewReader(form.Encode()))
	tokReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	tokReq.SetBasicAuth(clientA.Client.ClientID, clientA.ClientSecret)
	tokRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(tokRec, tokReq)
	if tokRec.Code != http.StatusOK {
		t.Fatalf("POST /oauth/token = %d, want 200; body=%s", tokRec.Code, tokRec.Body.String())
	}
	if tokRec.Header().Get("Cache-Control") != "no-store" || tokRec.Header().Get("Pragma") != "no-cache" {
		t.Fatalf("missing RFC 6749 cache headers: Cache-Control=%q Pragma=%q", tokRec.Header().Get("Cache-Control"), tokRec.Header().Get("Pragma"))
	}
	var tokBody map[string]any
	if err := json.Unmarshal(tokRec.Body.Bytes(), &tokBody); err != nil {
		t.Fatalf("unmarshal token: %v", err)
	}
	if tokBody["scope"] != "mail:read" {
		t.Fatalf("token response scope = %v, want mail:read", tokBody["scope"])
	}
	accessTok, _ := tokBody["access_token"].(string)

	// 2. POST /oauth/token error uses RFC 6749 §5.2 {"error":..., "error_description":...} + no-store.
	badReq := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/open/v1/oauth/token", strings.NewReader("grant_type=bogus"))
	badReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	badRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest || badRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("bad grant_type = %d cc=%q body=%s", badRec.Code, badRec.Header().Get("Cache-Control"), badRec.Body.String())
	}
	var errBody map[string]any
	if err := json.Unmarshal(badRec.Body.Bytes(), &errBody); err != nil || errBody["error"] != "unsupported_grant_type" {
		t.Fatalf("expected RFC 6749 error=unsupported_grant_type, got %s", badRec.Body.String())
	}

	// 3. POST /oauth/revoke requires confidential client auth, accepts form-urlencoded, and returns 200 OK.
	unauthRevoke := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/open/v1/oauth/revoke", strings.NewReader("token="+url.QueryEscape(accessTok)))
	unauthRevoke.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	unauthRevRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(unauthRevRec, unauthRevoke)
	if unauthRevRec.Code != http.StatusBadRequest && unauthRevRec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated revoke of confidential token = %d, want 400/401; body=%s", unauthRevRec.Code, unauthRevRec.Body.String())
	}

	authRevoke := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/open/v1/oauth/revoke", strings.NewReader("token="+url.QueryEscape(accessTok)))
	authRevoke.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	authRevoke.SetBasicAuth(clientA.Client.ClientID, clientA.ClientSecret)
	authRevRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(authRevRec, authRevoke)
	if authRevRec.Code != http.StatusOK {
		t.Fatalf("authenticated form revoke = %d, want 200 OK; body=%s", authRevRec.Code, authRevRec.Body.String())
	}
	if authRevRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("revoke missing Cache-Control: no-store")
	}

	// 4. RFC 8414 metadata omits registration_endpoint when DCR is disabled.
	metaReq := httptest.NewRequestWithContext(ctx, http.MethodGet, "/.well-known/oauth-authorization-server", nil)
	metaReq.Host = "mail.example.test"
	metaRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(metaRec, metaReq)
	if metaRec.Code != http.StatusOK {
		t.Fatalf("RFC 8414 metadata = %d, want 200", metaRec.Code)
	}
	var asMeta map[string]any
	if err := json.Unmarshal(metaRec.Body.Bytes(), &asMeta); err != nil {
		t.Fatalf("decode metadata: %v", err)
	}
	if _, exists := asMeta["registration_endpoint"]; exists {
		t.Fatalf("registration_endpoint must be omitted when DCR is disabled: %+v", asMeta)
	}

	// 5. Malicious X-Forwarded-Host is sanitized in both RFC 8414 issuer and /mcp WWW-Authenticate.
	evilReq := httptest.NewRequestWithContext(ctx, http.MethodGet, "/.well-known/oauth-authorization-server", nil)
	evilReq.Host = "mail.example.test"
	evilReq.Header.Set("X-Forwarded-Host", `evil.test" foo="bar`)
	evilRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(evilRec, evilReq)
	var evilMeta map[string]any
	_ = json.Unmarshal(evilRec.Body.Bytes(), &evilMeta)
	if evilMeta["issuer"] != "http://mail.example.test" {
		t.Fatalf("malicious X-Forwarded-Host leaked into issuer: %v", evilMeta["issuer"])
	}

	mcpReq := httptest.NewRequestWithContext(ctx, http.MethodPost, "/mcp", strings.NewReader(`{}`))
	mcpReq.Host = "mail.example.test"
	mcpReq.Header.Set("X-Forwarded-Host", `evil.test",realm="x`)
	mcpRec := httptest.NewRecorder()
	svc.Router().ServeHTTP(mcpRec, mcpReq)
	if mcpRec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated /mcp = %d, want 401", mcpRec.Code)
	}
	if got := mcpRec.Header().Get("WWW-Authenticate"); got != `Bearer resource_metadata="http://mail.example.test/.well-known/oauth-protected-resource/mcp"` {
		t.Fatalf("malicious X-Forwarded-Host corrupted WWW-Authenticate: %q", got)
	}
}
