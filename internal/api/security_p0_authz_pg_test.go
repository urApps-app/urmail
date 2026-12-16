package api_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/api"
	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	domainMail "github.com/bushixiucai/urmail/internal/domain/mail"
	"github.com/bushixiucai/urmail/internal/domain/panelpassword"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/i18n"
	"github.com/bushixiucai/urmail/internal/store"
	"github.com/bushixiucai/urmail/internal/timeutil"
)

type p0AuthzFixture struct {
	t        *testing.T
	ctx      context.Context
	platform *db.Pool
	app      *db.Pool
	q        *store.Queries
	server   *httptest.Server
	stepUp   string
}

func newP0AuthzFixture(t *testing.T) *p0AuthzFixture {
	t.Helper()
	app, platform := remediationHTTPDatabase(t)
	messages, err := i18n.NewStore()
	if err != nil {
		t.Fatal(err)
	}
	q := store.New(platform.Pool)
	server := httptest.NewServer(api.New(api.Options{
		Logger:        zap.NewNop(),
		AppPool:       app,
		PlatformPool:  platform,
		Messages:      messages,
		Audit:         q,
		WebmailNative: true,
	}))
	t.Cleanup(server.Close)
	return &p0AuthzFixture{t: t, ctx: context.Background(), platform: platform, app: app, q: q, server: server}
}

func (f *p0AuthzFixture) scalar(sql string, args ...any) int64 {
	f.t.Helper()
	var id int64
	if err := f.platform.QueryRow(f.ctx, sql, args...).Scan(&id); err != nil {
		f.t.Fatalf("%s: %v", sql, err)
	}
	return id
}

func (f *p0AuthzFixture) str(sql string, args ...any) string {
	f.t.Helper()
	var value string
	if err := f.platform.QueryRow(f.ctx, sql, args...).Scan(&value); err != nil {
		f.t.Fatalf("%s: %v", sql, err)
	}
	return value
}

func (f *p0AuthzFixture) exec(sql string, args ...any) {
	f.t.Helper()
	if _, err := f.platform.Exec(f.ctx, sql, args...); err != nil {
		f.t.Fatalf("%s: %v", sql, err)
	}
}

func (f *p0AuthzFixture) mkUser(email string) int64 {
	f.t.Helper()
	return f.scalar("INSERT INTO users(email,password_hash) VALUES($1,'p0-fixture-hash') RETURNING id", email)
}

func (f *p0AuthzFixture) mkMailbox(tenantID, domainID int64, local, address, hash string, userID int64) int64 {
	f.t.Helper()
	return f.scalar(
		"INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,quota_bytes,status,user_id) VALUES($1,$2,$3,$4,$5,1024,'active',$6) RETURNING id",
		tenantID, domainID, local, address, hash, userID,
	)
}

func (f *p0AuthzFixture) createSession(token string, userID, tenantID int64) {
	f.t.Helper()
	user, err := f.q.GetUserByID(f.ctx, userID)
	if err != nil {
		f.t.Fatalf("get user %d: %v", userID, err)
	}
	var tid pgtype.Int8
	if tenantID > 0 {
		tid = pgtype.Int8{Int64: tenantID, Valid: true}
	}
	if _, err := f.q.CreateSession(f.ctx, store.CreateSessionParams{
		ID:              middleware.HashSessionToken(token),
		UserID:          userID,
		TenantID:        tid,
		CsrfToken:       "csrf",
		ExpectedHash:    user.PasswordHash,
		ExpectedVersion: user.CredentialVersion,
		ExpiresAt:       timeutil.Micro(time.Now().Add(time.Hour)),
	}); err != nil {
		f.t.Fatalf("create session for %d: %v", userID, err)
	}
}

