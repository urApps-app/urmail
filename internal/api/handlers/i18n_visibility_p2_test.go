package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

// packI18nTestPlugin builds a minimal enabled plugin archive with i18n content.
func packI18nTestPlugin(t *testing.T, id string) (plugin.PluginRecord, plugin.PackageRecord) {
	t.Helper()
	manifest := plugin.Manifest{
		SchemaVersion: 4,
		Compatibility: &plugin.CompatibilityManifest{CoreSDK: "^2.0.0"},
		ID:            id,
		Name:          id,
		Version:       "1.0.0",
		ConfigSchema:  json.RawMessage(`{"type":"object"}`),
		Routes: []plugin.RouteManifest{
			{Path: "/hooks/" + id, Kind: plugin.RouteKindHTTP, Auth: plugin.RouteAuthPublic},
		},
	}
	i18nBody := []byte(`{"title":"` + id + `"}`)
	archiveBytes, _, _, err := plugin.PackArchive(plugin.PackageArchive{
		Manifest:  manifest,
		WasmBytes: []byte("wasm"),
		I18nFiles: map[string][]byte{"en.json": i18nBody},
	}, nil)
	if err != nil {
		t.Fatalf("PackArchive(%s): %v", id, err)
	}
	rec := plugin.PluginRecord{
		ID: id, Version: "1.0.0", Enabled: true, Status: plugin.StatusRunning,
		Manifest: manifest,
	}
	return rec, plugin.PackageRecord{PluginID: id, Version: "1.0.0", PackageBytes: archiveBytes}
}

