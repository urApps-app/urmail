package gateway

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
)

type dualCookieOAuthStore struct {
	*v2TestOAuthStore
	authCodes map[string]*oauth.AuthCodeRecord
}

func newDualCookieOAuthStore() *dualCookieOAuthStore {
	return &dualCookieOAuthStore{
		v2TestOAuthStore: newV2TestOAuthStore(),
		authCodes:        make(map[string]*oauth.AuthCodeRecord),
	}
}

func (s *dualCookieOAuthStore) CreateAuthCode(_ context.Context, rec *oauth.AuthCodeRecord) error {
	cp := *rec
	s.authCodes[rec.CodeHash] = &cp
	return nil
}

func (s *dualCookieOAuthStore) ConsumeAuthCode(_ context.Context, codeHash string, now time.Time) (*oauth.AuthCodeRecord, error) {
	rec, ok := s.authCodes[codeHash]
	if !ok || rec.ConsumedAt != nil || now.After(rec.ExpiresAt) {
		return nil, oauth.ErrInvalidGrant
	}
	rec.ConsumedAt = &now
	cp := *rec
	return &cp, nil
}

func TestOAuthAuthorizeDualCookieAdminAndMailbox(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	adminToken := "dual-cookie-admin-token"
	mailToken := "dual-cookie-mail-token"

	lookup := &stubSessionLookup{
		admins: map[string]*AdminSessionRecord{
			HashSessionToken(adminToken): {
				TenantID:         1,
				UserID:           10,
				AccountProfileID: 9001, // Even with AccountProfileID set on admin, admin-only MUST 403!
				IsSuperAdmin:     true,
				DomainScope:      "all",
				ExpiresAt:        now.Add(time.Hour),
			},
		},
		mailboxes: map[string]*MailboxSessionRecord{
			HashSessionToken(mailToken): {
				TenantID:         1,
				MailboxID:        42,
				Address:          "alice@example.com",
				AccountProfileID: 3003,
				ExpiresAt:        now.Add(time.Hour),
			},
		},
	}
	localResolver := NewLocalSessionResolver(lookup, nil, WithSessionClock(func() time.Time { return now }))

	oauthStore := newDualCookieOAuthStore()
	oauthSvc, err := oauth.NewService(oauthStore, "test-pepper")
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	if _, err := oauthSvc.EnsureOfficialPublicClient(context.Background()); err != nil {
		t.Fatalf("EnsureOfficialPublicClient: %v", err)
	}

	svc, err := New(Options{
		PrincipalSecret: "test-principal-secret-32-bytes-ok",
		OpenAPI: &OpenAPIDeps{
			OAuth:                  oauthSvc,
			SessionResolver:        localResolver.Resolve,
			MailboxSessionResolver: localResolver.ResolveMailboxCookie,
		},
	})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}

	verifier := "dual-cookie-pkce-verifier-0123456789abcdefghijklmnopqrstuvwxyz"
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	const csrfTok = "dual-cookie-csrf-token"
	attachCSRF := func(req *http.Request) {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Forwarded-Proto", "https")
		req.Header.Set("X-CSRF-Token", csrfTok)
		req.AddCookie(&http.Cookie{Name: "urmail_csrf", Value: csrfTok})
	}

	t.Run("both admin and mailbox cookies succeed with explicit subject_type=mailbox", func(t *testing.T) {
		payload := map[string]any{
			"client_id":             oauth.OfficialPublicClientID,
			"subject_type":          "mailbox",
			"redirect_uri":          "http://127.0.0.1:53121/callback",
			"scopes":                []string{"mail:read", "mail:write", "workspace:read", "offline_access"},
			"code_challenge":        challenge,
			"code_challenge_method": "S256",
		}
		raw, _ := json.Marshal(payload)
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/open/v1/oauth/authorize", bytes.NewReader(raw))
		attachCSRF(req)
		req.AddCookie(&http.Cookie{Name: CookieAdminSIDHost, Value: adminToken})
		req.AddCookie(&http.Cookie{Name: CookieMailSIDHost, Value: mailToken})

		rec := httptest.NewRecorder()
		svc.Router().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("authorize status = %d, want 200; body = %s", rec.Code, rec.Body.String())
		}
		var resp oauth.AuthorizeResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode authorize response: %v", err)
		}
		if resp.Code == "" {
			t.Fatalf("expected non-empty authorization code")
		}

		pair, err := oauthSvc.ExchangeAuthorizationCode(context.Background(), oauth.AuthorizationCodeTokenRequest{
			ClientID:     oauth.OfficialPublicClientID,
			Code:         resp.Code,
			RedirectURI:  "http://127.0.0.1:53121/callback",
			CodeVerifier: verifier,
		})
		if err != nil {
			t.Fatalf("ExchangeAuthorizationCode: %v", err)
		}
		if pair.SubType != oauth.SubTypeMailbox || pair.MailboxID != 42 || pair.AccountProfileID != 3003 || pair.UserID != 0 {
			t.Fatalf("unexpected token pair subject: %+v", pair)
		}
	})

	t.Run("both admin and mailbox cookies succeed when subject_type is omitted for official client", func(t *testing.T) {
		payload := map[string]any{
			"client_id":             oauth.OfficialPublicClientID,
			"redirect_uri":          "http://127.0.0.1:53121/callback",
			"scopes":                []string{"mail:read", "mail:write", "workspace:read", "offline_access"},
			"code_challenge":        challenge,
			"code_challenge_method": "S256",
		}
		raw, _ := json.Marshal(payload)
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/open/v1/oauth/authorize", bytes.NewReader(raw))
		attachCSRF(req)
		req.AddCookie(&http.Cookie{Name: CookieAdminSIDHost, Value: adminToken})
		req.AddCookie(&http.Cookie{Name: CookieMailSIDHost, Value: mailToken})

		rec := httptest.NewRecorder()
		svc.Router().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("authorize status = %d, want 200; body = %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("admin cookie without mailbox cookie returns 403", func(t *testing.T) {
		payload := map[string]any{
			"client_id":             oauth.OfficialPublicClientID,
			"subject_type":          "mailbox",
			"redirect_uri":          "http://127.0.0.1:53121/callback",
			"scopes":                []string{"mail:read", "mail:write", "workspace:read", "offline_access"},
			"code_challenge":        challenge,
			"code_challenge_method": "S256",
		}
		raw, _ := json.Marshal(payload)
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/open/v1/oauth/authorize", bytes.NewReader(raw))
		attachCSRF(req)
		req.AddCookie(&http.Cookie{Name: CookieAdminSIDHost, Value: adminToken})

		rec := httptest.NewRecorder()
		svc.Router().ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("admin-only authorize status = %d, want 403; body = %s", rec.Code, rec.Body.String())
		}
		if !bytes.Contains(rec.Body.Bytes(), []byte(`"FORBIDDEN"`)) {
			t.Fatalf("admin-only authorize expected FORBIDDEN (not CSRF), got %s", rec.Body.String())
		}
	})

	t.Run("device approve with both cookies succeeds for official client and 403s without mailbox cookie", func(t *testing.T) {
		devResp, err := oauthSvc.StartDeviceAuthorization(context.Background(), oauth.DeviceAuthorizationRequest{
			ClientID:        oauth.OfficialPublicClientID,
			Scopes:          []string{"mail:read", "workspace:read", "offline_access"},
			VerificationURI: "https://mail.example.com/oauth/device",
		})
		if err != nil {
			t.Fatalf("StartDeviceAuthorization: %v", err)
		}

		// Admin-only cookie MUST be rejected with 403.
		body := []byte(`{"user_code":"` + devResp.UserCode + `","approved":true}`)
		reqAdminOnly := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/open/v1/oauth/device/approve", bytes.NewReader(body))
		attachCSRF(reqAdminOnly)
		reqAdminOnly.AddCookie(&http.Cookie{Name: CookieAdminSIDHost, Value: adminToken})
		recAdminOnly := httptest.NewRecorder()
		svc.Router().ServeHTTP(recAdminOnly, reqAdminOnly)
		if recAdminOnly.Code != http.StatusForbidden {
			t.Fatalf("admin-only device/approve status = %d, want 403; body = %s", recAdminOnly.Code, recAdminOnly.Body.String())
		}
		if !bytes.Contains(recAdminOnly.Body.Bytes(), []byte(`"FORBIDDEN"`)) {
			t.Fatalf("admin-only device/approve expected FORBIDDEN (not CSRF), got %s", recAdminOnly.Body.String())
		}

		// Both admin + mailbox cookies MUST succeed and bind to mailbox 42.
		reqBoth := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/open/v1/oauth/device/approve", bytes.NewReader(body))
		attachCSRF(reqBoth)
		reqBoth.AddCookie(&http.Cookie{Name: CookieAdminSIDHost, Value: adminToken})
		reqBoth.AddCookie(&http.Cookie{Name: CookieMailSIDHost, Value: mailToken})
		recBoth := httptest.NewRecorder()
		svc.Router().ServeHTTP(recBoth, reqBoth)
		if recBoth.Code != http.StatusOK {
			t.Fatalf("dual-cookie device/approve status = %d, want 200; body = %s", recBoth.Code, recBoth.Body.String())
		}

		pair, err := oauthSvc.PollDeviceToken(context.Background(), oauth.DeviceTokenRequest{
			ClientID:   oauth.OfficialPublicClientID,
			DeviceCode: devResp.DeviceCode,
		})
		if err != nil {
			t.Fatalf("PollDeviceToken: %v", err)
		}
		if pair.SubType != oauth.SubTypeMailbox || pair.MailboxID != 42 || pair.AccountProfileID != 3003 || pair.UserID != 0 {
			t.Fatalf("unexpected device token pair subject: %+v", pair)
		}
	})
}
