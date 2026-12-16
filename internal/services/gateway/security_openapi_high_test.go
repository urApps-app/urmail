package gateway

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/services/identity/apikey"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
	"github.com/bushixiucai/urmail/internal/services/identity/pat"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/services/mailbox/openmail"
	"github.com/bushixiucai/urmail/internal/services/provisioning/admin"
)

// fakeOAuthAdminStore is an in-memory oauth.Store that also implements the
// settings/client-admin interfaces used by the Open API OAuth management
// endpoints. It mirrors the PostgreSQL ListClients tenant filter (own tenant +
// tenant-less clients).
type fakeOAuthAdminStore struct {
	noopOAuthStore
	mu       sync.Mutex
	clients  map[string]*oauth.ClientRecord
	settings oauth.OAuthSettings
	// lastSubjectRevoke records the subject columns passed to the
	// subject-aware authorization revoke path.
	lastSubjectRevoke *subjectRevocationCall
}

type subjectRevocationCall struct {
	tenantID         int64
	subType          string
	userID           int64
	mailboxID        int64
	accountProfileID int64
	clientID         string
}

func (s *fakeOAuthAdminStore) ListClients(_ context.Context, tenantID *int64) ([]*oauth.ClientRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*oauth.ClientRecord, 0, len(s.clients))
	for _, c := range s.clients {
		if tenantID != nil && *tenantID > 0 && c.TenantID != nil && *c.TenantID != *tenantID {
			continue
		}
		cp := *c
		out = append(out, &cp)
	}
	return out, nil
}

func (s *fakeOAuthAdminStore) SetClientApproved(_ context.Context, clientID string, approved bool) (*oauth.ClientRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.clients[clientID]
	if !ok {
		return nil, oauth.ErrNotFound
	}
	c.Approved = approved
	cp := *c
	return &cp, nil
}

func (s *fakeOAuthAdminStore) RevokeClient(_ context.Context, clientID string, revokedAt time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.clients[clientID]
	if !ok {
		return oauth.ErrNotFound
	}
	c.RevokedAt = &revokedAt
	return nil
}

func (s *fakeOAuthAdminStore) RevokeUserAuthorizationForSubject(_ context.Context, tenantID int64, subType string, userID, mailboxID, accountProfileID int64, clientID string, _ time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lastSubjectRevoke = &subjectRevocationCall{
		tenantID: tenantID, subType: subType, userID: userID,
		mailboxID: mailboxID, accountProfileID: accountProfileID, clientID: clientID,
	}
	return nil
}

func (s *fakeOAuthAdminStore) GetSettings(_ context.Context) (oauth.OAuthSettings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.settings, nil
}

func (s *fakeOAuthAdminStore) UpdateSettings(_ context.Context, dynamicRegEnabled, requireApproval bool) (oauth.OAuthSettings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.settings.DynamicRegistrationEnabled = dynamicRegEnabled
	s.settings.RequireOperatorApproval = requireApproval
	s.settings.UpdatedAt = time.Now().UTC()
	return s.settings, nil
}

