package gateway

import (
	"context"
	"slices"
	"testing"

	"github.com/bushixiucai/urmail/internal/testdb"
)

// TestPGLiveAdminScopeHelper exercises the real SQL used to reload an API-key
// owner's live RBAC state (X-28d0451b2f / X-0ee7fbe6e8): permissions and
// super-admin flag must reflect the current admin_profiles row, selected domain
// scopes must be loaded, and a disabled/removed admin must fail closed.
func TestPGLiveAdminScopeHelper(t *testing.T) {
	ctx := context.Background()
	platform, _ := testdb.OpenMigrated(t)
	var brand int64
	if err := platform.QueryRow(ctx, "INSERT INTO brands(slug,name) VALUES('p1-openapi-live','P1 OpenAPI Live') RETURNING id").Scan(&brand); err != nil {
		t.Fatal(err)
	}
	var tenantID int64
	if err := platform.QueryRow(ctx, "INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'P1 OpenAPI Tenant','p1-openapi-live-t','active') RETURNING id", brand).Scan(&tenantID); err != nil {
		t.Fatal(err)
	}
	var userID int64
	if err := platform.QueryRow(ctx, "INSERT INTO public.users(email,password_hash) VALUES('p1-openapi-live@p1-openapi.test','p1-fixture-hash') RETURNING id").Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if _, err := platform.Exec(ctx, `INSERT INTO identity.admin_profiles(user_id, role_preset, is_super_admin, permissions, domain_scope) VALUES($1,'custom',false,ARRAY['domains:read','mailboxes:write']::text[],'all')`, userID); err != nil {
		t.Fatal(err)
	}

	isSuper, domainScope, allowed, permissions, err := loadLiveAdminScope(ctx, platform.Pool, userID)
	if err != nil {
		t.Fatalf("loadLiveAdminScope active admin: %v", err)
	}
	if isSuper || domainScope != "all" || len(allowed) != 0 {
		t.Fatalf("unexpected active admin scope: super=%v scope=%q allowed=%v", isSuper, domainScope, allowed)
	}
	if !slices.Contains(permissions, "domains:read") || !slices.Contains(permissions, "mailboxes:write") || len(permissions) != 2 {
		t.Fatalf("unexpected live permissions: %v", permissions)
	}

	// Selected domain scope and super-admin promotion are both re-read live.
	var domainID int64
	if err := platform.QueryRow(ctx, "INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES($1,'p1-openapi-live.test','active','p1-tok',now()) RETURNING id", tenantID).Scan(&domainID); err != nil {
		t.Fatal(err)
	}
	if _, err := platform.Exec(ctx, `UPDATE identity.admin_profiles SET is_super_admin = true, role_preset='super_admin', permissions='{}'::text[], domain_scope='selected' WHERE user_id=$1`, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := platform.Exec(ctx, "INSERT INTO identity.admin_domain_scopes(user_id,domain_id) VALUES($1,$2)", userID, domainID); err != nil {
		t.Fatal(err)
	}
	isSuper, domainScope, allowed, permissions, err = loadLiveAdminScope(ctx, platform.Pool, userID)
	if err != nil {
		t.Fatalf("loadLiveAdminScope selected super admin: %v", err)
	}
	if !isSuper || domainScope != "selected" || len(allowed) != 1 || allowed[0] != domainID {
		t.Fatalf("unexpected selected super admin scope: super=%v scope=%q allowed=%v", isSuper, domainScope, allowed)
	}
	if len(permissions) != 0 {
		t.Fatalf("unexpected permissions for super admin: %v", permissions)
	}

	// A suspended user or a deleted admin profile must fail closed.
	if _, err := platform.Exec(ctx, "UPDATE public.users SET status='disabled' WHERE id=$1", userID); err != nil {
		t.Fatal(err)
	}
	if _, _, _, _, err := loadLiveAdminScope(ctx, platform.Pool, userID); err == nil {
		t.Fatal("disabled admin profile owner resolved without error")
	}
	if _, err := platform.Exec(ctx, "UPDATE public.users SET status='active' WHERE id=$1", userID); err != nil {
		t.Fatal(err)
	}
	if _, err := platform.Exec(ctx, "DELETE FROM identity.admin_profiles WHERE user_id=$1", userID); err != nil {
		t.Fatal(err)
	}
	if _, _, _, _, err := loadLiveAdminScope(ctx, platform.Pool, userID); err == nil {
		t.Fatal("deleted admin profile resolved without error")
	}
}

// TestPGLivePATSubjectActiveHelper exercises the real SQL used to reject PATs
// for disabled/deleted mailboxes and disabled users (X-1dad6fab7d).
func TestPGLivePATSubjectActiveHelper(t *testing.T) {
	ctx := context.Background()
	platform, _ := testdb.OpenMigrated(t)
	var brand int64
	if err := platform.QueryRow(ctx, "INSERT INTO brands(slug,name) VALUES('p1-openapi-pat','P1 OpenAPI PAT') RETURNING id").Scan(&brand); err != nil {
		t.Fatal(err)
	}
	var tenantID int64
	if err := platform.QueryRow(ctx, "INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'P1 OpenAPI PAT Tenant','p1-openapi-pat-t','active') RETURNING id", brand).Scan(&tenantID); err != nil {
		t.Fatal(err)
	}
	var domainID int64
	if err := platform.QueryRow(ctx, "INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES($1,'p1-openapi-pat.test','active','p1-tok',now()) RETURNING id", tenantID).Scan(&domainID); err != nil {
		t.Fatal(err)
	}
	var userID int64
	if err := platform.QueryRow(ctx, "INSERT INTO public.users(email,password_hash) VALUES('p1-openapi-pat@p1-openapi.test','p1-fixture-hash') RETURNING id").Scan(&userID); err != nil {
		t.Fatal(err)
	}
	var mailboxID int64
	if err := platform.QueryRow(ctx, `INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,quota_bytes,status,user_id) VALUES($1,$2,'owner','owner@p1-openapi-pat.test','p1-mailbox-hash',1024,'active',$3) RETURNING id`, tenantID, domainID, userID).Scan(&mailboxID); err != nil {
		t.Fatal(err)
	}

	active, err := loadPATSubjectActive(ctx, platform.Pool, tenantID, mailboxID, userID)
	if err != nil || !active {
		t.Fatalf("active PAT subject: active=%v err=%v", active, err)
	}

	for _, status := range []string{"disabled", "deleted"} {
		if _, err := platform.Exec(ctx, "UPDATE mailboxes SET status=$2 WHERE id=$1", mailboxID, status); err != nil {
			t.Fatal(err)
		}
		if active, err := loadPATSubjectActive(ctx, platform.Pool, tenantID, mailboxID, userID); err != nil || active {
			t.Fatalf("mailbox status %q: active=%v err=%v, want inactive", status, active, err)
		}
	}

	if _, err := platform.Exec(ctx, "UPDATE mailboxes SET status='active' WHERE id=$1", mailboxID); err != nil {
		t.Fatal(err)
	}
	if _, err := platform.Exec(ctx, "UPDATE public.users SET status='disabled' WHERE id=$1", userID); err != nil {
		t.Fatal(err)
	}
	if active, err := loadPATSubjectActive(ctx, platform.Pool, tenantID, mailboxID, userID); err != nil || active {
		t.Fatalf("disabled user PAT subject: active=%v err=%v, want inactive", active, err)
	}

	if _, err := platform.Exec(ctx, "UPDATE public.users SET status='active' WHERE id=$1", userID); err != nil {
		t.Fatal(err)
	}
	// A missing creator user row (legacy mailbox PATs recorded with a fallback
	// user id) must not by itself invalidate an active mailbox.
	if active, err := loadPATSubjectActive(ctx, platform.Pool, tenantID, mailboxID, 999999); err != nil || !active {
		t.Fatalf("missing creator user: active=%v err=%v, want active", active, err)
	}
	// A disabled user bound to the mailbox also stops access, even when the
	// PAT's recorded creator is a different active user.
	var boundUserID int64
	if err := platform.QueryRow(ctx, "INSERT INTO public.users(email,password_hash) VALUES('p1-bound@p1-openapi.test','p1-fixture-hash') RETURNING id").Scan(&boundUserID); err != nil {
		t.Fatal(err)
	}
	if _, err := platform.Exec(ctx, "UPDATE mailboxes SET user_id=$2 WHERE id=$1", mailboxID, boundUserID); err != nil {
		t.Fatal(err)
	}
	if active, err := loadPATSubjectActive(ctx, platform.Pool, tenantID, mailboxID, userID); err != nil || !active {
		t.Fatalf("active bound mailbox user: active=%v err=%v, want active", active, err)
	}
	if _, err := platform.Exec(ctx, "UPDATE public.users SET status='disabled' WHERE id=$1", boundUserID); err != nil {
		t.Fatal(err)
	}
	if active, err := loadPATSubjectActive(ctx, platform.Pool, tenantID, mailboxID, userID); err != nil || active {
		t.Fatalf("disabled mailbox-bound user: active=%v err=%v, want inactive", active, err)
	}
	// Wrong tenant binding for the same mailbox id must not resolve.
	if active, err := loadPATSubjectActive(ctx, platform.Pool, tenantID+1, mailboxID, userID); err != nil || active {
		t.Fatalf("cross-tenant PAT subject: active=%v err=%v, want inactive", active, err)
	}
}