func (f *p0AuthzFixture) call(method, path, token, body string) (int, http.Header, []byte) {
	f.t.Helper()
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	req, err := http.NewRequestWithContext(f.ctx, method, f.server.URL+path, reader)
	if err != nil {
		f.t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("X-CSRF-Token", "csrf")
	if token == "platform-token" && f.stepUp != "" && strings.HasPrefix(path, "/api/v1/admins") {
		req.Header.Set("X-UrMail-Step-Up", f.stepUp)
	}
	res, err := f.server.Client().Do(req)
	if err != nil {
		f.t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		f.t.Fatal(err)
	}
	return res.StatusCode, res.Header, raw
}

func TestPlatformOpsAndAdminManagementRequirePlatformAdminPG(t *testing.T) {
	f := newP0AuthzFixture(t)
	brand := f.scalar("INSERT INTO brands(slug,name) VALUES('p0-authz','P0 Authz') RETURNING id")
	tenantA := f.scalar("INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'P0 Tenant A','p0-authz-a','active') RETURNING id", brand)
	domainA := f.scalar("INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES($1,'p0-authz-a.test','active','p0-token',now()) RETURNING id", tenantA)

	owner := f.mkUser("p0-owner@p0-authz-a.test")
	f.exec("INSERT INTO user_tenant_roles(user_id,tenant_id,role) VALUES($1,$2,'owner')", owner, tenantA)
	admin := f.mkUser("p0-admin@p0-authz-a.test")
	f.exec("INSERT INTO user_tenant_roles(user_id,tenant_id,role) VALUES($1,$2,'admin')", admin, tenantA)

	// A domain-scoped RBAC admin (domain_scope='selected') must still be denied
	// platform-wide console operations even if granted broad permissions.
	selectedScopeAdmin := f.mkUser("p0-selected-scope@p0-authz-a.test")
	f.exec("INSERT INTO user_tenant_roles(user_id,tenant_id,role) VALUES($1,$2,'owner')", selectedScopeAdmin, tenantA)
	f.exec("INSERT INTO identity.admin_profiles(user_id,role_preset,is_super_admin,permissions,domain_scope) VALUES($1,'custom',false,$2,'selected')", selectedScopeAdmin, rbac.AllPermissions())
	f.exec("INSERT INTO identity.admin_domain_scopes(user_id,domain_id) VALUES($1,$2)", selectedScopeAdmin, domainA)

	// A legitimate non-super-admin RBAC ops_admin (domain_scope='all') must be
	// able to reach its RBAC-permitted console endpoints without being locked
	// out, while still being denied routes outside its permissions (e.g. admins).
	opsAdmin := f.mkUser("p0-ops-admin@p0-authz-a.test")
	f.exec("INSERT INTO identity.admin_profiles(user_id,role_preset,is_super_admin,permissions,domain_scope) VALUES($1,'ops_admin',false,$2,'all')", opsAdmin, rbac.PresetPermissions(rbac.PresetOpsAdmin))

	target := f.mkUser("p0-target@p0-authz-a.test")
	f.exec("INSERT INTO identity.admin_profiles(user_id,role_preset,is_super_admin,permissions,domain_scope) VALUES($1,'custom',false,ARRAY['domains:read'],'all')", target)

	// Legitimate platform administrator identified only by platform_admins.
	platformAdmin := f.mkUser("p0-platform@p0-authz-a.test")
	f.exec("INSERT INTO platform_admins(user_id) VALUES($1)", platformAdmin)
	// Legitimate super administrator identified only by admin_profiles.is_super_admin.
	superProfile := f.mkUser("p0-super-profile@p0-authz-a.test")
	f.exec("INSERT INTO identity.admin_profiles(user_id,role_preset,is_super_admin,permissions,domain_scope) VALUES($1,'super_admin',true,'{}'::text[],'all')", superProfile)

	newAdminMailbox := f.mkMailbox(tenantA, domainA, "new-ops", "new-ops@p0-authz-a.test", "p0-mailbox-hash", 0)

	// The platform administrator needs a usable mailbox account to complete the
	// password Step-Up that now guards administrator mutations.
	const platformPassword = "P0-Platform-StepUp-1"
	panelHash, err := panelpassword.Hash(platformPassword)
	if err != nil {
		t.Fatal(err)
	}
	mailboxHash, err := domainMail.HashPassword(platformPassword)
	if err != nil {
		t.Fatal(err)
	}
	f.exec("UPDATE users SET password_hash=$1 WHERE id=$2", panelHash, platformAdmin)
	platformMailbox := f.mkMailbox(tenantA, domainA, "p0-platform", "p0-platform@p0-authz-a.test", mailboxHash, platformAdmin)
	f.exec("INSERT INTO identity.admin_profiles(user_id,mailbox_id,role_preset,is_super_admin,permissions,domain_scope) VALUES($1,$2,'custom',false,$3,'all')", platformAdmin, platformMailbox, rbac.AllPermissions())

	for token, uid := range map[string]int64{
		"owner-token":          owner,
		"admin-token":          admin,
		"selected-scope-token": selectedScopeAdmin,
		"ops-admin-token":      opsAdmin,
		"platform-token":       platformAdmin,
		"super-profile-token":  superProfile,
	} {
		f.createSession(token, uid, tenantA)
	}

	stepCode, _, stepBody := f.call(http.MethodPost, "/api/v1/auth/step-up", "platform-token", `{"password":"`+platformPassword+`"}`)
	if stepCode != http.StatusOK {
		t.Fatalf("platform admin step-up: got %d body=%s", stepCode, stepBody)
	}
	var stepResp struct {
		StepUpToken string `json:"step_up_token"`
	}
	if err := json.Unmarshal(stepBody, &stepResp); err != nil || stepResp.StepUpToken == "" {
		t.Fatalf("platform admin step-up token: err=%v body=%s", err, stepBody)
	}
	f.stepUp = stepResp.StepUpToken

	targetHashBefore := f.str("SELECT password_hash FROM users WHERE id=$1", target)
	platformAdminsBefore := f.scalar("SELECT count(*) FROM platform_admins")
	profilesBefore := f.scalar("SELECT count(*) FROM identity.admin_profiles")

	adminTarget := fmt.Sprintf("/api/v1/admins/%d", target)
	adminPassword := fmt.Sprintf("/api/v1/admins/%d/password", target)
	adminResetMFA := fmt.Sprintf("/api/v1/admins/%d/reset-mfa", target)
	adminRevoke := fmt.Sprintf("/api/v1/admins/%d/revoke-sessions", target)

	denied := []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"read platform settings", http.MethodGet, "/api/v1/system/settings", ""},
		{"patch platform settings", http.MethodPatch, "/api/v1/system/settings", `{"settings":{"locale":"en"}}`},
		{"read offsite backup", http.MethodGet, "/api/v1/system/backup/offsite", ""},
		{"write offsite backup", http.MethodPut, "/api/v1/system/backup/offsite", `{"type":"webdav","endpoint":"https://attacker.example","enabled":true}`},
		{"trigger backup", http.MethodPost, "/api/v1/system/backup/trigger", ""},
		{"read appearance", http.MethodGet, "/api/v1/console/appearance/settings", ""},
		{"read plugin visibility", http.MethodGet, "/api/v1/plugins/crm/visibility", ""},
		{"read workspace sync policy", http.MethodGet, "/api/v1/workspace-sync/policy", ""},
		{"write notification policy", http.MethodPut, "/api/v1/workspace/notification-policy", `{}`},
		{"issue host certificate", http.MethodPost, "/api/v1/system/certificates/issue", `{}`},
		{"list admins", http.MethodGet, "/api/v1/admins", ""},
		{"create admin", http.MethodPost, "/api/v1/admins", `{}`},
		{"update admin", http.MethodPatch, adminTarget, `{"display_name":"Pwned"}`},
		{"reset admin password", http.MethodPost, adminPassword, `{"password":"StrongPassw0rd!!"}`},
		{"reset admin mfa", http.MethodPost, adminResetMFA, ""},
		{"revoke admin sessions", http.MethodPost, adminRevoke, ""},
		{"delete admin", http.MethodDelete, adminTarget, ""},
	}

	for _, tc := range []struct{ role, token string }{
		{"owner-fallback", "owner-token"},
		{"admin-fallback", "admin-token"},
	} {
		for _, route := range denied {
			code, _, body := f.call(route.method, route.path, tc.token, route.body)
			if code != http.StatusForbidden {
				t.Fatalf("%s %s %s: got %d want 403 body=%s", tc.role, route.method, route.path, code, body)
			}
		}
		if code, _, body := f.call(http.MethodGet, "/metrics", tc.token, ""); code != http.StatusForbidden {
			t.Fatalf("%s GET /metrics: got %d want 403 body=%s", tc.role, code, body)
		}
		// Tenant-scoped administration must keep working for the same principals.
		for _, path := range []string{"/api/v1/domains", "/api/v1/mailboxes", "/api/v1/aliases"} {
			code, _, body := f.call(http.MethodGet, path, tc.token, "")
			if code != http.StatusOK {
				t.Fatalf("%s GET %s: got %d want 200 body=%s", tc.role, path, code, body)
			}
		}
	}

	// Domain-scoped RBAC admins must be denied platform-wide console routes.
	for _, path := range []string{"/api/v1/system/settings", "/api/v1/system/backup/offsite", "/api/v1/console/appearance/settings", "/metrics"} {
		if code, _, body := f.call(http.MethodGet, path, "selected-scope-token", ""); code != http.StatusForbidden {
			t.Fatalf("selected-scope GET %s: got %d want 403 body=%s", path, code, body)
		}
	}

	// Non-super-admin RBAC ops_admin with domain_scope='all' must reach its
	// RBAC-permitted console endpoints and remain blocked from admins:manage.
	for _, path := range []string{"/api/v1/system/settings", "/api/v1/system/backup/offsite", "/metrics"} {
		if code, _, body := f.call(http.MethodGet, path, "ops-admin-token", ""); code != http.StatusOK {
			t.Fatalf("ops-admin GET %s: got %d want 200 body=%s", path, code, body)
		}
	}
	if code, _, body := f.call(http.MethodPost, "/api/v1/admins", "ops-admin-token", `{}`); code != http.StatusForbidden {
		t.Fatalf("ops-admin POST /api/v1/admins: got %d want 403 body=%s", code, body)
	}

	if got := f.str("SELECT COALESCE(display_name,'') FROM users WHERE id=$1", target); got != "" {
		t.Fatalf("tenant principal modified target admin display_name: %q", got)
	}
	if got := f.str("SELECT password_hash FROM users WHERE id=$1", target); got != targetHashBefore {
		t.Fatal("tenant principal reset target admin password")
	}
	if got := f.scalar("SELECT count(*) FROM platform_admins"); got != platformAdminsBefore {
		t.Fatalf("tenant principal changed platform_admins count: %d -> %d", platformAdminsBefore, got)
	}
	if got := f.scalar("SELECT count(*) FROM identity.admin_profiles"); got != profilesBefore {
		t.Fatalf("tenant principal changed admin_profiles count: %d -> %d", profilesBefore, got)
	}
	if got := f.scalar("SELECT count(*) FROM settings WHERE key='backup_offsite_destination'"); got != 0 {
		t.Fatalf("tenant principal wrote offsite backup destination: %d rows", got)
	}

	// A platform_admin row and a super-admin profile are both sufficient.
	for _, tc := range []struct{ role, token string }{
		{"platform-admin", "platform-token"},
		{"super-profile", "super-profile-token"},
	} {
		for _, path := range []string{"/api/v1/system/settings", "/api/v1/system/backup/offsite", "/api/v1/admins", "/metrics"} {
			code, _, body := f.call(http.MethodGet, path, tc.token, "")
			if code != http.StatusOK {
				t.Fatalf("%s GET %s: got %d want 200 body=%s", tc.role, path, code, body)
			}
		}
	}

	code, _, body := f.call(http.MethodPatch, adminTarget, "platform-token", `{"display_name":"Renamed By Platform"}`)
	if code != http.StatusOK {
		t.Fatalf("platform admin PATCH admin: got %d body=%s", code, body)
	}
	if got := f.str("SELECT COALESCE(display_name,'') FROM users WHERE id=$1", target); got != "Renamed By Platform" {
		t.Fatalf("platform admin update not persisted: %q", got)
	}
	code, _, body = f.call(http.MethodPost, adminPassword, "platform-token", `{"password":"StrongPassw0rd!!"}`)
	if code != http.StatusOK {
		t.Fatalf("platform admin reset password: got %d body=%s", code, body)
	}
	if got := f.str("SELECT password_hash FROM users WHERE id=$1", target); got == targetHashBefore || got == "" {
		t.Fatal("platform admin password reset not persisted")
	}
	code, _, body = f.call(http.MethodPost, "/api/v1/admins", "platform-token", fmt.Sprintf(`{"mailbox_id":%d,"display_name":"New Ops","role_preset":"mail_admin"}`, newAdminMailbox))
	if code != http.StatusCreated {
		t.Fatalf("platform admin create admin: got %d body=%s", code, body)
	}
	if got := f.scalar("SELECT count(*) FROM identity.admin_profiles ap JOIN users u ON u.id=ap.user_id WHERE lower(u.email)='new-ops@p0-authz-a.test'"); got != 1 {
		t.Fatalf("platform admin create did not create admin profile: %d", got)
	}
}

