package gateway

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/services/identity/apikey"
	"github.com/bushixiucai/urmail/internal/services/identity/pat"
	"github.com/bushixiucai/urmail/internal/testdb"
)

func pgLiveSubjectFixture(t *testing.T, platform *db.Pool, slug string) (tenantID, domainID, userID, mailboxID int64) {
	t.Helper()
	ctx := context.Background()
	var brand int64
	if err := platform.QueryRow(ctx, "INSERT INTO brands(slug,name) VALUES($1,$2) RETURNING id", slug, slug).Scan(&brand); err != nil {
		t.Fatal(err)
	}
	if err := platform.QueryRow(ctx, "INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,$2,$3,'active') RETURNING id", brand, slug, slug+"-t").Scan(&tenantID); err != nil {
		t.Fatal(err)
	}
	if err := platform.QueryRow(ctx, "INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES($1,$2,'active','tok',now()) RETURNING id", tenantID, slug+".test").Scan(&domainID); err != nil {
		t.Fatal(err)
	}
	if err := platform.QueryRow(ctx, "INSERT INTO public.users(email,password_hash) VALUES($1,'p1-hash') RETURNING id", slug+"@"+slug+".test").Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if err := platform.QueryRow(ctx, "INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,quota_bytes,status,user_id) VALUES($1,$2,'owner',$3,'p1-hash',1024,'active',$4) RETURNING id", tenantID, domainID, "owner@"+slug+".test", userID).Scan(&mailboxID); err != nil {
		t.Fatal(err)
	}
	return tenantID, domainID, userID, mailboxID
}

func pgLiveSubjectTryResolve(svc *Service, token string) (principal.Principal, bool) {
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/open/v1/meta", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	gc, _ := gin.CreateTestContext(httptest.NewRecorder())
	gc.Request = req
	return svc.tryResolvePrincipal(gc)
}

// TestPGAPIKeyLiveRBACResolution wires the real PostgreSQL API-key service with
// loadLiveAdminScope and exercises demotion/promotion end to end.
func TestPGAPIKeyLiveRBACResolution(t *testing.T) {
	ctx := context.Background()
	platform, _ := testdb.OpenMigrated(t)
	tenantID, _, userID, _ := pgLiveSubjectFixture(t, platform, "p1-api-key-live")
	if _, err := platform.Exec(ctx, `INSERT INTO identity.admin_profiles(user_id, role_preset, is_super_admin, permissions, domain_scope) VALUES($1,'custom',false,ARRAY['domains:read','mailboxes:write']::text[],'all')`, userID); err != nil {
		t.Fatal(err)
	}
	apiKeys, err := apikey.NewService(apikey.NewPGStore(platform.Pool), "test-pepper")
	if err != nil {
		t.Fatal(err)
	}
	tenantKey, err := apiKeys.Create(ctx, apikey.CreateParams{
		TenantID: &tenantID, CreatedByUserID: userID, Name: "pg-tenant-key", ScopeLevel: apikey.ScopeLevelTenant,
		Scopes: []string{"domains:read", "domains:write", "mailboxes:write"},
	})
	if err != nil {
		t.Fatal(err)
	}
	platformKey, err := apiKeys.Create(ctx, apikey.CreateParams{
		CreatedByUserID: userID, Name: "pg-platform-key", ScopeLevel: apikey.ScopeLevelPlatform,
		Scopes: []string{"ops:write", "api_keys:read"},
	})
	if err != nil {
		t.Fatal(err)
	}
	svc, err := New(Options{OpenAPI: &OpenAPIDeps{
		APIKeys: apiKeys,
		AdminScopeResolver: func(ctx context.Context, uid int64) (bool, string, []int64, []string, error) {
			return loadLiveAdminScope(ctx, platform.Pool, uid)
		},
	}})
	if err != nil {
		t.Fatal(err)
	}

	// Live permissions are narrower than the key's stored scopes.
	p, ok := pgLiveSubjectTryResolve(svc, tenantKey.Plaintext)
	if !ok || p.Role != "admin" {
		t.Fatalf("active tenant key: ok=%v p=%+v", ok, p)
	}
	if !p.HasScope("domains:read") || !p.HasScope("mailboxes:write") || p.HasScope("domains:write") {
		t.Fatalf("unexpected live scopes: %v", p.Scopes)
	}

	// A platform-scoped key owned by a non-super admin is rejected.
	if _, ok := pgLiveSubjectTryResolve(svc, platformKey.Plaintext); ok {
		t.Fatal("platform-scoped key of non-super admin authenticated")
	}

	// Shrinking the live permissions drops the corresponding key scopes immediately.
	if _, err := platform.Exec(ctx, `UPDATE identity.admin_profiles SET permissions=ARRAY['domains:read']::text[] WHERE user_id=$1`, userID); err != nil {
		t.Fatal(err)
	}
	p, ok = pgLiveSubjectTryResolve(svc, tenantKey.Plaintext)
	if !ok || !p.HasScope("domains:read") || p.HasScope("mailboxes:write") || p.HasScope("domains:write") {
		t.Fatalf("scope shrink not applied: ok=%v scopes=%v", ok, p.Scopes)
	}

	// Promotion to super admin restores the platform-scoped key as platform_admin.
	if _, err := platform.Exec(ctx, `UPDATE identity.admin_profiles SET is_super_admin=true, role_preset='super_admin', permissions='{}'::text[] WHERE user_id=$1`, userID); err != nil {
		t.Fatal(err)
	}
	p, ok = pgLiveSubjectTryResolve(svc, platformKey.Plaintext)
	if !ok || p.Role != "platform_admin" || !p.IsSuperAdmin || !p.HasScope("ops:write") {
		t.Fatalf("platform key after promotion: ok=%v p=%+v", ok, p)
	}
	p, ok = pgLiveSubjectTryResolve(svc, tenantKey.Plaintext)
	if !ok || p.Role != "admin" {
		t.Fatalf("tenant key stayed wrong role after promotion: ok=%v role=%q", ok, p.Role)
	}

	// Demotion revokes the platform-scoped key on the next request.
	if _, err := platform.Exec(ctx, `UPDATE identity.admin_profiles SET is_super_admin=false, role_preset='custom', permissions=ARRAY['domains:read']::text[] WHERE user_id=$1`, userID); err != nil {
		t.Fatal(err)
	}
	if _, ok := pgLiveSubjectTryResolve(svc, platformKey.Plaintext); ok {
		t.Fatal("demoted super admin platform key still authenticated")
	}
}

