package oauth

import (
	"context"
	"errors"
	"testing"
	"time"
)

// F-abfc92870e regression: anonymous dynamic registration must not be able to
// request the client_credentials grant, which is reserved for trusted
// operator-provisioned service clients.
func TestDynamicRegistrationRejectsClientCredentials(t *testing.T) {
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	cases := []struct {
		name   string
		policy Policy
		req    DynamicClientRegistrationRequest
	}{
		{
			name:   "auto-approved dynamic client",
			policy: Policy{DynamicRegistrationEnabled: true, RequireApproval: false},
			req: DynamicClientRegistrationRequest{
				ClientName:              "anonymous",
				GrantTypes:              []string{GrantClientCredentials},
				Scopes:                  []string{"mail:read"},
				TokenEndpointAuthMethod: TokenAuthMethodClientSecretBasic,
			},
		},
		{
			name:   "approval-required dynamic client",
			policy: Policy{DynamicRegistrationEnabled: true, RequireApproval: true},
			req: DynamicClientRegistrationRequest{
				ClientName:              "anonymous pending",
				GrantTypes:              []string{GrantClientCredentials},
				Scopes:                  []string{"mail:read"},
				TokenEndpointAuthMethod: TokenAuthMethodClientSecretBasic,
			},
		},
		{
			name:   "mixed authorization_code and client_credentials",
			policy: Policy{DynamicRegistrationEnabled: true},
			req: DynamicClientRegistrationRequest{
				ClientName:              "mixed grants",
				RedirectURIs:            []string{"https://app.example.com/cb"},
				GrantTypes:              []string{GrantAuthorizationCode, GrantRefreshToken, GrantClientCredentials},
				Scopes:                  []string{"mail:read"},
				TokenEndpointAuthMethod: TokenAuthMethodClientSecretBasic,
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := newFakeStore()
			svc, err := NewService(store, "oauth-pepper", WithClock(func() time.Time { return now }), WithPolicy(tc.policy))
			if err != nil {
				t.Fatalf("NewService: %v", err)
			}
			resp, err := svc.RegisterDynamicClient(context.Background(), tc.req)
			if !errors.Is(err, ErrUnsupportedGrantType) {
				t.Fatalf("RegisterDynamicClient err = %v, want ErrUnsupportedGrantType", err)
			}
			if resp != nil {
				t.Fatalf("RegisterDynamicClient resp = %+v, want nil", resp)
			}
			if len(store.clients) != 0 {
				t.Fatalf("rejected dynamic registration persisted %d clients", len(store.clients))
			}
		})
	}

	// Metadata-document registration is also dynamic and cannot smuggle in the grant.
	store := newFakeStore()
	svc, err := NewService(store, "oauth-pepper", WithClock(func() time.Time { return now }),
		WithPolicy(Policy{DynamicRegistrationEnabled: true}))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	_, err = svc.RegisterFromMetadataDocument(context.Background(), MetadataDocumentRegistrationRequest{
		ClientMetadataURL: "https://client.example.com/oauth-meta.json",
		Document: &ClientMetadataDocument{
			ClientName:   "Metadata Client",
			RedirectURIs: []string{"https://client.example.com/cb"},
			Scopes:       []string{"mail:read"},
			GrantTypes:   []string{GrantClientCredentials},
		},
	})
	if !errors.Is(err, ErrUnsupportedGrantType) {
		t.Fatalf("metadata registration err = %v, want ErrUnsupportedGrantType", err)
	}
	if len(store.clients) != 0 {
		t.Fatalf("rejected metadata registration persisted %d clients", len(store.clients))
	}
}

