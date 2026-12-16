package org

import (
	"context"
	"errors"
	"testing"

	"github.com/bushixiucai/urmail/internal/testdb"
)

func TestOrgPGStoreTenantScopingIntegration(t *testing.T) {
	ctx := context.Background()
	platform, _ := testdb.OpenMigrated(t)

	scalar := func(query string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := platform.QueryRow(ctx, query, args...).Scan(&id); err != nil {
			t.Fatalf("scalar %q: %v", query, err)
		}
		return id
	}
	brand := scalar("INSERT INTO brands(slug,name) VALUES('org-tenant-iso','Org Tenant Isolation') RETURNING id")
	tenantA := scalar("INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'Org A','org-a','active') RETURNING id", brand)
	tenantB := scalar("INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'Org B','org-b','active') RETURNING id", brand)
	domainA := scalar("INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES($1,'a.org.test','active','x',now()) RETURNING id", tenantA)
	domainB := scalar("INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES($1,'b.org.test','active','x',now()) RETURNING id", tenantB)
	mailboxA := scalar("INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash) VALUES($1,$2,'alice','alice@a.org.test','x') RETURNING id", tenantA, domainA)
	mailboxB := scalar("INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash) VALUES($1,$2,'bob','bob@b.org.test','x') RETURNING id", tenantB, domainB)
	svc, err := NewService(NewPGStore(platform.Pool))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	deptA, err := svc.CreateDepartment(ctx, tenantA, CreateDepartmentInput{Name: "Engineering A", TenantID: tenantB})
	if err != nil {
		t.Fatalf("create dept A: %v", err)
	}
	if deptA.TenantID != tenantA {
		t.Fatalf("create dept A trusted body tenant: %d", deptA.TenantID)
	}
	deptB, err := svc.CreateDepartment(ctx, tenantB, CreateDepartmentInput{Name: "Engineering B"})
	if err != nil {
		t.Fatalf("create dept B: %v", err)
	}
	grpA, err := svc.CreateGroup(ctx, tenantA, CreateGroupInput{Name: "Group A", TenantID: tenantB})
	if err != nil {
		t.Fatalf("create group A: %v", err)
	}
	if grpA.TenantID != tenantA {
		t.Fatalf("create group A trusted body tenant: %d", grpA.TenantID)
	}
	grpB, err := svc.CreateGroup(ctx, tenantB, CreateGroupInput{Name: "Group B"})
	if err != nil {
		t.Fatalf("create group B: %v", err)
	}
	if _, err := svc.AssignDepartmentMember(ctx, tenantA, AssignDepartmentMemberInput{DepartmentID: deptA.ID, MailboxID: mailboxA}); err != nil {
		t.Fatalf("assign own dept member: %v", err)
	}
	if _, err := svc.AddGroupMember(ctx, tenantA, AddGroupMemberInput{GroupID: grpA.ID, MailboxID: mailboxA}); err != nil {
		t.Fatalf("add own group member: %v", err)
	}

	// Cross-tenant department reads and mutations fail closed.
	renamed := "Hijacked"
	if _, err := svc.GetDepartment(ctx, tenantB, deptA.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant GetDepartment = %v, want ErrNotFound", err)
	}
	if _, err := svc.UpdateDepartment(ctx, tenantB, deptA.ID, UpdateDepartmentInput{Name: &renamed}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant UpdateDepartment = %v, want ErrNotFound", err)
	}
	if err := svc.DeleteDepartment(ctx, tenantB, deptA.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant DeleteDepartment = %v, want ErrNotFound", err)
	}
	if _, err := svc.ListDepartmentMembers(ctx, tenantB, deptA.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant ListDepartmentMembers = %v, want ErrNotFound", err)
	}
	if _, err := svc.AssignDepartmentMember(ctx, tenantB, AssignDepartmentMemberInput{DepartmentID: deptA.ID, MailboxID: mailboxB}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant dept assign = %v, want ErrNotFound", err)
	}
	if _, err := svc.AssignDepartmentMember(ctx, tenantB, AssignDepartmentMemberInput{DepartmentID: deptB.ID, MailboxID: mailboxA}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant mailbox dept assign = %v, want ErrNotFound", err)
	}
	if err := svc.RemoveDepartmentMember(ctx, tenantB, deptA.ID, mailboxA); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant RemoveDepartmentMember = %v, want ErrNotFound", err)
	}

	// Cross-tenant group reads and mutations fail closed.
	if _, err := svc.GetGroup(ctx, tenantB, grpA.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant GetGroup = %v, want ErrNotFound", err)
	}
	if _, err := svc.UpdateGroup(ctx, tenantB, grpA.ID, UpdateGroupInput{Name: &renamed}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant UpdateGroup = %v, want ErrNotFound", err)
	}
	if err := svc.DeleteGroup(ctx, tenantB, grpA.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant DeleteGroup = %v, want ErrNotFound", err)
	}
	if _, err := svc.ListGroupMembers(ctx, tenantB, grpA.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant ListGroupMembers = %v, want ErrNotFound", err)
	}
	if _, err := svc.AddGroupMember(ctx, tenantB, AddGroupMemberInput{GroupID: grpA.ID, MailboxID: mailboxB}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant group add = %v, want ErrNotFound", err)
	}
	if _, err := svc.AddGroupMember(ctx, tenantB, AddGroupMemberInput{GroupID: grpB.ID, MailboxID: mailboxA}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant mailbox group add = %v, want ErrNotFound", err)
	}
	if err := svc.RemoveGroupMember(ctx, tenantB, grpA.ID, mailboxA); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant RemoveGroupMember = %v, want ErrNotFound", err)
	}

	// Tenant A's data is intact and only lists tenant A rows.
	got, err := svc.GetDepartment(ctx, tenantA, deptA.ID)
	if err != nil || got.Name != "Engineering A" {
		t.Fatalf("tenant A department changed: %+v err=%v", got, err)
	}
	deptsA, err := svc.ListDepartments(ctx, tenantA)
	if err != nil || len(deptsA) != 1 || deptsA[0].ID != deptA.ID {
		t.Fatalf("tenant A departments = %+v err=%v", deptsA, err)
	}
	membersA, err := svc.ListDepartmentMembers(ctx, tenantA, deptA.ID)
	if err != nil || len(membersA) != 1 || membersA[0].MailboxID != mailboxA {
		t.Fatalf("tenant A department members = %+v err=%v", membersA, err)
	}
	groupMembersA, err := svc.ListGroupMembers(ctx, tenantA, grpA.ID)
	if err != nil || len(groupMembersA) != 1 || groupMembersA[0].MailboxID != mailboxA {
		t.Fatalf("tenant A group members = %+v err=%v", groupMembersA, err)
	}
	membersB, err := svc.ListDepartmentMembers(ctx, tenantB, deptB.ID)
	if err != nil || len(membersB) != 0 {
		t.Fatalf("tenant B received cross-tenant department member: %+v err=%v", membersB, err)
	}

	// Directory visibility resolves the viewer's tenant (not DefaultTenantID).
	visibleB, err := svc.ListVisibleDirectoryMembers(ctx, mailboxB, nil, nil, "")
	if err != nil {
		t.Fatalf("tenant B directory: %v", err)
	}
	if len(visibleB) != 1 || visibleB[0].MailboxID != mailboxB || visibleB[0].TenantID != tenantB {
		t.Fatalf("tenant B directory leaked foreign members: %+v", visibleB)
	}
	visibleA, err := svc.ListVisibleDirectoryMembers(ctx, mailboxA, nil, nil, "")
	if err != nil {
		t.Fatalf("tenant A directory: %v", err)
	}
	if len(visibleA) != 1 || visibleA[0].MailboxID != mailboxA || visibleA[0].TenantID != tenantA {
		t.Fatalf("tenant A directory = %+v", visibleA)
	}

	if _, err := svc.ListDepartments(ctx, 0); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("missing tenant ListDepartments = %v, want ErrInvalidInput", err)
	}
}