// TestPGPATLiveSubjectResolution wires the real PostgreSQL PAT service with
// loadPATSubjectActive and exercises mailbox disable and user disable.
func TestPGPATLiveSubjectResolution(t *testing.T) {
	ctx := context.Background()
	platform, _ := testdb.OpenMigrated(t)
	tenantID, _, userID, mailboxID := pgLiveSubjectFixture(t, platform, "p1-pat-live")
	pats, err := pat.NewService(pat.NewPGStore(platform.Pool), "test-pepper")
	if err != nil {
		t.Fatal(err)
	}
	patRes, err := pats.Create(ctx, pat.CreateParams{
		TenantID: tenantID, MailboxID: mailboxID, UserID: userID, Name: "pg-live-pat", Scopes: []string{"mail:read"},
	})
	if err != nil {
		t.Fatal(err)
	}
	svc, err := New(Options{OpenAPI: &OpenAPIDeps{
		PATs: pats,
		PATSubjectActive: func(ctx context.Context, tid, mid, uid int64) (bool, error) {
			return loadPATSubjectActive(ctx, platform.Pool, tid, mid, uid)
		},
	}})
	if err != nil {
		t.Fatal(err)
	}

	p, ok := pgLiveSubjectTryResolve(svc, patRes.Plaintext)
	if !ok || p.Role != "mailbox_user" || p.MailboxID != mailboxID || p.TenantID != tenantID {
		t.Fatalf("active mailbox PAT: ok=%v p=%+v", ok, p)
	}

	if _, err := platform.Exec(ctx, "UPDATE mailboxes SET status='disabled' WHERE id=$1", mailboxID); err != nil {
		t.Fatal(err)
	}
	if _, ok := pgLiveSubjectTryResolve(svc, patRes.Plaintext); ok {
		t.Fatal("disabled mailbox PAT still authenticated")
	}

	if _, err := platform.Exec(ctx, "UPDATE mailboxes SET status='active' WHERE id=$1", mailboxID); err != nil {
		t.Fatal(err)
	}
	if _, err := platform.Exec(ctx, "UPDATE public.users SET status='disabled' WHERE id=$1", userID); err != nil {
		t.Fatal(err)
	}
	if _, ok := pgLiveSubjectTryResolve(svc, patRes.Plaintext); ok {
		t.Fatal("PAT of disabled user still authenticated")
	}
}
