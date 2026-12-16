package oauth

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bushixiucai/urmail/internal/testdb"
)

// oauthPGFixture holds the row ids created for one PostgreSQL fixture.
type oauthPGFixture struct {
	pool             *pgxpool.Pool
	store            *PGStore
	tenantID         int64
	domainID         int64
	mailboxID        int64
	accountProfileID int64
	userID           int64
}

func newOAuthPGFixture(t *testing.T) *oauthPGFixture {
	t.Helper()
	ctx := context.Background()
	dsn := testdb.New(t)
	// Migrate only to the latest committed migration. Later migration files
	// may exist untracked in a working tree; fixtures must not depend on them.
	testdb.MigrateTo(t, dsn, 273)
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("open fixture pool: %v", err)
	}
	t.Cleanup(pool.Close)

	f := &oauthPGFixture{pool: pool, store: NewPGStore(pool)}
	mustExec := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatalf("fixture %s: %v", sql, err)
		}
		return id
	}
	f.tenantID = mustExec(
		`WITH b AS (INSERT INTO brands (slug, name) VALUES ('oauth-fix', 'OAuth Fixture') RETURNING id)
		 INSERT INTO tenants (brand_id, name, slug, status) SELECT b.id, 'OAuth Fixture Tenant', 'oauth-fix-tenant', 'active' FROM b RETURNING id`)
	f.domainID = mustExec(
		`INSERT INTO domains (tenant_id, fqdn, mode, status, verification_token, verified_at)
		 VALUES ($1, 'oauth-fix.example', 'managed', 'active', 'tok', now()) RETURNING id`, f.tenantID)
	f.mailboxID = mustExec(
		`INSERT INTO mailboxes (tenant_id, domain_id, local_part, address, password_hash, status)
		 VALUES ($1, $2, 'oauthbox', 'oauthbox@oauth-fix.example', 'x', 'active') RETURNING id`, f.tenantID, f.domainID)
	f.userID = mustExec(
		`INSERT INTO users (email, password_hash, status)
		 VALUES ('oauth-admin@oauth-fix.example', 'x', 'active') RETURNING id`)
	mustExec(
		`INSERT INTO identity.admin_profiles (user_id, role_preset, is_super_admin, permissions, domain_scope)
		 VALUES ($1, 'mail_admin', false, '{domains:read}', 'selected') RETURNING user_id`, f.userID)
	mustExec(
		`INSERT INTO identity.admin_domain_scopes (user_id, domain_id) VALUES ($1, $2) RETURNING user_id`, f.userID, f.domainID)
	f.accountProfileID = mustExec(
		`INSERT INTO mailbox.account_profiles (tenant_id, primary_mailbox_id, email_identifier, status)
		 VALUES ($1, $2, 'oauthbox@oauth-fix.example', 'active') RETURNING id`, f.tenantID, f.mailboxID)
	return f
}

func (f *oauthPGFixture) setMailboxStatus(t *testing.T, status string) {
	t.Helper()
	if _, err := f.pool.Exec(context.Background(),
		`UPDATE public.mailboxes SET status = $2 WHERE id = $1`, f.mailboxID, status); err != nil {
		t.Fatalf("set mailbox status: %v", err)
	}
}

func (f *oauthPGFixture) setAccountProfileStatus(t *testing.T, status string) {
	t.Helper()
	if _, err := f.pool.Exec(context.Background(),
		`UPDATE mailbox.account_profiles SET status = $2 WHERE id = $1`, f.accountProfileID, status); err != nil {
		t.Fatalf("set account profile status: %v", err)
	}
}

func (f *oauthPGFixture) setUserStatus(t *testing.T, status string) {
	t.Helper()
	if _, err := f.pool.Exec(context.Background(),
		`UPDATE public.users SET status = $2 WHERE id = $1`, f.userID, status); err != nil {
		t.Fatalf("set user status: %v", err)
	}
}

func (f *oauthPGFixture) setAdminPermissions(t *testing.T, perms []string, isSuper bool) {
	t.Helper()
	if _, err := f.pool.Exec(context.Background(),
		`UPDATE identity.admin_profiles SET permissions = $2, is_super_admin = $3 WHERE user_id = $1`,
		f.userID, perms, isSuper); err != nil {
		t.Fatalf("set admin permissions: %v", err)
	}
}