// F-abfc92870e regression: dynamically registered clients may only declare
// scopes from the fixed canonical member allow-list. Wildcards, admin/operator
// scopes, and empty scope lists (which used to mean unrestricted) are rejected.
func TestDynamicRegistrationRejectsHighRiskAndWildcardScopes(t *testing.T) {
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	badScopes := []struct {
		name   string
		scopes []string
	}{
		{"wildcard all", []string{"*"}},
		{"wildcard prefix", []string{"mail:*"}},
		{"admin wildcard", []string{"admin:*"}},
		{"domains write", []string{"domains:write"}},
		{"oauth write", []string{"oauth:write"}},
		{"ops read", []string{"ops:read"}},
		{"mixed member and admin", []string{"mail:read", "domains:write"}},
		{"empty scope list", nil},
	}

	for _, tc := range badScopes {
		t.Run(tc.name, func(t *testing.T) {
			store := newFakeStore()
			svc, err := NewService(store, "oauth-pepper", WithClock(func() time.Time { return now }),
				WithPolicy(Policy{DynamicRegistrationEnabled: true}))
			if err != nil {
				t.Fatalf("NewService: %v", err)
			}
			resp, err := svc.RegisterDynamicClient(context.Background(), DynamicClientRegistrationRequest{
				ClientName:              "scope probe",
				RedirectURIs:            []string{"https://app.example.com/cb"},
				GrantTypes:              []string{GrantAuthorizationCode, GrantRefreshToken},
				Scopes:                  tc.scopes,
				TokenEndpointAuthMethod: TokenAuthMethodNone,
			})
			if !errors.Is(err, ErrInvalidScope) {
				t.Fatalf("RegisterDynamicClient err = %v, want ErrInvalidScope", err)
			}
			if resp != nil || len(store.clients) != 0 {
				t.Fatalf("rejected scope list persisted client: resp=%+v clients=%d", resp, len(store.clients))
			}
		})
	}

	// All canonical member scopes remain registrable; operator approval policy still applies.
	t.Run("canonical member scopes accepted", func(t *testing.T) {
		store := newFakeStore()
		svc, err := NewService(store, "oauth-pepper", WithClock(func() time.Time { return now }),
			WithPolicy(Policy{DynamicRegistrationEnabled: true}))
		if err != nil {
			t.Fatalf("NewService: %v", err)
		}
		reg, err := svc.RegisterDynamicClient(context.Background(), DynamicClientRegistrationRequest{
			ClientName:              "Member App",
			RedirectURIs:            []string{"https://app.example.com/cb"},
			GrantTypes:              []string{GrantAuthorizationCode, GrantRefreshToken},
			Scopes:                  SupportedMemberScopes(),
			TokenEndpointAuthMethod: TokenAuthMethodNone,
		})
		if err != nil {
			t.Fatalf("RegisterDynamicClient canonical member scopes: %v", err)
		}
		if !reg.Client.Approved {
			t.Fatal("expected auto-approved dynamic client when operator approval is disabled")
		}
		for i, got := range reg.Client.AllowedScopes {
			if want := SupportedMemberScopes()[i]; got != want {
				t.Fatalf("AllowedScopes[%d] = %q, want %q", i, got, want)
			}
		}
	})

	t.Run("operator approval still required when configured", func(t *testing.T) {
		store := newFakeStore()
		svc, err := NewService(store, "oauth-pepper", WithClock(func() time.Time { return now }),
			WithPolicy(Policy{DynamicRegistrationEnabled: true, RequireApproval: true}))
		if err != nil {
			t.Fatalf("NewService: %v", err)
		}
		reg, err := svc.RegisterDynamicClient(context.Background(), DynamicClientRegistrationRequest{
			ClientName:              "Pending App",
			RedirectURIs:            []string{"https://app.example.com/cb"},
			GrantTypes:              []string{GrantAuthorizationCode, GrantRefreshToken},
			Scopes:                  []string{"mail:read"},
			TokenEndpointAuthMethod: TokenAuthMethodNone,
		})
		if err != nil {
			t.Fatalf("RegisterDynamicClient: %v", err)
		}
		if reg.Client.Approved || reg.Client.TrustTier != TrustTierUnverified {
			t.Fatalf("expected unapproved unverified client, got approved=%v tier=%q", reg.Client.Approved, reg.Client.TrustTier)
		}
		if _, err := svc.Authorize(context.Background(), AuthorizeRequest{
			ClientID:            reg.Client.ClientID,
			TenantID:            1,
			SubType:             SubTypeMailbox,
			MailboxID:           42,
			RedirectURI:         "https://app.example.com/cb",
			Scopes:              []string{"mail:read"},
			CodeChallenge:       s256Challenge("abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"),
			CodeChallengeMethod: CodeChallengeMethodS256,
		}); !errors.Is(err, ErrClientNotApproved) {
			t.Fatalf("pending client Authorize err = %v, want ErrClientNotApproved", err)
		}
	})
}