func securityOpenAPIDo(router http.Handler, method, path, token, body string) *httptest.ResponseRecorder {
	var reader *bytes.Reader
	if body != "" {
		reader = bytes.NewReader([]byte(body))
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequestWithContext(context.Background(), method, path, reader)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	return w
}

func TestOpenAPIOAuthSettingsRequirePlatformAdmin(t *testing.T) {
	store := &fakeOAuthAdminStore{
		clients: map[string]*oauth.ClientRecord{},
		settings: oauth.OAuthSettings{
			DynamicRegistrationEnabled: false,
			RequireOperatorApproval:    true,
		},
	}
	oauthSvc, err := oauth.NewService(store, "test-pepper")
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	var active principal.Principal
	svc, err := New(Options{OpenAPI: &OpenAPIDeps{
		OAuth: oauthSvc,
		SessionResolver: func(context.Context, *http.Request) (*principal.Principal, error) {
			p := active
			return &p, nil
		},
	}})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}
	router := svc.Router()

	// A tenant-scoped admin holding oauth:write cannot read or change the
	// single platform OAuthSettings row.
	active = principal.Principal{UserID: 2, TenantID: 10, Role: "admin", IsSuperAdmin: false, Scopes: []string{"oauth:read", "oauth:write"}}
	if w := securityOpenAPIDo(router, http.MethodGet, "/api/open/v1/oauth/settings", "tenant-session", ""); w.Code != http.StatusForbidden {
		t.Fatalf("tenant admin GET /oauth/settings = %d, want 403: %s", w.Code, w.Body.String())
	}
	w := securityOpenAPIDo(router, http.MethodPatch, "/api/open/v1/oauth/settings", "tenant-session", `{"dynamic_registration_enabled":true,"require_operator_approval":false}`)
	if w.Code != http.StatusForbidden {
		t.Fatalf("tenant admin PATCH /oauth/settings = %d, want 403: %s", w.Code, w.Body.String())
	}
	if cfg, _ := store.GetSettings(context.Background()); cfg.DynamicRegistrationEnabled || !cfg.RequireOperatorApproval {
		t.Fatalf("tenant admin mutated platform OAuth settings: %+v", cfg)
	}

	// A platform super admin may read and update the policy.
	active = principal.Principal{UserID: 1, TenantID: 1, Role: "platform_admin", IsSuperAdmin: true, Scopes: []string{"oauth:read", "oauth:write"}}
	if w := securityOpenAPIDo(router, http.MethodGet, "/api/open/v1/oauth/settings", "super-session", ""); w.Code != http.StatusOK {
		t.Fatalf("super admin GET /oauth/settings = %d, want 200: %s", w.Code, w.Body.String())
	}
	w = securityOpenAPIDo(router, http.MethodPatch, "/api/open/v1/oauth/settings", "super-session", `{"dynamic_registration_enabled":true,"require_operator_approval":false}`)
	if w.Code != http.StatusOK {
		t.Fatalf("super admin PATCH /oauth/settings = %d, want 200: %s", w.Code, w.Body.String())
	}
	if cfg, _ := store.GetSettings(context.Background()); !cfg.DynamicRegistrationEnabled || cfg.RequireOperatorApproval {
		t.Fatalf("super admin PATCH did not persist settings: %+v", cfg)
	}
}