// TestPGMailboxSubjectLiveStatus covers X-251382549e: tokens issued for a
// mailbox subject must stop verifying once the mailbox or its account
// profile is disabled, and the refresh token must stop rotating.
func TestPGMailboxSubjectLiveStatus(t *testing.T) {
	f := newOAuthPGFixture(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	svc, err := NewService(f.store, "pg-pepper-1234", WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	client, err := f.store.CreateClient(ctx, &ClientRecord{
		ClientID:      "cli-pg-mailbox",
		TenantID:      &f.tenantID,
		GrantTypes:    []string{GrantAuthorizationCode, GrantRefreshToken},
		RedirectURIs:  []string{"https://app.example.com/cb"},
		Approved:      true,
		AllowedScopes: []string{"mail:read", "offline_access"},
		TrustTier:     TrustTierApproved,
	})
	if err != nil {
		t.Fatalf("CreateClient: %v", err)
	}

	pair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:         client.ClientID,
		TenantID:         f.tenantID,
		SubType:          SubTypeMailbox,
		MailboxID:        f.mailboxID,
		AccountProfileID: f.accountProfileID,
		Scopes:           []string{"mail:read", "offline_access"},
		WithRefresh:      true,
	})
	if err != nil {
		t.Fatalf("issueTokenPair: %v", err)
	}
	// An account_profile_id-only token (no mailbox_id column) must also be
	// rejected when its primary mailbox is disabled, since disabling a mailbox
	// does not rewrite mailbox.account_profiles.status.
	profileOnlyPair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:         client.ClientID,
		TenantID:         f.tenantID,
		SubType:          SubTypeMailbox,
		AccountProfileID: f.accountProfileID,
		Scopes:           []string{"mail:read", "offline_access"},
		WithRefresh:      true,
	})
	if err != nil {
		t.Fatalf("issueTokenPair profile-only: %v", err)
	}

	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); err != nil {
		t.Fatalf("VerifyAccessToken while active: %v", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, profileOnlyPair.AccessToken); err != nil {
		t.Fatalf("VerifyAccessToken profile-only while active: %v", err)
	}

	f.setMailboxStatus(t, "disabled")
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("disabled mailbox VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, profileOnlyPair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("profile-only token with disabled primary mailbox VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := svc.RefreshToken(ctx, RefreshTokenRequest{ClientID: client.ClientID, RefreshToken: profileOnlyPair.RefreshToken}); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("profile-only token with disabled primary mailbox RefreshToken = %v, want ErrInvalidGrant", err)
	}
	if _, err := svc.RefreshToken(ctx, RefreshTokenRequest{ClientID: client.ClientID, RefreshToken: pair.RefreshToken}); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("disabled mailbox RefreshToken = %v, want ErrInvalidGrant", err)
	}

	f.setMailboxStatus(t, "active")
	f.setAccountProfileStatus(t, "disabled")
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("disabled profile VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, profileOnlyPair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("profile-only token with disabled profile VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}

	f.setAccountProfileStatus(t, "active")
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); err != nil {
		t.Fatalf("VerifyAccessToken after re-enable: %v", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, profileOnlyPair.AccessToken); err != nil {
		t.Fatalf("profile-only VerifyAccessToken after re-enable: %v", err)
	}

	// A token from a different tenant must not resolve to this tenant's mailbox.
	active, err := f.store.ResolveMailboxSubjectStatus(ctx, f.tenantID+1000, f.mailboxID, 0)
	if err != nil {
		t.Fatalf("ResolveMailboxSubjectStatus wrong tenant: %v", err)
	}
	if active {
		t.Fatal("cross-tenant subject must not resolve active")
	}
	active, err = f.store.ResolveMailboxSubjectStatus(ctx, f.tenantID, 0, 0)
	if err != nil {
		t.Fatalf("ResolveMailboxSubjectStatus subjectless: %v", err)
	}
	if active {
		t.Fatal("subjectless lookup must not resolve active")
	}
}