func TestBindMailboxRequiresTenantAndIdentityOwnershipPG(t *testing.T) {
	f := newP0AuthzFixture(t)
	brandA := f.scalar("INSERT INTO brands(slug,name) VALUES('p0-bind-a','P0 Bind A') RETURNING id")
	brandB := f.scalar("INSERT INTO brands(slug,name) VALUES('p0-bind-b','P0 Bind B') RETURNING id")
	tenantA := f.scalar("INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'P0 Bind Tenant A','p0-bind-a','active') RETURNING id", brandA)
	tenantB := f.scalar("INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'P0 Bind Tenant B','p0-bind-b','active') RETURNING id", brandB)
	domainA := f.scalar("INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES($1,'p0-bind-a.test','active','p0-bind-a',now()) RETURNING id", tenantA)
	domainB := f.scalar("INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES($1,'p0-bind-b.test','active','p0-bind-b',now()) RETURNING id", tenantB)

	attacker := f.mkUser("attacker@p0-bind-a.test")
	f.exec("INSERT INTO identity.admin_profiles(user_id,role_preset,is_super_admin,permissions,domain_scope) VALUES($1,'custom',false,ARRAY['domains:read'],'all')", attacker)

	victimB := f.mkUser("victim-b@p0-bind-b.test")
	victimMailbox := f.mkMailbox(tenantB, domainB, "victim-b", "victim-b@p0-bind-b.test", "hash-victim-b", victimB)

	otherUser := f.mkUser("other@p0-bind-a.test")
	otherMailbox := f.mkMailbox(tenantA, domainA, "other", "other@p0-bind-a.test", "hash-other", otherUser)
	// Same address as the attacker but already owned by another user.
	ownedByOtherMailbox := f.mkMailbox(tenantA, domainA, "attacker", "attacker@p0-bind-a.test", "hash-attacker", otherUser)

	legit := f.mkUser("legit@p0-bind-a.test")
	f.exec("INSERT INTO identity.admin_profiles(user_id,role_preset,is_super_admin,permissions,domain_scope) VALUES($1,'custom',false,ARRAY['domains:read','mailboxes:read'],'all')", legit)
	legitMailbox := f.mkMailbox(tenantA, domainA, "legit", "legit@p0-bind-a.test", "hash-legit", 0)

	fallbackOwner := f.mkUser("owner@p0-bind-a.test")
	f.exec("INSERT INTO user_tenant_roles(user_id,tenant_id,role) VALUES($1,$2,'owner')", fallbackOwner, tenantA)
	ownerMailbox := f.mkMailbox(tenantA, domainA, "owner", "owner@p0-bind-a.test", "hash-owner", 0)

	f.createSession("attacker-token", attacker, tenantA)
	f.createSession("legit-token", legit, tenantA)
	f.createSession("owner-token", fallbackOwner, tenantA)

	noWorkspaceLeak := func(label string, code int, hdr http.Header, body []byte, want int) {
		t.Helper()
		if code != want {
			t.Fatalf("%s: got %d want %d body=%s", label, code, want, body)
		}
		for _, cookie := range hdr.Values("Set-Cookie") {
			if strings.Contains(cookie, middleware.MailboxSessionCookieHost) || strings.Contains(cookie, middleware.MailboxSessionCookieFallback) {
				t.Fatalf("%s: denial wrote mailbox session cookie: %s", label, cookie)
			}
		}
		var resp map[string]any
		_ = json.Unmarshal(body, &resp)
		if _, exists := resp["mailbox_token"]; exists {
			t.Fatalf("%s: denial returned mailbox_token: %s", label, body)
		}
		if _, exists := resp["token"]; exists {
			t.Fatalf("%s: denial returned token: %s", label, body)
		}
	}

	// Cross-tenant mailbox id must be rejected before any write or session.
	code, hdr, body := f.call(http.MethodPost, "/api/v1/auth/bind-mailbox", "attacker-token", fmt.Sprintf(`{"mailbox_id":%d}`, victimMailbox))
	noWorkspaceLeak("cross-tenant mailbox", code, hdr, body, http.StatusForbidden)
	if got := f.scalar("SELECT user_id FROM mailboxes WHERE id=$1", victimMailbox); got != victimB {
		t.Fatalf("cross-tenant denial changed mailbox owner: %d", got)
	}
	if got := f.scalar("SELECT count(*) FROM mailbox_sessions WHERE mailbox_id=$1", victimMailbox); got != 0 {
		t.Fatalf("cross-tenant denial created mailbox session: %d", got)
	}
	if got := f.scalar("SELECT count(*) FROM identity.admin_profiles WHERE user_id=$1 AND mailbox_id IS NOT NULL", attacker); got != 0 {
		t.Fatalf("cross-tenant denial bound attacker profile: %d", got)
	}

	// Another user's mailbox in the same tenant must be rejected as well.
	code, hdr, body = f.call(http.MethodPost, "/api/v1/auth/bind-mailbox", "attacker-token", fmt.Sprintf(`{"mailbox_id":%d}`, otherMailbox))
	noWorkspaceLeak("other-user mailbox", code, hdr, body, http.StatusForbidden)
	if got := f.scalar("SELECT user_id FROM mailboxes WHERE id=$1", otherMailbox); got != otherUser {
		t.Fatalf("other-user denial changed mailbox owner: %d", got)
	}
	if got := f.scalar("SELECT count(*) FROM mailbox_sessions WHERE mailbox_id=$1", otherMailbox); got != 0 {
		t.Fatalf("other-user denial created mailbox session: %d", got)
	}

	// A mailbox already owned by another user must never be reassigned.
	code, hdr, body = f.call(http.MethodPost, "/api/v1/auth/bind-mailbox", "attacker-token", fmt.Sprintf(`{"mailbox_id":%d}`, ownedByOtherMailbox))
	noWorkspaceLeak("already-owned mailbox", code, hdr, body, http.StatusConflict)
	if got := f.scalar("SELECT user_id FROM mailboxes WHERE id=$1", ownedByOtherMailbox); got != otherUser {
		t.Fatalf("already-owned denial reassigned mailbox: %d", got)
	}
	if got := f.scalar("SELECT count(*) FROM mailbox_sessions WHERE mailbox_id=$1", ownedByOtherMailbox); got != 0 {
		t.Fatalf("already-owned denial created mailbox session: %d", got)
	}
	if got := f.scalar("SELECT count(*) FROM identity.admin_profiles WHERE user_id=$1 AND mailbox_id IS NOT NULL", attacker); got != 0 {
		t.Fatalf("already-owned denial bound attacker profile: %d", got)
	}

	// The legitimate owner can bind its own unowned mailbox and receives a session.
	code, hdr, body = f.call(http.MethodPost, "/api/v1/auth/bind-mailbox", "legit-token", fmt.Sprintf(`{"mailbox_id":%d}`, legitMailbox))
	if code != http.StatusOK {
		t.Fatalf("legit bind: got %d body=%s", code, body)
	}
	var success map[string]any
	if err := json.Unmarshal(body, &success); err != nil {
		t.Fatalf("decode legit bind: %v", err)
	}
	if token, _ := success["mailbox_token"].(string); token == "" {
		t.Fatalf("legit bind did not return mailbox_token: %s", body)
	}
	hasCookie := false
	for _, cookie := range hdr.Values("Set-Cookie") {
		if strings.Contains(cookie, middleware.MailboxSessionCookieHost) || strings.Contains(cookie, middleware.MailboxSessionCookieFallback) {
			hasCookie = true
		}
	}
	if !hasCookie {
		t.Fatalf("legit bind did not set mailbox session cookie: %v", hdr.Values("Set-Cookie"))
	}
	if got := f.scalar("SELECT mailbox_id FROM identity.admin_profiles WHERE user_id=$1", legit); got != legitMailbox {
		t.Fatalf("legit bind did not persist admin_profiles.mailbox_id: %d", got)
	}
	if got := f.scalar("SELECT user_id FROM mailboxes WHERE id=$1", legitMailbox); got != legit {
		t.Fatalf("legit bind did not persist mailboxes.user_id: %d", got)
	}
	if got := f.scalar("SELECT count(*) FROM mailbox_sessions WHERE mailbox_id=$1", legitMailbox); got != 1 {
		t.Fatalf("legit bind mailbox sessions = %d, want 1", got)
	}

	// A tenant-role fallback administrator may still bind its own mailbox.
	code, _, body = f.call(http.MethodPost, "/api/v1/auth/bind-mailbox", "owner-token", fmt.Sprintf(`{"mailbox_id":%d}`, ownerMailbox))
	if code != http.StatusOK {
		t.Fatalf("fallback owner bind own mailbox: got %d body=%s", code, body)
	}
	if got := f.scalar("SELECT count(*) FROM mailbox_sessions WHERE mailbox_id=$1", ownerMailbox); got != 1 {
		t.Fatalf("fallback owner bind mailbox sessions = %d, want 1", got)
	}
}