func TestOpenAPIOAuthClientApprovalAndRevocationTenantScoped(t *testing.T) {
	tenantA := int64(10)
	tenantB := int64(20)
	store := &fakeOAuthAdminStore{
		clients: map[string]*oauth.ClientRecord{
			"tenant-a-client": {ClientID: "tenant-a-client", TenantID: &tenantA, Name: "A", Approved: false},
			"tenant-b-client": {ClientID: "tenant-b-client", TenantID: &tenantB, Name: "B", Approved: false},
			"platform-client": {ClientID: "platform-client", Name: "Platform", Approved: false},
		},
		settings: oauth.OAuthSettings{RequireOperatorApproval: true},
	}
	oauthSvc, err := oauth.NewService(store, "test-pepper")
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	var active principal.Principal
	svc, err := New(Options{OpenAPI: &OpenAPIDeps{
		OAuth: oauthSvc,
		SessionResolver: func(context.Context, *http.Request) (*principal.Principal, error) {
			p := active
			return &p, nil
		},
	}})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}
	router := svc.Router()

	active = principal.Principal{UserID: 2, TenantID: tenantA, Role: "admin", IsSuperAdmin: false, Scopes: []string{"oauth:read", "oauth:write"}}

	// Tenant admin cannot approve/unapprove any client (operator approval gate),
	// including its own tenant's pending dynamic client.
	if w := securityOpenAPIDo(router, http.MethodPatch, "/api/open/v1/oauth/clients/tenant-a-client", "tenant-session", `{"approved":true}`); w.Code != http.StatusForbidden {
		t.Fatalf("tenant admin approve own client = %d, want 403: %s", w.Code, w.Body.String())
	}
	if store.clients["tenant-a-client"].Approved {
		t.Fatal("tenant admin approved its own OAuth client")
	}

	// Tenant admin cannot revoke another tenant's client (its tenant-filtered
	// lookup hides it, matching the gateway's cross-tenant 404 convention) or a
	// tenant-less platform client.
	if w := securityOpenAPIDo(router, http.MethodDelete, "/api/open/v1/oauth/clients/tenant-b-client", "tenant-session", ""); w.Code != http.StatusNotFound {
		t.Fatalf("tenant admin revoke other-tenant client = %d, want 404: %s", w.Code, w.Body.String())
	}
	if store.clients["tenant-b-client"].RevokedAt != nil {
		t.Fatal("tenant admin revoked another tenant's OAuth client")
	}
	if w := securityOpenAPIDo(router, http.MethodDelete, "/api/open/v1/oauth/clients/platform-client", "tenant-session", ""); w.Code != http.StatusForbidden {
		t.Fatalf("tenant admin revoke platform client = %d, want 403: %s", w.Code, w.Body.String())
	}
	if store.clients["platform-client"].RevokedAt != nil {
		t.Fatal("tenant admin revoked the platform OAuth client")
	}

	// A tenant admin may still revoke its own tenant's client.
	if w := securityOpenAPIDo(router, http.MethodDelete, "/api/open/v1/oauth/clients/tenant-a-client", "tenant-session", ""); w.Code != http.StatusNoContent {
		t.Fatalf("tenant admin revoke own client = %d, want 204: %s", w.Code, w.Body.String())
	}
	if store.clients["tenant-a-client"].RevokedAt == nil {
		t.Fatal("tenant admin could not revoke its own OAuth client")
	}

	// The platform super admin can approve another tenant's client and revoke a
	// tenant-less platform client.
	active = principal.Principal{UserID: 1, TenantID: 1, Role: "platform_admin", IsSuperAdmin: true, Scopes: []string{"oauth:read", "oauth:write"}}
	if w := securityOpenAPIDo(router, http.MethodPatch, "/api/open/v1/oauth/clients/tenant-b-client", "super-session", `{"approved":true}`); w.Code != http.StatusOK {
		t.Fatalf("super admin approve tenant-b client = %d, want 200: %s", w.Code, w.Body.String())
	}
	if !store.clients["tenant-b-client"].Approved {
		t.Fatal("super admin approval was not persisted")
	}
	if w := securityOpenAPIDo(router, http.MethodDelete, "/api/open/v1/oauth/clients/platform-client", "super-session", ""); w.Code != http.StatusNoContent {
		t.Fatalf("super admin revoke platform client = %d, want 204: %s", w.Code, w.Body.String())
	}
	if store.clients["platform-client"].RevokedAt == nil {
		t.Fatal("super admin could not revoke platform client")
	}
}