// F-abfc92870e regression: even legacy persisted dynamic client rows (created
// before this fix, possibly with client_credentials or wildcard scopes) must not
// be able to redeem client_credentials or carry admin scopes through auth-code,
// refresh, or access-token verification.
func TestLegacyDynamicClientCannotRedeemClientCredentialsOrAdminScopes(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	const pepper = "oauth-pepper"
	store := newFakeStore()
	svc, err := NewService(store, pepper, WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	tenantID := int64(1)
	const secret = "urs_legacy_dynamic_secret"
	legacy, err := store.CreateClient(ctx, &ClientRecord{
		ClientID:          "urc_legacy_dynamic",
		ClientSecretHash:  hashValue(secret, pepper),
		TenantID:          &tenantID,
		Name:              "Legacy Dynamic Client",
		RedirectURIs:      []string{"https://app.example.com/cb"},
		GrantTypes:        []string{GrantClientCredentials, GrantAuthorizationCode, GrantRefreshToken, GrantDeviceCode},
		AllowedScopes:     []string{"*", "domains:write", "mail:read"},
		DynamicRegistered: true,
		Approved:          true,
		TrustTier:         TrustTierApproved,
		CreatedAt:         now,
	})
	if err != nil {
		t.Fatalf("CreateClient legacy: %v", err)
	}

	if _, err := svc.ClientCredentials(ctx, ClientCredentialsRequest{
		ClientID:     legacy.ClientID,
		ClientSecret: secret,
		TenantID:     tenantID,
		Scopes:       []string{"domains:write"},
	}); !errors.Is(err, ErrUnsupportedGrantType) {
		t.Fatalf("legacy dynamic ClientCredentials err = %v, want ErrUnsupportedGrantType", err)
	}
	if _, err := svc.ClientCredentials(ctx, ClientCredentialsRequest{
		ClientID:     legacy.ClientID,
		ClientSecret: secret,
	}); !errors.Is(err, ErrUnsupportedGrantType) {
		t.Fatalf("legacy dynamic default ClientCredentials err = %v, want ErrUnsupportedGrantType", err)
	}

	verifier := "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	challenge := s256Challenge(verifier)
	if _, err := svc.Authorize(ctx, AuthorizeRequest{
		ClientID:            legacy.ClientID,
		TenantID:            1,
		SubType:             SubTypeAdmin,
		UserID:              42,
		IsSuperAdmin:        true,
		DomainScope:         "all",
		AdminPermissions:    []string{"domains:write"},
		RedirectURI:         "https://app.example.com/cb",
		Scopes:              []string{"domains:write"},
		CodeChallenge:       challenge,
		CodeChallengeMethod: CodeChallengeMethodS256,
	}); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("legacy dynamic admin Authorize err = %v, want ErrInvalidScope", err)
	}
	if _, err := svc.StartDeviceAuthorization(ctx, DeviceAuthorizationRequest{
		ClientID:        legacy.ClientID,
		SubType:         SubTypeMailbox,
		Scopes:          []string{"domains:write"},
		VerificationURI: "https://mail.example.com/oauth/device",
	}); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("legacy dynamic device StartDeviceAuthorization err = %v, want ErrInvalidScope", err)
	}

	// The same legacy row can still complete a member-scope auth-code flow safely.
	authResp, err := svc.Authorize(ctx, AuthorizeRequest{
		ClientID:            legacy.ClientID,
		TenantID:            1,
		SubType:             SubTypeMailbox,
		MailboxID:           42,
		RedirectURI:         "https://app.example.com/cb",
		Scopes:              []string{"mail:read"},
		CodeChallenge:       challenge,
		CodeChallengeMethod: CodeChallengeMethodS256,
	})
	if err != nil {
		t.Fatalf("legacy dynamic member Authorize: %v", err)
	}
	pair, err := svc.ExchangeAuthorizationCode(ctx, AuthorizationCodeTokenRequest{
		ClientID:     legacy.ClientID,
		ClientSecret: secret,
		Code:         authResp.Code,
		RedirectURI:  "https://app.example.com/cb",
		CodeVerifier: verifier,
	})
	if err != nil {
		t.Fatalf("ExchangeAuthorizationCode: %v", err)
	}
	if len(pair.Scopes) != 1 || pair.Scopes[0] != "mail:read" {
		t.Fatalf("unexpected member token scopes: %v", pair.Scopes)
	}
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); err != nil {
		t.Fatalf("VerifyAccessToken member token: %v", err)
	}
	refreshed, err := svc.RefreshToken(ctx, RefreshTokenRequest{
		ClientID:     legacy.ClientID,
		ClientSecret: secret,
		RefreshToken: pair.RefreshToken,
	})
	if err != nil {
		t.Fatalf("RefreshToken member token: %v", err)
	}
	if len(refreshed.Scopes) != 1 || refreshed.Scopes[0] != "mail:read" {
		t.Fatalf("unexpected refreshed member scopes: %v", refreshed.Scopes)
	}

	// Tokens already minted with admin scopes for a dynamic client must fail verification/refresh.
	adminPair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:    legacy.ClientID,
		TenantID:    1,
		SubType:     SubTypeAdmin,
		Scopes:      []string{"domains:write"},
		FamilyID:    "legacy-admin-family",
		WithRefresh: true,
	})
	if err != nil {
		t.Fatalf("issueTokenPair legacy admin: %v", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, adminPair.AccessToken); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("legacy dynamic admin VerifyAccessToken err = %v, want ErrInvalidScope", err)
	}
	if _, err := svc.RefreshToken(ctx, RefreshTokenRequest{
		ClientID:     legacy.ClientID,
		ClientSecret: secret,
		RefreshToken: adminPair.RefreshToken,
	}); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("legacy dynamic admin RefreshToken err = %v, want ErrInvalidScope", err)
	}
}

