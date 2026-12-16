package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
)

// F-abfc92870e regression at the public Open API boundary: anonymous
// /api/open/v1/oauth/register requests cannot obtain client_credentials or
// wildcard/admin scopes, while an operator-provisioned internal service client
// can still redeem client_credentials at /api/open/v1/oauth/token.
func TestOpenAPIOAuthAnonymousDynamicRegistrationCannotEscalate(t *testing.T) {
	ctx := context.Background()
	store := newV2TestOAuthStore()
	oauthSvc, err := oauth.NewService(store, "gateway-oauth-pepper",
		oauth.WithPolicy(oauth.Policy{DynamicRegistrationEnabled: true}),
	)
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	svc, err := New(Options{
		PrincipalSecret: "gateway-oauth-test-principal-secret-32bytes",
		OpenAPI:         &OpenAPIDeps{OAuth: oauthSvc},
	})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}

	post := func(path string, body any) *httptest.ResponseRecorder {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request: %v", err)
		}
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		svc.Router().ServeHTTP(rec, req)
		return rec
	}

	// Anonymous dynamic registration asking for client_credentials must fail.
	ccRec := post("/api/open/v1/oauth/register", map[string]any{
		"client_name":                "anonymous-service",
		"grant_types":                []string{oauth.GrantClientCredentials},
		"scopes":                     []string{"mail:read"},
		"token_endpoint_auth_method": oauth.TokenAuthMethodClientSecretBasic,
	})
	if ccRec.Code == http.StatusCreated {
		t.Fatalf("anonymous client_credentials registration unexpectedly succeeded: %d %s", ccRec.Code, ccRec.Body.String())
	}
	if strings.Contains(ccRec.Body.String(), "urs_") {
		t.Fatalf("rejected registration leaked a client secret: %s", ccRec.Body.String())
	}

	// Anonymous dynamic registration asking for wildcard or admin scopes must fail.
	for _, scopes := range [][]string{{"*"}, {"domains:write"}, {"mail:read", "oauth:write"}} {
		rec := post("/api/open/v1/oauth/register", map[string]any{
			"client_name":                "anonymous-high-scope",
			"redirect_uris":              []string{"https://app.example.com/cb"},
			"grant_types":                []string{oauth.GrantAuthorizationCode, oauth.GrantRefreshToken},
			"scopes":                     scopes,
			"token_endpoint_auth_method": oauth.TokenAuthMethodNone,
		})
		if rec.Code == http.StatusCreated {
			t.Fatalf("anonymous scopes %v unexpectedly registered: %d %s", scopes, rec.Code, rec.Body.String())
		}
	}

	// Safe member-scope dynamic registration remains available.
	goodRec := post("/api/open/v1/oauth/register", map[string]any{
		"client_name":                "member-app",
		"redirect_uris":              []string{"https://app.example.com/cb"},
		"grant_types":                []string{oauth.GrantAuthorizationCode, oauth.GrantRefreshToken},
		"scopes":                     []string{"mail:read"},
		"token_endpoint_auth_method": oauth.TokenAuthMethodNone,
	})
	if goodRec.Code != http.StatusCreated {
		t.Fatalf("safe dynamic registration failed: %d %s", goodRec.Code, goodRec.Body.String())
	}

	// Trusted pre-registered service clients still redeem client_credentials.
	tenantID := int64(1)
	internalReg, err := oauthSvc.RegisterInternalClient(ctx, oauth.DynamicClientRegistrationRequest{
		TenantID:                &tenantID,
		ClientName:              "plugin:trusted",
		GrantTypes:              []string{oauth.GrantClientCredentials},
		Scopes:                  []string{"contacts:read"},
		TokenEndpointAuthMethod: oauth.TokenAuthMethodClientSecretBasic,
	})
	if err != nil {
		t.Fatalf("RegisterInternalClient: %v", err)
	}
	tokRec := post("/api/open/v1/oauth/token", map[string]any{
		"grant_type":    oauth.GrantClientCredentials,
		"client_id":     internalReg.Client.ClientID,
		"client_secret": internalReg.ClientSecret,
		"scope":         "contacts:read",
	})
	if tokRec.Code != http.StatusOK {
		t.Fatalf("trusted service client token request failed: %d %s", tokRec.Code, tokRec.Body.String())
	}
	var pair oauth.TokenPair
	if err := json.Unmarshal(tokRec.Body.Bytes(), &pair); err != nil {
		t.Fatalf("decode token pair: %v", err)
	}
	if pair.AccessToken == "" || pair.TenantID != tenantID || len(pair.Scopes) != 1 || pair.Scopes[0] != "contacts:read" {
		t.Fatalf("unexpected trusted service token pair: %+v", pair)
	}
}