func TestOpenAPIPluginRestoreRequiresStepUpForExpansion(t *testing.T) {
	compat := &plugin.CompatibilityManifest{CoreSDK: "^2.0.0", HostABI: "^2.0.0", HostAPI: "^1.0.0", UrmailVersion: "^1.0.0"}
	makeManifest := func(id string, scopes []string) plugin.Manifest {
		return plugin.Manifest{SchemaVersion: 4, ID: id, Version: "1.0.0", Scopes: scopes, Compatibility: compat}
	}
	store := &compatMemPluginStore{
		memPluginStore: &memPluginStore{
			tenants: make(map[string]plugin.TenantPluginRecord),
			plugins: map[string]plugin.PluginRecord{
				"running-expand": {
					ID: "running-expand", Version: "1.0.0", ActiveVersion: "1.0.0",
					Status: plugin.StatusRunning, Enabled: true, ApprovedByOperator: true,
					ApprovedScopes: []string{"ops:read"},
					Manifest:       makeManifest("running-expand", []string{"ops:read", "mail:send"}),
				},
				"stopped-headless": {
					ID: "stopped-headless", Version: "1.0.0", ActiveVersion: "1.0.0",
					Status: plugin.StatusStopped, Enabled: false, ApprovedByOperator: true,
					ApprovedScopes: []string{"ops:read"},
					Manifest:       makeManifest("stopped-headless", []string{"ops:read"}),
				},
				"stopped-expand": {
					ID: "stopped-expand", Version: "1.0.0", ActiveVersion: "1.0.0",
					Status: plugin.StatusStopped, Enabled: false, ApprovedByOperator: true,
					ApprovedScopes: []string{"ops:read"},
					Manifest:       makeManifest("stopped-expand", []string{"ops:read", "mail:send"}),
				},
				"plain-restore": {
					ID: "plain-restore", Version: "1.0.0", ActiveVersion: "1.0.0",
					Status: plugin.StatusReadyToRestore, Enabled: false, ApprovedByOperator: true,
					ApprovedScopes: []string{"ops:read"},
					Manifest:       makeManifest("plain-restore", []string{"ops:read"}),
				},
			},
		},
		packages:       make(map[string][]plugin.PackageRecord),
		publishers:     make(map[string]plugin.TrustedPublisherRecord),
		safeModeStages: make(map[string]plugin.HookStageSafeModeRecord),
	}
	pluginSvc, err := plugin.NewService(store, memPluginBinder{})
	if err != nil {
		t.Fatalf("plugin.NewService: %v", err)
	}
	svc, err := New(Options{
		CoreVersion: "1.0.0",
		OpenAPI: &OpenAPIDeps{
			Plugins: pluginSvc,
			SessionResolver: func(context.Context, *http.Request) (*principal.Principal, error) {
				return &principal.Principal{
					UserID: 1, TenantID: 1, Role: "platform_admin", IsSuperAdmin: true,
					AuthType: principal.AuthTypeSession, Scopes: []string{"plugins:read", "plugins:write"},
				}, nil
			},
			StepUpVerifier: func(_ context.Context, _ *http.Request, tok string) (string, error) {
				if tok == "valid-step-up" {
					return "totp", nil
				}
				return "", errors.New("invalid step-up")
			},
		},
	})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}
	call := func(id, body string, stepUp bool) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/open/v1/plugins/"+id+"/restore", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer session-tok")
		req.Header.Set("Content-Type", "application/json")
		if stepUp {
			req.Header.Set("X-UrMail-Step-Up", "valid-step-up")
		}
		w := httptest.NewRecorder()
		svc.Router().ServeHTTP(w, req)
		return w
	}

	// approve_expanded=true on a headless non-pending plugin must require Step-Up.
	if w := call("stopped-headless", `{"approve_expanded":true}`, false); w.Code != http.StatusUnauthorized {
		t.Fatalf("approve_expanded without step-up = %d, want 401: %s", w.Code, w.Body.String())
	}
	if w := call("stopped-headless", `{"approve_expanded":true}`, true); w.Code != http.StatusOK {
		t.Fatalf("approve_expanded with step-up = %d, want 200: %s", w.Code, w.Body.String())
	}

	// A headless non-pending plugin whose manifest expands permissions also needs
	// Step-Up even when the request does not set approve_expanded.
	if w := call("stopped-expand", `{}`, false); w.Code != http.StatusUnauthorized {
		t.Fatalf("expanded manifest without step-up = %d, want 401: %s", w.Code, w.Body.String())
	}
	if w := call("running-expand", `{"approve_expanded":true}`, false); w.Code != http.StatusUnauthorized {
		t.Fatalf("running expand without step-up = %d, want 401: %s", w.Code, w.Body.String())
	}
	if w := call("running-expand", `{"approve_expanded":true}`, true); w.Code != http.StatusOK {
		t.Fatalf("running expand with step-up = %d, want 200: %s", w.Code, w.Body.String())
	}

	// Plain restore of an already-approved headless plugin without expansion
	// still needs no Step-Up.
	if w := call("plain-restore", `{}`, false); w.Code != http.StatusOK {
		t.Fatalf("plain restore without step-up = %d, want 200: %s", w.Code, w.Body.String())
	}
}