// Legitimate operator-provisioned service clients keep working with
// client_credentials, but requests can never widen beyond their registered
// allowed scope list (and an empty allow-list grants only plugin:host).
func TestTrustedInternalServiceClientCredentialsStayWithinAllowedScopes(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	store := newFakeStore()
	svc, err := NewService(store, "oauth-pepper", WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	tenantID := int64(9)
	reg, err := svc.RegisterInternalClient(ctx, DynamicClientRegistrationRequest{
		TenantID:                &tenantID,
		ClientName:              "plugin:trusted",
		GrantTypes:              []string{GrantClientCredentials},
		Scopes:                  []string{"contacts:read", "domains:read", "plugin:host"},
		TokenEndpointAuthMethod: TokenAuthMethodClientSecretBasic,
	})
	if err != nil {
		t.Fatalf("RegisterInternalClient: %v", err)
	}
	if reg.Client.DynamicRegistered || !reg.Client.Approved || reg.Client.TrustTier != TrustTierApproved {
		t.Fatalf("unexpected internal client metadata: %+v", reg.Client)
	}

	pair, err := svc.ClientCredentials(ctx, ClientCredentialsRequest{
		ClientID:     reg.Client.ClientID,
		ClientSecret: reg.ClientSecret,
		Scopes:       []string{"contacts:read"},
	})
	if err != nil {
		t.Fatalf("trusted service client ClientCredentials: %v", err)
	}
	if pair.TenantID != tenantID || len(pair.Scopes) != 1 || pair.Scopes[0] != "contacts:read" {
		t.Fatalf("unexpected trusted token pair: %+v", pair)
	}
	allPair, err := svc.ClientCredentials(ctx, ClientCredentialsRequest{
		ClientID:     reg.Client.ClientID,
		ClientSecret: reg.ClientSecret,
	})
	if err != nil {
		t.Fatalf("trusted service client default ClientCredentials: %v", err)
	}
	if len(allPair.Scopes) != 3 {
		t.Fatalf("expected all three registered scopes, got %v", allPair.Scopes)
	}
	for _, bad := range [][]string{{"contacts:write"}, {"domains:write"}, {"*"}} {
		if _, err := svc.ClientCredentials(ctx, ClientCredentialsRequest{
			ClientID:     reg.Client.ClientID,
			ClientSecret: reg.ClientSecret,
			Scopes:       bad,
		}); !errors.Is(err, ErrInvalidScope) {
			t.Fatalf("ClientCredentials(%v) err = %v, want ErrInvalidScope", bad, err)
		}
	}

	// Explicitly pre-registered admin service scope remains available to an internal client.
	adminReg, err := svc.RegisterInternalClient(ctx, DynamicClientRegistrationRequest{
		ClientName:              "admin-cli",
		GrantTypes:              []string{GrantClientCredentials},
		Scopes:                  []string{"domains:read"},
		TokenEndpointAuthMethod: TokenAuthMethodClientSecretBasic,
	})
	if err != nil {
		t.Fatalf("RegisterInternalClient admin: %v", err)
	}
	adminPair, err := svc.ClientCredentials(ctx, ClientCredentialsRequest{
		ClientID:     adminReg.Client.ClientID,
		ClientSecret: adminReg.ClientSecret,
	})
	if err != nil {
		t.Fatalf("trusted admin service client ClientCredentials: %v", err)
	}
	if len(adminPair.Scopes) != 1 || adminPair.Scopes[0] != "domains:read" {
		t.Fatalf("unexpected trusted admin scopes: %v", adminPair.Scopes)
	}

	// A client registered without any allowed scopes falls back to plugin:host
	// and cannot pick arbitrary scopes at token time.
	emptyReg, err := svc.RegisterInternalClient(ctx, DynamicClientRegistrationRequest{
		ClientName:              "plugin:empty-scopes",
		GrantTypes:              []string{GrantClientCredentials},
		TokenEndpointAuthMethod: TokenAuthMethodClientSecretBasic,
	})
	if err != nil {
		t.Fatalf("RegisterInternalClient empty scopes: %v", err)
	}
	emptyPair, err := svc.ClientCredentials(ctx, ClientCredentialsRequest{
		ClientID:     emptyReg.Client.ClientID,
		ClientSecret: emptyReg.ClientSecret,
	})
	if err != nil {
		t.Fatalf("empty-scope internal client default ClientCredentials: %v", err)
	}
	if len(emptyPair.Scopes) != 1 || emptyPair.Scopes[0] != "plugin:host" {
		t.Fatalf("unexpected empty-scope default scopes: %v", emptyPair.Scopes)
	}
	for _, bad := range [][]string{{"*"}, {"domains:write"}, {"plugin:host", "mail:read"}} {
		if _, err := svc.ClientCredentials(ctx, ClientCredentialsRequest{
			ClientID:     emptyReg.Client.ClientID,
			ClientSecret: emptyReg.ClientSecret,
			Scopes:       bad,
		}); !errors.Is(err, ErrInvalidScope) {
			t.Fatalf("empty-scope ClientCredentials(%v) err = %v, want ErrInvalidScope", bad, err)
		}
	}
}
