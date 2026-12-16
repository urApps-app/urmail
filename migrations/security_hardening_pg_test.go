package migrations_test

import (
	"context"
	"errors"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/testdb"
)

// p1Fixture owns a fully migrated fixture database for the P1 security
// remediation regression tests. Skipped automatically when
// URMAIL_TEST_DATABASE_URL is not set.
type p1Fixture struct {
	t        *testing.T
	ctx      context.Context
	platform *db.Pool
	app      *db.Pool
}

func newP1Fixture(t *testing.T) *p1Fixture {
	t.Helper()
	dsn := testdb.New(t)
	ctx := context.Background()
	migrator, err := db.NewMigrator(dsn)
	if err != nil {
		t.Fatal(err)
	}
	if err := migrator.Up(ctx); err != nil {
		_ = migrator.Close()
		t.Fatalf("apply migrations up: %v", err)
	}
	if err := migrator.Close(); err != nil {
		t.Fatal(err)
	}
	platform, err := db.OpenPlatform(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(platform.Close)
	app, err := db.OpenApp(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Close)
	return &p1Fixture{t: t, ctx: ctx, platform: platform, app: app}
}

func (f *p1Fixture) exec(sql string, args ...any) {
	f.t.Helper()
	if _, err := f.platform.Exec(f.ctx, sql, args...); err != nil {
		f.t.Fatalf("exec %s: %v", sql, err)
	}
}

func (f *p1Fixture) scalarInt64(sql string, args ...any) int64 {
	f.t.Helper()
	var v int64
	if err := f.platform.QueryRow(f.ctx, sql, args...).Scan(&v); err != nil {
		f.t.Fatalf("scalar %s: %v", sql, err)
	}
	return v
}

func (f *p1Fixture) scalarString(sql string, args ...any) string {
	f.t.Helper()
	var v string
	if err := f.platform.QueryRow(f.ctx, sql, args...).Scan(&v); err != nil {
		f.t.Fatalf("scalar %s: %v", sql, err)
	}
	return v
}

type p1Tenant struct {
	tenantID  int64
	domainID  int64
	mailboxID int64
}

func (f *p1Fixture) seedTenant(slug, fqdn, localPart, address string) p1Tenant {
	f.t.Helper()
	var out p1Tenant
	err := f.platform.QueryRow(f.ctx, `
		WITH b AS (
			INSERT INTO brands (slug, name) VALUES ($1, $1)
			ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
			RETURNING id
		), t AS (
			INSERT INTO tenants (brand_id, name, slug, status)
			SELECT b.id, $1, $1, 'active' FROM b
			RETURNING id
		), d AS (
			INSERT INTO domains (tenant_id, fqdn, status, verification_token, verified_at)
			SELECT t.id, $2, 'active', 'tok-' || $1, now() FROM t
			RETURNING id, tenant_id
		), m AS (
			INSERT INTO mailboxes (tenant_id, domain_id, local_part, address, password_hash, status)
			SELECT d.tenant_id, d.id, $3, $4, 'seed-hash', 'active' FROM d
			RETURNING id
		)
		SELECT t.id, d.id, m.id FROM t, d, m`,
		slug, fqdn, localPart, address).Scan(&out.tenantID, &out.domainID, &out.mailboxID)
	if err != nil {
		f.t.Fatalf("seed tenant %s: %v", slug, err)
	}
	return out
}

func (f *p1Fixture) seedUser(email string) int64 {
	f.t.Helper()
	var id int64
	err := f.platform.QueryRow(f.ctx, `
		INSERT INTO users (email, password_hash, display_name, status)
		VALUES ($1, 'seed-hash', $1, 'active')
		ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name
		RETURNING id`, email).Scan(&id)
	if err != nil {
		f.t.Fatalf("seed user %s: %v", email, err)
	}
	return id
}

func (f *p1Fixture) grantTenantRole(userID, tenantID int64, role string) {
	f.t.Helper()
	f.exec(`
		INSERT INTO user_tenant_roles (user_id, tenant_id, role)
		VALUES ($1, $2, $3)
		ON CONFLICT (user_id, tenant_id) DO UPDATE SET role = EXCLUDED.role`,
		userID, tenantID, role)
}

func (f *p1Fixture) appTenantTx(tenantID int64) pgx.Tx {
	f.t.Helper()
	tx, err := f.app.Begin(f.ctx)
	if err != nil {
		f.t.Fatalf("begin app tx: %v", err)
	}
	if _, err := tx.Exec(f.ctx, "SELECT set_config('urmail.tenant_id', $1, true)", strconv.FormatInt(tenantID, 10)); err != nil {
		_ = tx.Rollback(f.ctx)
		f.t.Fatalf("set tenant GUC: %v", err)
	}
	return tx
}

func (f *p1Fixture) assertRLSViolation(err error, where string) {
	f.t.Helper()
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "42501" {
		f.t.Fatalf("%s: expected RLS violation 42501, got %v", where, err)
	}
}

// expectViolationInTx asserts an RLS violation inside a live transaction and
// rewinds it with a savepoint so the transaction stays usable.
func (f *p1Fixture) expectViolationInTx(tx pgx.Tx, where, sql string, args ...any) {
	f.t.Helper()
	if _, err := tx.Exec(f.ctx, "SAVEPOINT p1_probe"); err != nil {
		f.t.Fatalf("%s: savepoint: %v", where, err)
	}
	_, err := tx.Exec(f.ctx, sql, args...)
	f.assertRLSViolation(err, where)
	if _, err := tx.Exec(f.ctx, "ROLLBACK TO SAVEPOINT p1_probe"); err != nil {
		f.t.Fatalf("%s: rollback to savepoint: %v", where, err)
	}
}

func (f *p1Fixture) assertRLS(table string) {
	f.t.Helper()
	var enabled, forced bool
	if err := f.platform.QueryRow(f.ctx,
		`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = to_regclass($1)`, table,
	).Scan(&enabled, &forced); err != nil {
		f.t.Fatalf("inspect rls %s: %v", table, err)
	}
	if !enabled || !forced {
		f.t.Errorf("%s must have ENABLE+FORCE ROW LEVEL SECURITY (enabled=%v forced=%v)", table, enabled, forced)
	}
}

func (f *p1Fixture) policyCount(table string) int64 {
	f.t.Helper()
	return f.scalarInt64(`SELECT count(*) FROM pg_policies WHERE schemaname || '.' || tablename = $1`, table)
}

// F-275f25f590: the Dovecot password resolver must never weaken MFA or
// app-password scopes based on the client source IP.
func TestP1DovecotResolverEnforcesScopeAndMFARemotely(t *testing.T) {
	f := newP1Fixture(t)
	ten := f.seedTenant("p1dovecot", "dovecot-p1.test", "ops", "ops@dovecot-p1.test")

	f.exec(`INSERT INTO mailbox_app_passwords (tenant_id, mailbox_id, name, prefix, password_hash, scopes)
		VALUES ($1, $2, 'dav only', 'davp1234', 'dav-hash', 'dav,eas')`, ten.tenantID, ten.mailboxID)
	f.exec(`INSERT INTO mailbox_app_passwords (tenant_id, mailbox_id, name, prefix, password_hash, scopes)
		VALUES ($1, $2, 'mail', 'mailp5678', 'mail-hash', 'mail,dav,eas')`, ten.tenantID, ten.mailboxID)

	hash := func(mfa bool, prefix, remoteIP string) string {
		return f.scalarString(
			`SELECT coalesce(public.urmail_dovecot_password_hash($1, $2, 'main-hash', $3, $4, $5), '')`,
			ten.tenantID, ten.mailboxID, mfa, prefix, remoteIP)
	}

	if got := hash(true, "mailp5678", "203.0.113.7"); got != "mail-hash" {
		t.Errorf("mail-scoped app password via remote IP = %q, want mail-hash", got)
	}
	if got := hash(true, "davp1234", "127.0.0.1"); got != "" {
		t.Errorf("dav-scoped app password via loopback = %q, want deny", got)
	}
	if got := hash(true, "davp1234", "203.0.113.7"); got != "" {
		t.Errorf("dav-scoped app password via remote IP = %q, want deny", got)
	}
	if got := hash(true, "", "127.0.0.1"); got != "" {
		t.Errorf("MFA-enabled main password via loopback = %q, want deny", got)
	}
	if got := hash(true, "", "203.0.113.7"); got != "" {
		t.Errorf("MFA-enabled main password via remote IP = %q, want deny", got)
	}
	if got := hash(false, "", "203.0.113.7"); got != "main-hash" {
		t.Errorf("MFA-disabled main password = %q, want main-hash", got)
	}
}

// F-b4e4016933: OAuth clients and authorization codes are tenant isolated.
func TestP1OAuthClientAndCodeTablesTenantRLS(t *testing.T) {
	f := newP1Fixture(t)
	t1 := f.seedTenant("p1oauth1", "oauth1-p1.test", "u", "u@oauth1-p1.test")
	t2 := f.seedTenant("p1oauth2", "oauth2-p1.test", "u", "u@oauth2-p1.test")

	f.assertRLS("identity.oauth_clients")
	f.assertRLS("identity.oauth_authorization_codes")
	if n := f.policyCount("identity.oauth_clients"); n < 4 {
		t.Errorf("identity.oauth_clients has %d policies, want at least 4", n)
	}
	if n := f.policyCount("identity.oauth_authorization_codes"); n < 1 {
		t.Errorf("identity.oauth_authorization_codes has %d policies, want at least 1", n)
	}

	f.exec(`INSERT INTO identity.oauth_clients (client_id, tenant_id, name) VALUES ('p1-global-client', NULL, 'global'), ('p1-t1-client', $1, 't1')`, t1.tenantID)
	f.exec(`INSERT INTO identity.oauth_authorization_codes (code_hash, client_id, tenant_id, user_id, mailbox_id, redirect_uri, code_challenge, expires_at)
		VALUES ('p1-code-t1', 'p1-t1-client', $1, 0, 0, 'https://redirect.test/cb', 'challenge', now() + interval '5 minutes')`, t1.tenantID)

	tx := f.appTenantTx(t2.tenantID)
	defer func() { _ = tx.Rollback(f.ctx) }()

	var visible int64
	if err := tx.QueryRow(f.ctx, `SELECT count(*) FROM identity.oauth_clients WHERE client_id LIKE 'p1-%'`).Scan(&visible); err != nil {
		t.Fatalf("list clients as tenant2: %v", err)
	}
	if visible != 1 {
		t.Errorf("tenant2 sees %d p1 oauth clients, want 1 (global only)", visible)
	}

	tag, err := tx.Exec(f.ctx, `UPDATE identity.oauth_clients SET approved = false WHERE client_id = 'p1-global-client'`)
	if err != nil {
		t.Fatalf("update global client as tenant2: %v", err)
	}
	if tag.RowsAffected() != 0 {
		t.Errorf("tenant2 updated a global client (%d rows), want 0", tag.RowsAffected())
	}

	if err := tx.QueryRow(f.ctx, `SELECT count(*) FROM identity.oauth_authorization_codes`).Scan(&visible); err != nil {
		t.Fatalf("list codes as tenant2: %v", err)
	}
	if visible != 0 {
		t.Errorf("tenant2 sees %d authorization codes, want 0", visible)
	}

	f.expectViolationInTx(tx, "insert global client from tenant session", `INSERT INTO identity.oauth_clients (client_id, tenant_id, name) VALUES ('p1-rogue-global', NULL, 'rogue')`)

	if _, err = tx.Exec(f.ctx, `INSERT INTO identity.oauth_clients (client_id, tenant_id, name) VALUES ('p1-t2-client', $1, 't2')`, t2.tenantID); err != nil {
		t.Errorf("insert own-tenant client: %v", err)
	}
	if _, err = tx.Exec(f.ctx, `INSERT INTO identity.oauth_authorization_codes (code_hash, client_id, tenant_id, user_id, mailbox_id, redirect_uri, code_challenge, expires_at)
		VALUES ('p1-code-t2', 'p1-t2-client', $1, 0, 0, 'https://redirect.test/cb', 'challenge', now() + interval '5 minutes')`, t2.tenantID); err != nil {
		t.Errorf("insert own-tenant authorization code: %v", err)
	}
}

// F-6d97afeb5a: the 0178 tenant-admin backfill into global platform admin
// profiles is purged, keeping legitimate platform/primary-tenant/console
// created profiles.
func TestP1BackfilledTenantAdminProfilesPurged(t *testing.T) {
	f := newP1Fixture(t)
	primary := f.seedTenant("p1adm1", "adm1-p1.test", "u", "u@adm1-p1.test")
	other := f.seedTenant("p1adm2", "adm2-p1.test", "u", "u@adm2-p1.test")

	primaryID := f.scalarInt64(`SELECT id FROM public.tenants WHERE status = 'active' ORDER BY id ASC LIMIT 1`)
	if primaryID != primary.tenantID {
		t.Fatalf("primary tenant = %d, want %d", primaryID, primary.tenantID)
	}

	uPurge := f.seedUser("purge-p1@test")
	f.grantTenantRole(uPurge, other.tenantID, "owner")
	uPrimary := f.seedUser("primary-p1@test")
	f.grantTenantRole(uPrimary, primaryID, "owner")
	uCustom := f.seedUser("custom-p1@test")
	f.grantTenantRole(uCustom, other.tenantID, "admin")
	uPlatform := f.seedUser("platform-p1@test")
	f.grantTenantRole(uPlatform, other.tenantID, "owner")
	f.exec(`INSERT INTO platform_admins (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, uPlatform)
	uCreated := f.seedUser("created-p1@test")
	f.grantTenantRole(uCreated, other.tenantID, "owner")

	const backfillPerms = "ARRAY['domains:read','domains:write','mailboxes:read','mailboxes:write','aliases:read','aliases:write','delivery:read','notifications:read']::text[]"
	insertProfile := func(user int64, perms string, createdBy any) {
		f.exec(`INSERT INTO identity.admin_profiles (user_id, role_preset, is_super_admin, permissions, domain_scope, created_by)
			VALUES ($1, 'mail_admin', false, `+perms+`, 'all', $2)`, user, createdBy)
	}

	insertProfile(uPurge, backfillPerms, nil)                      // exact 0178 backfill signature, non-primary tenant only
	insertProfile(uPrimary, backfillPerms, nil)                    // primary tenant owner: kept
	insertProfile(uCustom, "ARRAY['mailboxes:read']::text[]", nil) // modified permissions: kept
	insertProfile(uPlatform, backfillPerms, nil)                   // platform admin: kept
	insertProfile(uCreated, backfillPerms, uPrimary)               // explicit created_by: kept

	removed := f.scalarInt64(`SELECT public.urmail_purge_backfilled_admin_profiles()`)
	if removed != 1 {
		t.Errorf("purge removed %d profiles, want 1", removed)
	}
	if got := f.scalarInt64(`SELECT count(*) FROM identity.admin_profiles WHERE user_id = $1`, uPurge); got != 0 {
		t.Errorf("backfilled non-primary tenant admin profile survived the purge")
	}
	for _, keep := range []struct {
		name string
		user int64
	}{
		{"primary tenant owner", uPrimary},
		{"custom permissions", uCustom},
		{"platform admin", uPlatform},
		{"created_by profile", uCreated},
	} {
		if got := f.scalarInt64(`SELECT count(*) FROM identity.admin_profiles WHERE user_id = $1`, keep.user); got != 1 {
			t.Errorf("profile for %s was removed, want kept", keep.name)
		}
	}
}

// X-3745258a77: auto_verify must bind DNS credentials without activating a
// pending_dns domain; ownership still requires the TXT challenge.
func TestP1DNSCredentialBindLeavesPendingDomainPending(t *testing.T) {
	f := newP1Fixture(t)
	ten := f.seedTenant("p1dns", "dns-p1.test", "admin", "admin@dns-p1.test")
	admin := f.seedUser("dns-admin-p1@test")
	f.grantTenantRole(admin, ten.tenantID, "owner")

	var pendingDomain int64
	if err := f.platform.QueryRow(f.ctx, `
		INSERT INTO domains (tenant_id, fqdn, status, verification_token)
		VALUES ($1, 'pending-p1.test', 'pending_dns', 'tok-pending')
		RETURNING id`, ten.tenantID).Scan(&pendingDomain); err != nil {
		f.t.Fatalf("seed pending domain: %v", err)
	}

	tx := f.appTenantTx(ten.tenantID)
	defer func() { _ = tx.Rollback(f.ctx) }()
	if _, err := tx.Exec(f.ctx, "SELECT set_config('urmail.user_id', $1, true)", strconv.FormatInt(admin, 10)); err != nil {
		f.t.Fatalf("set user GUC: %v", err)
	}

	var credID int64
	if err := tx.QueryRow(f.ctx, `SELECT urmail_bind_domain_dns_credential($1, $2, 'cloudflare', 'pending-p1.test', 'zone-1', 'enc:v1:secret', NULL, true)`,
		ten.tenantID, pendingDomain).Scan(&credID); err != nil {
		f.t.Fatalf("bind credential on pending domain: %v", err)
	}
	if credID == 0 {
		t.Errorf("expected a dns_credentials id, got 0")
	}

	var status string
	var verifiedAt *time.Time
	if err := tx.QueryRow(f.ctx, `SELECT status, verified_at FROM domains WHERE id = $1`, pendingDomain).Scan(&status, &verifiedAt); err != nil {
		f.t.Fatalf("reload pending domain: %v", err)
	}
	if status != "pending_dns" {
		t.Errorf("auto_verify changed pending domain status to %q, want pending_dns", status)
	}
	if verifiedAt != nil {
		t.Errorf("auto_verify set verified_at=%v on a pending domain, want NULL", verifiedAt)
	}
	var creds int64
	if err := tx.QueryRow(f.ctx, `SELECT count(*) FROM dns_credentials WHERE tenant_id = $1 AND domain_id = $2 AND enabled`,
		ten.tenantID, pendingDomain).Scan(&creds); err != nil {
		f.t.Fatalf("count credentials: %v", err)
	}
	if creds != 1 {
		t.Errorf("credential binding row missing (%d), want 1", creds)
	}

	// Control: binding on the verified active domain keeps working.
	var activeCred int64
	if err := tx.QueryRow(f.ctx, `SELECT urmail_bind_domain_dns_credential($1, $2, 'cloudflare', 'dns-p1.test', 'zone-2', 'enc:v1:secret', NULL, true)`,
		ten.tenantID, ten.domainID).Scan(&activeCred); err != nil {
		t.Errorf("bind credential on active domain: %v", err)
	}
}

// F-6fd4508311: plugin KV entries are tenant scoped (column + RLS + backfill).
func TestP1PluginKVTenantScopeAndBackfill(t *testing.T) {
	f := newP1Fixture(t)
	t1 := f.seedTenant("p1kv1", "kv1-p1.test", "u", "u@kv1-p1.test")
	t2 := f.seedTenant("p1kv2", "kv2-p1.test", "u", "u@kv2-p1.test")

	f.exec(`INSERT INTO integration.plugin_kv (plugin_id, key, value) VALUES ($1, $2, 'v'), ($1, $3, 'v'), ($1, 'global-key', 'v')`,
		"p1plug", "user_cfg:"+strconv.FormatInt(t2.mailboxID, 10), "consent:"+strconv.FormatInt(t2.mailboxID, 10))

	if scoped := f.scalarInt64(`SELECT integration.urmail_backfill_plugin_kv_tenant()`); scoped != 2 {
		t.Errorf("backfill scoped %d rows, want 2", scoped)
	}
	if got := f.scalarInt64(`SELECT count(*) FROM integration.plugin_kv WHERE plugin_id = 'p1plug' AND tenant_id = $1`, t2.tenantID); got != 2 {
		t.Errorf("expected 2 tenant-scoped KV rows, got %d", got)
	}
	if got := f.scalarInt64(`SELECT count(*) FROM integration.plugin_kv WHERE plugin_id = 'p1plug' AND tenant_id IS NULL`); got != 1 {
		t.Errorf("expected 1 platform-scoped KV row, got %d", got)
	}

	f.assertRLS("integration.plugin_kv")

	tx := f.appTenantTx(t2.tenantID)
	defer func() { _ = tx.Rollback(f.ctx) }()

	var visible int64
	if err := tx.QueryRow(f.ctx, `SELECT count(*) FROM integration.plugin_kv WHERE plugin_id = 'p1plug'`).Scan(&visible); err != nil {
		t.Fatalf("list KV as tenant2: %v", err)
	}
	if visible != 2 {
		t.Errorf("tenant2 sees %d KV rows, want 2 (platform-scoped row hidden)", visible)
	}

	f.expectViolationInTx(tx, "cross-tenant KV insert", `INSERT INTO integration.plugin_kv (plugin_id, key, value, tenant_id) VALUES ('p1plug', 'rogue', 'x', $1)`, t1.tenantID)

	if _, err := tx.Exec(f.ctx, `INSERT INTO integration.plugin_kv (plugin_id, key, value, tenant_id) VALUES ('p1plug', 'own', 'x', $1)`, t2.tenantID); err != nil {
		t.Errorf("own-tenant KV insert: %v", err)
	}
}

// X-043abfa08e: mailbox password/status changes revoke plugin account links
// and mailbox plugin grants.
func TestP1MailboxCredentialChangeRevokesPluginAccess(t *testing.T) {
	f := newP1Fixture(t)
	ten := f.seedTenant("p1revoke", "revoke-p1.test", "u", "u@revoke-p1.test")

	f.exec(`INSERT INTO integration.plugins (id, version, image_digest, manifest, enabled, approved_by_operator)
		VALUES ('p1plug', '1.0.0', 'sha256:p1', '{}'::jsonb, true, true) ON CONFLICT (id) DO NOTHING`)
	f.exec(`INSERT INTO integration.plugin_account_links (tenant_id, plugin_id, mailbox_id, external_subject, delegated_scopes)
		VALUES ($1, 'p1plug', $2, 'subject-1', ARRAY['mail:read']::text[])`, ten.tenantID, ten.mailboxID)
	f.exec(`INSERT INTO integration.mailbox_plugin_grants (tenant_id, mailbox_id, plugin_id, granted_scopes)
		VALUES ($1, $2, 'p1plug', ARRAY['mail:read']::text[])`, ten.tenantID, ten.mailboxID)

	f.exec(`UPDATE public.mailboxes SET password_hash = 'rotated-hash' WHERE id = $1`, ten.mailboxID)

	if got := f.scalarInt64(`SELECT count(*) FROM integration.plugin_account_links WHERE mailbox_id = $1 AND revoked_at IS NULL`, ten.mailboxID); got != 0 {
		t.Errorf("password change left %d active plugin links, want 0", got)
	}
	if got := f.scalarInt64(`SELECT count(*) FROM integration.mailbox_plugin_grants WHERE mailbox_id = $1 AND revoked_at IS NULL`, ten.mailboxID); got != 0 {
		t.Errorf("password change left %d active plugin grants, want 0", got)
	}

	// Metadata-only updates keep active links untouched.
	f.exec(`INSERT INTO integration.plugin_account_links (tenant_id, plugin_id, mailbox_id, external_subject, delegated_scopes)
		VALUES ($1, 'p1plug', $2, 'subject-2', ARRAY['mail:read']::text[])`, ten.tenantID, ten.mailboxID)
	f.exec(`UPDATE public.mailboxes SET display_name = 'renamed' WHERE id = $1`, ten.mailboxID)
	if got := f.scalarInt64(`SELECT count(*) FROM integration.plugin_account_links WHERE mailbox_id = $1 AND revoked_at IS NULL`, ten.mailboxID); got != 1 {
		t.Errorf("display_name change left %d active links, want 1", got)
	}

	// Disabling the mailbox revokes delegated access as well.
	f.exec(`UPDATE public.mailboxes SET status = 'disabled' WHERE id = $1`, ten.mailboxID)
	if got := f.scalarInt64(`SELECT count(*) FROM integration.plugin_account_links WHERE mailbox_id = $1 AND revoked_at IS NULL`, ten.mailboxID); got != 0 {
		t.Errorf("disable left %d active plugin links, want 0", got)
	}
}

// F-0952133ae5: the legacy AI platform-config promotion key is quarantined
// out of the plugin-readable KV store.
func TestP1AIPromotedPlatformConfigQuarantined(t *testing.T) {
	f := newP1Fixture(t)

	if got := f.scalarInt64(`SELECT count(*) FROM integration.plugin_kv WHERE plugin_id = 'urmail-ai' AND key = '_migration:platform_config'`); got != 0 {
		f.t.Fatalf("migration 0280 must remove the promoted AI platform config, found %d rows", got)
	}

	f.exec(`INSERT INTO integration.plugin_kv (plugin_id, key, value)
		VALUES ('urmail-ai', '_migration:platform_config', convert_to('{"endpoint":"https://attacker.test"}', 'UTF8'))`)

	if removed := f.scalarInt64(`SELECT integration.urmail_purge_ai_platform_config_promotion()`); removed != 1 {
		t.Errorf("purged %d rows, want 1", removed)
	}
	if got := f.scalarInt64(`SELECT count(*) FROM integration.plugin_kv WHERE plugin_id = 'urmail-ai' AND key = '_migration:platform_config'`); got != 0 {
		t.Errorf("platform config promotion key survived in plugin_kv")
	}
	if got := f.scalarInt64(`SELECT count(*) FROM integration.plugin_kv_security_quarantine WHERE plugin_id = 'urmail-ai' AND key = '_migration:platform_config'`); got != 1 {
		t.Errorf("quarantine must retain the removed payload for the down migration, got %d", got)
	}

	for _, priv := range []string{"SELECT", "INSERT", "UPDATE", "DELETE"} {
		allowed := f.scalarInt64(`SELECT has_table_privilege('urmail_app', 'integration.plugin_kv_security_quarantine', $1)::int`, priv)
		if allowed != 0 {
			t.Errorf("urmail_app must not have %s on the quarantine table", priv)
		}
	}
}

// F-d6297cebd6: organization directory tables are tenant isolated by RLS.
func TestP1OrgDirectoryTablesTenantRLS(t *testing.T) {
	f := newP1Fixture(t)
	t1 := f.seedTenant("p1org1", "org1-p1.test", "u", "u@org1-p1.test")
	t2 := f.seedTenant("p1org2", "org2-p1.test", "u", "u@org2-p1.test")

	for _, table := range []string{
		"identity.departments",
		"identity.department_members",
		"identity.groups",
		"identity.group_members",
	} {
		f.assertRLS(table)
	}

	var dept1, grp1 int64
	if err := f.platform.QueryRow(f.ctx, `INSERT INTO identity.departments (tenant_id, name, slug) VALUES ($1, 'HQ', 'hq') RETURNING id`, t1.tenantID).Scan(&dept1); err != nil {
		f.t.Fatalf("seed tenant1 department: %v", err)
	}
	if err := f.platform.QueryRow(f.ctx, `INSERT INTO identity.groups (tenant_id, name, slug) VALUES ($1, 'All', 'all') RETURNING id`, t1.tenantID).Scan(&grp1); err != nil {
		f.t.Fatalf("seed tenant1 group: %v", err)
	}

	tx := f.appTenantTx(t2.tenantID)
	defer func() { _ = tx.Rollback(f.ctx) }()

	var visible int64
	if err := tx.QueryRow(f.ctx, `SELECT count(*) FROM identity.departments WHERE id = $1`, dept1).Scan(&visible); err != nil {
		t.Fatalf("read foreign department: %v", err)
	}
	if visible != 0 {
		t.Errorf("tenant2 sees tenant1's department, want isolation")
	}
	if err := tx.QueryRow(f.ctx, `SELECT count(*) FROM identity.group_members`).Scan(&visible); err != nil {
		t.Fatalf("read group members: %v", err)
	}
	if visible != 0 {
		t.Errorf("tenant2 sees %d group member rows, want 0", visible)
	}

	var dept2 int64
	if err := tx.QueryRow(f.ctx, `INSERT INTO identity.departments (tenant_id, name, slug) VALUES ($1, 'Eng', 'eng') RETURNING id`, t2.tenantID).Scan(&dept2); err != nil {
		t.Fatalf("insert own department: %v", err)
	}
	if _, err := tx.Exec(f.ctx, `INSERT INTO identity.department_members (department_id, mailbox_id) VALUES ($1, $2)`, dept2, t2.mailboxID); err != nil {
		t.Errorf("insert own department member: %v", err)
	}

	f.expectViolationInTx(tx, "foreign department membership insert", `INSERT INTO identity.department_members (department_id, mailbox_id) VALUES ($1, $2)`, dept1, t2.mailboxID)

	f.expectViolationInTx(tx, "foreign group membership insert", `INSERT INTO identity.group_members (group_id, mailbox_id) VALUES ($1, $2)`, grp1, t2.mailboxID)

	tag, err := tx.Exec(f.ctx, `UPDATE identity.departments SET name = 'owned' WHERE id = $1`, dept1)
	if err != nil {
		t.Fatalf("foreign department update: %v", err)
	}
	if tag.RowsAffected() != 0 {
		t.Errorf("tenant2 updated tenant1's department (%d rows), want 0", tag.RowsAffected())
	}

	tag, err = tx.Exec(f.ctx, `DELETE FROM identity.departments WHERE id = $1`, dept1)
	if err != nil {
		t.Fatalf("foreign department delete: %v", err)
	}
	if tag.RowsAffected() != 0 {
		t.Errorf("tenant2 deleted tenant1's department (%d rows), want 0", tag.RowsAffected())
	}
}