func TestOpenAPIAPIKeyLiveAdminScopesAndRole(t *testing.T) {
	ctx := context.Background()
	apiKeys, err := apikey.NewService(newMemAPIKeyStore(), "test-pepper")
	if err != nil {
		t.Fatalf("apikey.NewService: %v", err)
	}
	tenantID := int64(1)
	createdBy := int64(77)
	tenantKey, err := apiKeys.Create(ctx, apikey.CreateParams{
		TenantID:        &tenantID,
		CreatedByUserID: createdBy,
		Name:            "live-tenant",
		ScopeLevel:      apikey.ScopeLevelTenant,
		Scopes:          []string{"domains:read", "domains:write", "mailboxes:write", "oauth:write", "ops:write"},
	})
	if err != nil {
		t.Fatalf("create tenant key: %v", err)
	}
	platformKey, err := apiKeys.Create(ctx, apikey.CreateParams{
		CreatedByUserID: createdBy,
		Name:            "live-platform",
		ScopeLevel:      apikey.ScopeLevelPlatform,
		Scopes:          []string{"ops:read", "ops:write", "domains:write", "api_keys:read", "api_keys:write"},
	})
	if err != nil {
		t.Fatalf("create platform key: %v", err)
	}
	adminSvc, err := admin.New(&memAdminStore{})
	if err != nil {
		t.Fatalf("admin.New: %v", err)
	}
	plat := principal.Principal{TenantID: 1, Role: "platform_admin", IsSuperAdmin: true, Scopes: []string{"domains:write", "domains:read"}}
	if _, err := adminSvc.CreateDomain(ctx, plat, admin.CreateDomainInput{TenantID: 1, FQDN: "live.example"}); err != nil {
		t.Fatalf("CreateDomain: %v", err)
	}

	var live struct {
		isSuper     bool
		domainScope string
		allowedIDs  []int64
		permissions []string
		err         error
	}
	svc, err := New(Options{OpenAPI: &OpenAPIDeps{
		APIKeys: apiKeys,
		Admin:   adminSvc,
		AdminScopeResolver: func(_ context.Context, userID int64) (bool, string, []int64, []string, error) {
			if userID != createdBy {
				return false, "", nil, nil, errors.New("unknown admin")
			}
			return live.isSuper, live.domainScope, live.allowedIDs, live.permissions, live.err
		},
	}})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}
	router := svc.Router()
	resolve := func(token string) (principal.Principal, bool) {
		req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/open/v1/meta", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		gc, _ := gin.CreateTestContext(httptest.NewRecorder())
		gc.Request = req
		return svc.tryResolvePrincipal(gc)
	}

	// Live profile is narrower than the key's creation-time scopes: only the
	// intersection is usable and the live domain scope is carried through.
	live.isSuper = false
	live.domainScope = "selected"
	live.allowedIDs = []int64{42}
	live.permissions = []string{"domains:read", "mailboxes:write", "open_api:read"}
	p, ok := resolve(tenantKey.Plaintext)
	if !ok {
		t.Fatal("active tenant admin API key was rejected")
	}
	if p.Role != "admin" || p.IsSuperAdmin {
		t.Fatalf("unexpected live role for tenant key: %+v", p)
	}
	if !p.HasScope("domains:read") || !p.HasScope("mailboxes:write") {
		t.Fatalf("live allowed scopes missing: %v", p.Scopes)
	}
	if p.HasScope("domains:write") || p.HasScope("oauth:write") || p.HasScope("ops:write") {
		t.Fatalf("stale creation-time scopes survived live RBAC: %v", p.Scopes)
	}
	if p.DomainScope != "selected" || len(p.AllowedDomainIDs) != 1 || p.AllowedDomainIDs[0] != 42 {
		t.Fatalf("live domain scope not applied: %+v", p)
	}

	// Removing the permission behind a stored key scope drops that scope on the
	// very next request, and an emptied profile loses all API access.
	live.permissions = []string{"domains:read"}
	if p, ok = resolve(tenantKey.Plaintext); !ok || p.HasScope("mailboxes:write") || !p.HasScope("domains:read") {
		t.Fatalf("scope revocation not applied live: ok=%v scopes=%v", ok, p.Scopes)
	}
	if w := securityOpenAPIDo(router, http.MethodGet, "/api/open/v1/domains", tenantKey.Plaintext, ""); w.Code != http.StatusOK {
		t.Fatalf("read still allowed after read permission survives = %d: %s", w.Code, w.Body.String())
	}
	live.permissions = nil
	if w := securityOpenAPIDo(router, http.MethodGet, "/api/open/v1/domains", tenantKey.Plaintext, ""); w.Code != http.StatusForbidden {
		t.Fatalf("demoted key with no live permissions = %d, want 403: %s", w.Code, w.Body.String())
	}

	// A platform-scoped key of a demoted super admin is rejected outright, even
	// if the account keeps some granular permissions.
	live.isSuper = false
	live.permissions = []string{"domains:write", "open_api:write", "system:manage", "plugins:write", "ops:write"}
	if _, ok := resolve(platformKey.Plaintext); ok {
		t.Fatal("demoted super admin's platform-scoped API key still authenticates")
	}
	if w := securityOpenAPIDo(router, http.MethodGet, "/api/open/v1/api-keys", platformKey.Plaintext, ""); w.Code != http.StatusForbidden {
		t.Fatalf("demoted platform key HTTP = %d, want 403: %s", w.Code, w.Body.String())
	}

	// A live super admin's platform-scoped key keeps platform_admin role and scopes.
	live.isSuper = true
	live.permissions = nil
	live.domainScope = "all"
	live.allowedIDs = nil
	p, ok = resolve(platformKey.Plaintext)
	if !ok || p.Role != "platform_admin" || !p.IsSuperAdmin || !p.HasScope("ops:write") {
		t.Fatalf("active super admin platform key resolved incorrectly: ok=%v p=%+v", ok, p)
	}
	if w := securityOpenAPIDo(router, http.MethodGet, "/api/open/v1/api-keys", platformKey.Plaintext, ""); w.Code != http.StatusOK {
		t.Fatalf("active super admin platform key HTTP = %d, want 200: %s", w.Code, w.Body.String())
	}

	// A tenant-scoped key stays tenant-scoped even when its owner is a super admin.
	p, ok = resolve(tenantKey.Plaintext)
	if !ok || p.Role != "admin" || !p.IsSuperAdmin || !p.HasScope("oauth:write") {
		t.Fatalf("super admin tenant key resolved incorrectly: ok=%v p=%+v", ok, p)
	}
}