// X-660c847fb8 / F-f75e2f5c16: mailbox sessions must not receive plugin i18n
// for plugins hidden by the domain/department/group visibility policy.
func TestMailboxI18nEnforcesVisibilityPolicy(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rec, pkg := packI18nTestPlugin(t, "depts-only")

	catalog := &stubWorkspacePluginCatalogStore{
		plugins:       map[string]plugin.PluginRecord{"depts-only": rec},
		domainAllowed: map[string]map[int64]bool{"depts-only": {10: true}},
		mailboxDomain: 10,
		mailboxDepts:  []int64{99},
	}
	access := newStubWorkspaceAccessStore()
	access.policies["depts-only"] = plugin.VisibilityPolicy{
		PluginID:       "depts-only",
		VisibilityMode: plugin.VisibilityDepartments,
		DepartmentIDs:  []int64{5},
	}
	reader := &fakePluginPackageReader{
		plugins: map[string]plugin.PluginRecord{"depts-only": rec},
		pkgs:    map[string]plugin.PackageRecord{"depts-only@1.0.0": pkg},
	}

	// I18nDomainHandler (GET /api/v1/i18n/plugins/...): hidden plugin -> 403.
	hDom := &I18nDomainHandler{
		PluginReader:      reader,
		PluginAllowlist:   reader,
		PluginAccessStore: access,
		DomainResolver:    fakeI18nDomainResolver{domainID: 10, domain: "example.test"},
	}
	rDom := gin.New()
	rDom.GET("/i18n/plugins/:plugin_id/:locale", func(c *gin.Context) {
		c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: 1, MailboxID: 7, Address: "u@example.test"})
		hDom.GetPluginI18n(c)
	})
	w := httptest.NewRecorder()
	rDom.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/i18n/plugins/depts-only/en", nil))
	if w.Code != http.StatusForbidden {
		t.Fatalf("I18nDomainHandler mailbox hidden plugin: got %d want 403", w.Code)
	}

	// Visible via domain policy -> still served.
	access.policies["depts-only"] = plugin.VisibilityPolicy{
		PluginID:       "depts-only",
		VisibilityMode: plugin.VisibilityDomains,
		DomainIDs:      []int64{10},
	}
	w2 := httptest.NewRecorder()
	rDom.ServeHTTP(w2, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/i18n/plugins/depts-only/en", nil))
	if w2.Code != http.StatusOK {
		t.Fatalf("I18nDomainHandler mailbox visible plugin: got %d want 200", w2.Code)
	}

	// MailboxPluginsHandler.GetPluginI18n: hidden plugin -> 404.
	hMB := &MailboxPluginsHandler{PluginStore: i18nDiscoveryStore{catalog}, AccessStore: access, PackageReader: reader}
	access.policies["depts-only"] = plugin.VisibilityPolicy{
		PluginID:       "depts-only",
		VisibilityMode: plugin.VisibilityDepartments,
		DepartmentIDs:  []int64{5},
	}
	rMB := gin.New()
	rMB.GET("/mb/plugins/:plugin_id/i18n/:locale", func(c *gin.Context) {
		c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: 1, MailboxID: 7, Address: "u@example.test"})
		hMB.GetPluginI18n(c)
	})
	w3 := httptest.NewRecorder()
	rMB.ServeHTTP(w3, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/mb/plugins/depts-only/i18n/en", nil))
	if w3.Code != http.StatusNotFound {
		t.Fatalf("MailboxPluginsHandler hidden plugin: got %d want 404", w3.Code)
	}

	// Visible again -> 200 with the archive i18n payload.
	access.policies["depts-only"] = plugin.VisibilityPolicy{
		PluginID:       "depts-only",
		VisibilityMode: plugin.VisibilityDomains,
		DomainIDs:      []int64{10},
	}
	w4 := httptest.NewRecorder()
	rMB.ServeHTTP(w4, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/mb/plugins/depts-only/i18n/en", nil))
	if w4.Code != http.StatusOK || w4.Body.String() != `{"title":"depts-only"}` {
		t.Fatalf("MailboxPluginsHandler visible plugin: got %d body=%s", w4.Code, w4.Body.String())
	}
}

// F-6d6922da71: a caller-supplied ?domain= value must never satisfy the
// plugin i18n domain allowlist; only the served Host counts, and an
// unresolvable host is denied.
type fakeHostI18nResolver struct {
	byHost map[string]int64
}

func (f fakeHostI18nResolver) ResolveMailboxDomain(context.Context, int64, string) (int64, string, error) {
	return 0, "", nil
}

func (f fakeHostI18nResolver) ResolveDomainByHost(_ context.Context, host string) (int64, string, error) {
	if id, ok := f.byHost[strings.ToLower(strings.TrimSuffix(host, "."))]; ok {
		return id, host, nil
	}
	return 0, "", nil
}

// i18nDiscoveryStore completes the MailboxPluginDiscoveryStore interface for
// the shared catalog stub (capability listing is irrelevant to these tests).
type i18nDiscoveryStore struct {
	*stubWorkspacePluginCatalogStore
}

func (s i18nDiscoveryStore) ResolveMailboxDomain(context.Context, int64, string) (int64, string, error) {
	return s.mailboxDomain, "example.test", nil
}

func (s i18nDiscoveryStore) ListCapabilityProviders(context.Context, string, int64) ([]plugin.CapabilityProviderRecord, error) {
	return nil, nil
}

func (f fakeHostI18nResolver) ListCapabilityProviders(context.Context, string, int64) ([]plugin.CapabilityProviderRecord, error) {
	return nil, nil
}

func TestPluginI18nLoginAllowlistIgnoresCallerDomainParam(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rec, pkg := packI18nTestPlugin(t, "login-i18n")
	reader := &fakePluginPackageReader{
		plugins: map[string]plugin.PluginRecord{"login-i18n": rec},
		pkgs:    map[string]plugin.PackageRecord{"login-i18n@1.0.0": pkg},
		allowed: map[string]map[int64]bool{"login-i18n": {10: true}},
	}
	h := &I18nDomainHandler{
		PluginReader:    reader,
		PluginAllowlist: reader,
		DomainResolver:  fakeHostI18nResolver{byHost: map[string]int64{"login.example.test": 10}},
	}
	r := gin.New()
	r.GET("/i18n/plugins/:plugin_id/:locale", h.GetPluginI18n)

	// Correct host without the parameter -> allowed.
	reqOK := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/i18n/plugins/login-i18n/en", nil)
	reqOK.Host = "login.example.test"
	wOK := httptest.NewRecorder()
	r.ServeHTTP(wOK, reqOK)
	if wOK.Code != http.StatusOK {
		t.Fatalf("served host allowlisted: got %d want 200", wOK.Code)
	}

	// Attacker host plus ?domain=<allowed>: must be denied.
	reqBad := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/i18n/plugins/login-i18n/en?domain=10", nil)
	reqBad.Host = "attacker.test"
	wBad := httptest.NewRecorder()
	r.ServeHTTP(wBad, reqBad)
	if wBad.Code != http.StatusForbidden {
		t.Fatalf("caller-supplied domain must not satisfy allowlist: got %d want 403", wBad.Code)
	}

	// Allowed host, decoy disallowed domain value: still resolved from Host only.
	reqAlt := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/i18n/plugins/login-i18n/en?domain=999", nil)
	reqAlt.Host = "login.example.test"
	wAlt := httptest.NewRecorder()
	r.ServeHTTP(wAlt, reqAlt)
	if wAlt.Code != http.StatusOK {
		t.Fatalf("host allowlist unaffected by decoy parameter: got %d want 200", wAlt.Code)
	}
}