// TestPGAdminLiveRBAC covers F-a2c8e941c4: admin-subject tokens must
// re-resolve live RBAC on every verify and refresh.
func TestPGAdminLiveRBAC(t *testing.T) {
	f := newOAuthPGFixture(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	svc, err := NewService(f.store, "pg-pepper-1234", WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	// Resolver snapshot while active and scoped.
	snap, err := f.store.ResolveAdminProfile(ctx, f.userID)
	if err != nil {
		t.Fatalf("ResolveAdminProfile: %v", err)
	}
	if !snap.Active || snap.IsSuperAdmin || snap.DomainScope != "selected" || len(snap.AllowedDomainIDs) != 1 || snap.AllowedDomainIDs[0] != f.domainID {
		t.Fatalf("unexpected admin snapshot: %+v", snap)
	}
	if len(snap.Permissions) != 1 || snap.Permissions[0] != "domains:read" {
		t.Fatalf("unexpected admin permissions: %v", snap.Permissions)
	}

	client, err := f.store.CreateClient(ctx, &ClientRecord{
		ClientID:      "cli-pg-admin",
		TenantID:      &f.tenantID,
		GrantTypes:    []string{GrantAuthorizationCode, GrantRefreshToken},
		RedirectURIs:  []string{"https://app.example.com/cb"},
		Approved:      true,
		AllowedScopes: []string{"domains:read", "domains:write"},
		TrustTier:     TrustTierApproved,
	})
	if err != nil {
		t.Fatalf("CreateClient: %v", err)
	}

	pair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:     client.ClientID,
		TenantID:     f.tenantID,
		SubType:      SubTypeAdmin,
		UserID:       f.userID,
		IsSuperAdmin: true,
		DomainScope:  "all",
		Scopes:       []string{"domains:read", "domains:write"},
		WithRefresh:  true,
	})
	if err != nil {
		t.Fatalf("issueTokenPair: %v", err)
	}

	// Live verify downgrades the stale super-admin grant to the profile's RBAC.
	info, err := svc.VerifyAccessToken(ctx, pair.AccessToken)
	if err != nil {
		t.Fatalf("VerifyAccessToken: %v", err)
	}
	if info.IsSuperAdmin || info.DomainScope != "selected" || len(info.Scopes) != 1 || info.Scopes[0] != "domains:read" {
		t.Fatalf("expected live RBAC downgrade, got %+v", info)
	}

	// Demotion to zero effective permissions must cut API access.
	f.setAdminPermissions(t, []string{}, false)
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("demoted admin VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := svc.RefreshToken(ctx, RefreshTokenRequest{ClientID: client.ClientID, RefreshToken: pair.RefreshToken}); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("demoted admin RefreshToken = %v, want ErrInvalidGrant", err)
	}

	f.setAdminPermissions(t, []string{"domains:read"}, false)
	f.setUserStatus(t, "disabled")
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("disabled admin user VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	f.setUserStatus(t, "active")
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); err != nil {
		t.Fatalf("re-enabled admin VerifyAccessToken: %v", err)
	}

	if _, err := f.pool.Exec(ctx, `DELETE FROM identity.admin_profiles WHERE user_id = $1`, f.userID); err != nil {
		t.Fatalf("delete admin profile: %v", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("removed admin VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	snap, err = f.store.ResolveAdminProfile(ctx, f.userID+99999)
	if err != nil {
		t.Fatalf("ResolveAdminProfile missing user: %v", err)
	}
	if snap.Active {
		t.Fatal("missing user must not resolve active")
	}
}

// TestPGRevokeUserAuthorizationForSubject covers X-251d72c52f: revoking a
// mailbox authorization must revoke the NULL-user_id tokens, pending codes
// and authorized device codes for that subject, and must keep admin
// (user_id) revocation working through the same entry point.
func TestPGRevokeUserAuthorizationForSubject(t *testing.T) {
	f := newOAuthPGFixture(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	pepper := "pg-pepper-1234"
	svc, err := NewService(f.store, pepper, WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	client, err := f.store.CreateClient(ctx, &ClientRecord{
		ClientID:      "cli-pg-revoke",
		TenantID:      &f.tenantID,
		GrantTypes:    []string{GrantAuthorizationCode, GrantRefreshToken, GrantDeviceCode},
		RedirectURIs:  []string{"https://app.example.com/cb"},
		Approved:      true,
		AllowedScopes: []string{"mail:read", "offline_access"},
		TrustTier:     TrustTierApproved,
	})
	if err != nil {
		t.Fatalf("CreateClient: %v", err)
	}
	clientID := client.ClientID

	pair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:         clientID,
		TenantID:         f.tenantID,
		SubType:          SubTypeMailbox,
		MailboxID:        f.mailboxID,
		AccountProfileID: f.accountProfileID,
		Scopes:           []string{"mail:read", "offline_access"},
		WithRefresh:      true,
	})
	if err != nil {
		t.Fatalf("issueTokenPair: %v", err)
	}

	verifier := "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	auth, err := svc.Authorize(ctx, AuthorizeRequest{
		ClientID:            clientID,
		TenantID:            f.tenantID,
		SubType:             SubTypeMailbox,
		MailboxID:           f.mailboxID,
		AccountProfileID:    f.accountProfileID,
		RedirectURI:         "https://app.example.com/cb",
		Scopes:              []string{"mail:read"},
		CodeChallenge:       s256Challenge(verifier),
		CodeChallengeMethod: CodeChallengeMethodS256,
	})
	if err != nil {
		t.Fatalf("Authorize pending code: %v", err)
	}
	codeHash := hashValue(auth.Code, pepper)

	deviceHash := hashValue("pg-device-code-1", pepper)
	if err := f.store.CreateDeviceCode(ctx, &DeviceCodeRecord{
		DeviceCodeHash:   deviceHash,
		UserCode:         "PGTZ-2026",
		ClientID:         clientID,
		SubType:          SubTypeMailbox,
		Scopes:           []string{"mail:read"},
		Status:           DeviceStatusAuthorized,
		TenantID:         f.tenantID,
		MailboxID:        f.mailboxID,
		AccountProfileID: f.accountProfileID,
		ExpiresAt:        now.Add(10 * time.Minute),
		IntervalSeconds:  5,
		CreatedAt:        now,
	}); err != nil {
		t.Fatalf("CreateDeviceCode: %v", err)
	}

	// Regression guard: the legacy user_id-only revocation cannot revoke the
	// NULL-user_id mailbox tokens (the audited silent no-op).
	if err := svc.RevokeUserAuthorization(ctx, f.tenantID, 0, clientID); err != nil {
		t.Fatalf("legacy RevokeUserAuthorization: %v", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); err != nil {
		t.Fatalf("legacy revocation must not have touched mailbox tokens: %v", err)
	}

	if err := svc.RevokeUserAuthorizationForSubject(ctx, f.tenantID, SubTypeMailbox, 0, f.mailboxID, f.accountProfileID, clientID); err != nil {
		t.Fatalf("RevokeUserAuthorizationForSubject: %v", err)
	}

	if _, err := svc.VerifyAccessToken(ctx, pair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("revoked mailbox VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := svc.RefreshToken(ctx, RefreshTokenRequest{ClientID: clientID, RefreshToken: pair.RefreshToken}); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("revoked mailbox RefreshToken = %v, want ErrTokenRevoked", err)
	}
	if _, err := f.store.ConsumeAuthCode(ctx, codeHash, now.Add(time.Minute)); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("pending code after revoke = %v, want ErrInvalidGrant", err)
	}
	var deviceStatus string
	if err := f.pool.QueryRow(ctx,
		`SELECT status FROM identity.oauth_device_codes WHERE device_code_hash = $1`, deviceHash).Scan(&deviceStatus); err != nil {
		t.Fatalf("load device code: %v", err)
	}
	if deviceStatus != DeviceStatusExpired {
		t.Fatalf("authorized device code status = %q, want expired", deviceStatus)
	}

	// Admin-subject revocation keeps working through the same entry point.
	adminPair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:     clientID,
		TenantID:     f.tenantID,
		SubType:      SubTypeAdmin,
		UserID:       f.userID,
		IsSuperAdmin: false,
		DomainScope:  "selected",
		Scopes:       []string{"domains:read"},
		WithRefresh:  true,
	})
	if err != nil {
		t.Fatalf("issue admin token pair: %v", err)
	}
	if err := svc.RevokeUserAuthorizationForSubject(ctx, f.tenantID, SubTypeAdmin, f.userID, 0, 0, clientID); err != nil {
		t.Fatalf("admin subject revoke: %v", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, adminPair.AccessToken); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("revoked admin VerifyAccessToken = %v, want ErrTokenRevoked", err)
	}
	// The mailbox subject's tokens stay revoked; an unrelated client is untouched.
	otherPair, err := svc.issueTokenPair(ctx, tokenIssueParams{
		ClientID:         clientID,
		TenantID:         f.tenantID,
		SubType:          SubTypeMailbox,
		AccountProfileID: f.accountProfileID,
		Scopes:           []string{"mail:read"},
	})
	if err != nil {
		t.Fatalf("issue other client pair: %v", err)
	}
	if err := svc.RevokeUserAuthorizationForSubject(ctx, f.tenantID, SubTypeMailbox, 0, 0, f.accountProfileID, "cli-not-this-client"); err != nil {
		t.Fatalf("revoke other client: %v", err)
	}
	if _, err := svc.VerifyAccessToken(ctx, otherPair.AccessToken); err != nil {
		t.Fatalf("other client token must stay valid: %v", err)
	}
}