func TestOpenAPIPATSubjectActiveRevalidation(t *testing.T) {
	ctx := context.Background()
	pats, err := pat.NewService(newMemPATStore(), "test-pepper")
	if err != nil {
		t.Fatalf("pat.NewService: %v", err)
	}
	patRes, err := pats.Create(ctx, pat.CreateParams{
		TenantID: 10, MailboxID: 100, UserID: 200, Name: "live-pat", Scopes: []string{"mail:read"},
	})
	if err != nil {
		t.Fatalf("create PAT: %v", err)
	}
	openMailSvc, err := openmail.New(openmail.Options{Store: memOpenMailStore{}})
	if err != nil {
		t.Fatalf("openmail.New: %v", err)
	}
	var (
		active     = true
		subjectErr error
		gotTenant  int64
		gotMailbox int64
		gotUser    int64
	)
	svc, err := New(Options{OpenAPI: &OpenAPIDeps{
		PATs:     pats,
		OpenMail: openMailSvc,
		PATSubjectActive: func(_ context.Context, tenantID, mailboxID, userID int64) (bool, error) {
			gotTenant, gotMailbox, gotUser = tenantID, mailboxID, userID
			return active, subjectErr
		},
	}})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}
	do := func() *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/open/v1/mailboxes/100/folders", nil)
		req.Header.Set("Authorization", "Bearer "+patRes.Plaintext)
		w := httptest.NewRecorder()
		svc.Router().ServeHTTP(w, req)
		return w
	}

	if w := do(); w.Code != http.StatusOK {
		t.Fatalf("active PAT subject = %d, want 200: %s", w.Code, w.Body.String())
	}
	if gotTenant != 10 || gotMailbox != 100 || gotUser != 200 {
		t.Fatalf("PAT subject lookup args = (%d,%d,%d), want (10,100,200)", gotTenant, gotMailbox, gotUser)
	}
	active = false
	if w := do(); w.Code != http.StatusUnauthorized {
		t.Fatalf("disabled/deleted mailbox PAT = %d, want 401: %s", w.Code, w.Body.String())
	}
	active = true
	subjectErr = errors.New("subject lookup failed")
	if w := do(); w.Code != http.StatusUnauthorized {
		t.Fatalf("PAT subject lookup error = %d, want 401 (fail closed): %s", w.Code, w.Body.String())
	}
}
func TestOpenAPIOAuthAuthorizationRevokeUsesSubjectColumns(t *testing.T) {
	store := &fakeOAuthAdminStore{clients: map[string]*oauth.ClientRecord{}, settings: oauth.OAuthSettings{}}
	oauthSvc, err := oauth.NewService(store, "test-pepper")
	if err != nil {
		t.Fatalf("oauth.NewService: %v", err)
	}
	var active principal.Principal
	svc, err := New(Options{OpenAPI: &OpenAPIDeps{
		OAuth: oauthSvc,
		SessionResolver: func(context.Context, *http.Request) (*principal.Principal, error) {
			p := active
			return &p, nil
		},
	}})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}
	router := svc.Router()

	// Mailbox-subject grants store user_id NULL: the handler must revoke by the
	// mailbox/account-profile subject columns rather than matching user_id 0.
	active = principal.Principal{
		TenantID: 10, SubType: "mailbox", MailboxID: 100, AccountProfileID: 200,
		Role: "mailbox_user", Scopes: []string{"oauth:read", "oauth:write"},
	}
	if w := securityOpenAPIDo(router, http.MethodDelete, "/api/open/v1/oauth/authorizations/client-1", "mailbox-session", ""); w.Code != http.StatusNoContent {
		t.Fatalf("mailbox session revoke authorization = %d, want 204: %s", w.Code, w.Body.String())
	}
	got := store.lastSubjectRevoke
	if got == nil {
		t.Fatal("subject-aware revoke was not called for mailbox session")
	}
	if got.tenantID != 10 || got.subType != "mailbox" || got.mailboxID != 100 || got.accountProfileID != 200 || got.userID != 0 || got.clientID != "client-1" {
		t.Fatalf("unexpected mailbox subject revoke: %+v", *got)
	}

	// API-key admin principals carry no SubType; they must revoke their admin
	// user's grants with sub_type=admin instead of being treated as mailbox.
	store.lastSubjectRevoke = nil
	active = principal.Principal{TenantID: 10, UserID: 7, Role: "admin", AuthType: "api_key", Scopes: []string{"oauth:write"}}
	if w := securityOpenAPIDo(router, http.MethodDelete, "/api/open/v1/oauth/authorizations/client-2", "admin-key", ""); w.Code != http.StatusNoContent {
		t.Fatalf("admin principal revoke authorization = %d, want 204: %s", w.Code, w.Body.String())
	}
	got = store.lastSubjectRevoke
	if got == nil {
		t.Fatal("subject-aware revoke was not called for admin principal")
	}
	if got.subType != "admin" || got.userID != 7 || got.mailboxID != 0 || got.clientID != "client-2" {
		t.Fatalf("unexpected admin subject revoke: %+v", *got)
	}
}
func TestOpenAPIPATSubjectActiveRevalidatedForMCP(t *testing.T) {
	ctx := context.Background()
	pats, err := pat.NewService(newMemPATStore(), "test-pepper")
	if err != nil {
		t.Fatalf("pat.NewService: %v", err)
	}
	patRes, err := pats.Create(ctx, pat.CreateParams{
		TenantID: 10, MailboxID: 100, UserID: 200, Name: "mcp-live-pat", Scopes: []string{"mail:read"},
	})
	if err != nil {
		t.Fatalf("create PAT: %v", err)
	}
	active := true
	svc, err := New(Options{OpenAPI: &OpenAPIDeps{
		PATs: pats,
		PATSubjectActive: func(_ context.Context, _, _, _ int64) (bool, error) {
			return active, nil
		},
	}})
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}
	call := func() (int, string) {
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/mcp", nil)
		req.Header.Set("Authorization", "Bearer "+patRes.Plaintext)
		gc, _ := gin.CreateTestContext(httptest.NewRecorder())
		gc.Request = req
		_, code, errCode, _ := svc.authenticateMCPBearer(gc)
		return code, errCode
	}
	if code, errCode := call(); code != http.StatusOK {
		t.Fatalf("active mailbox MCP PAT = %d %s, want 200", code, errCode)
	}
	active = false
	if code, errCode := call(); code != http.StatusUnauthorized {
		t.Fatalf("disabled mailbox MCP PAT = %d %s, want 401", code, errCode)
	}
}
