package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/services/identity/org"
)

func newOrgTenantTestRouter(t *testing.T) (*gin.Engine, *OrgDirectoryHandler, *stubOrgStore) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	st := newStubOrgStore()
	svc, err := org.NewService(st)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	h := &OrgDirectoryHandler{Service: svc}
	r := gin.New()
	console := r.Group("/api/v1/console")
	console.Use(func(c *gin.Context) {
		tid, _ := strconv.ParseInt(c.GetHeader("X-Test-Tenant"), 10, 64)
		c.Set(middleware.ContextTenantID, tid)
		c.Set(middleware.ContextUserID, int64(10))
		c.Set(middleware.ContextAdminAccess, &middleware.AdminAccess{
			UserID:           10,
			Permissions:      []string{rbac.PermMailboxesRead, rbac.PermMailboxesWrite},
			DomainScope:      rbac.DomainScopeAll,
			AllowedDomainIDs: []int64{},
		})
		c.Next()
	})
	h.RegisterConsoleRoutes(console)
	return r, h, st
}

func doOrgRequest(t *testing.T, r *gin.Engine, method, path, tenant, body string) *httptest.ResponseRecorder {
	t.Helper()
	var reader *bytes.Reader
	if body != "" {
		reader = bytes.NewReader([]byte(body))
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequestWithContext(t.Context(), method, path, reader)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if tenant != "" {
		req.Header.Set("X-Test-Tenant", tenant)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestOrgDirectoryConsoleTenantIsolation(t *testing.T) {
	r, _, st := newOrgTenantTestRouter(t)
	st.depts[101] = org.Department{ID: 101, TenantID: 1, Name: "Tenant1 Eng", Slug: "tenant1-eng"}
	st.depts[201] = org.Department{ID: 201, TenantID: 2, Name: "Tenant2 Ops", Slug: "tenant2-ops"}
	st.deptMembers[201] = map[int64]org.DepartmentMember{
		40: {DepartmentID: 201, MailboxID: 40, IsPrimary: true},
	}
	st.groups[101] = org.Group{ID: 101, TenantID: 1, Name: "Tenant1 Group", Slug: "t1-group"}
	st.groups[201] = org.Group{ID: 201, TenantID: 2, Name: "Tenant2 Group", Slug: "t2-group"}
	st.groupMembers[201] = map[int64]org.GroupMember{
		40: {GroupID: 201, MailboxID: 40, Role: org.GroupRoleMember},
	}
	st.mailboxes[10] = org.DirectoryMember{MailboxID: 10, TenantID: 1, DomainID: 1, Address: "alice@one.test", DisplayName: "Alice"}
	st.mailboxes[40] = org.DirectoryMember{MailboxID: 40, TenantID: 2, DomainID: 3, Address: "dave@two.test", DisplayName: "Dave"}

	// Tenant 2 only lists its own departments.
	w := doOrgRequest(t, r, http.MethodGet, "/api/v1/console/org/departments", "2", "")
	if w.Code != http.StatusOK {
		t.Fatalf("GET tenant2 departments = %d body=%s", w.Code, w.Body.String())
	}
	var deptResp struct {
		Departments []org.Department `json:"departments"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &deptResp); err != nil {
		t.Fatal(err)
	}
	if len(deptResp.Departments) != 1 || deptResp.Departments[0].ID != 201 {
		t.Fatalf("tenant 2 departments leaked: %+v", deptResp.Departments)
	}

	// Create ignores the body tenant_id and binds to the authenticated tenant.
	w = doOrgRequest(t, r, http.MethodPost, "/api/v1/console/org/departments", "2", `{"tenant_id":1,"name":"Sneaky Dept"}`)
	if w.Code != http.StatusCreated {
		t.Fatalf("create tenant2 department = %d body=%s", w.Code, w.Body.String())
	}
	var createDeptResp struct {
		Department org.Department `json:"department"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &createDeptResp); err != nil {
		t.Fatal(err)
	}
	if createDeptResp.Department.TenantID != 2 {
		t.Fatalf("body tenant_id was trusted on create: %+v", createDeptResp.Department)
	}
	if st.depts[101].Name != "Tenant1 Eng" {
		t.Fatalf("tenant 1 department mutated by create: %+v", st.depts[101])
	}

	// Cross-tenant department mutation and member reads are rejected.
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPatch, "/api/v1/console/org/departments/101", `{"name":"Hacked"}`},
		{http.MethodPut, "/api/v1/console/org/departments/101", `{"name":"Hacked"}`},
		{http.MethodDelete, "/api/v1/console/org/departments/101", ""},
		{http.MethodGet, "/api/v1/console/org/departments/101/members", ""},
		{http.MethodPost, "/api/v1/console/org/departments/101/members", `{"mailbox_id":40}`},
		{http.MethodDelete, "/api/v1/console/org/departments/101/members/40", ""},
	} {
		w = doOrgRequest(t, r, tc.method, tc.path, "2", tc.body)
		if w.Code != http.StatusNotFound && w.Code != http.StatusForbidden {
			t.Fatalf("%s %s across tenants = %d body=%s", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
	if st.depts[101].Name != "Tenant1 Eng" {
		t.Fatalf("tenant 1 department mutated: %+v", st.depts[101])
	}
	if _, ok := st.deptMembers[101]; ok {
		t.Fatalf("tenant 1 department members changed: %+v", st.deptMembers[101])
	}

	// A tenant-2 department cannot receive a tenant-1 mailbox.
	w = doOrgRequest(t, r, http.MethodPost, "/api/v1/console/org/departments/201/members", "2", `{"mailbox_id":10}`)
	if w.Code != http.StatusNotFound {
		t.Fatalf("cross-tenant mailbox assignment = %d body=%s", w.Code, w.Body.String())
	}
	if _, ok := st.deptMembers[201][10]; ok {
		t.Fatal("cross-tenant department membership was written")
	}

	// Tenant 2 only lists its own groups and cannot mutate tenant 1 groups.
	w = doOrgRequest(t, r, http.MethodGet, "/api/v1/console/org/groups", "2", "")
	if w.Code != http.StatusOK {
		t.Fatalf("GET tenant2 groups = %d body=%s", w.Code, w.Body.String())
	}
	var groupResp struct {
		Groups []org.Group `json:"groups"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &groupResp); err != nil {
		t.Fatal(err)
	}
	if len(groupResp.Groups) != 1 || groupResp.Groups[0].ID != 201 {
		t.Fatalf("tenant 2 groups leaked: %+v", groupResp.Groups)
	}
	w = doOrgRequest(t, r, http.MethodPost, "/api/v1/console/org/groups", "2", `{"tenant_id":1,"name":"Sneaky Group"}`)
	if w.Code != http.StatusCreated {
		t.Fatalf("create tenant2 group = %d body=%s", w.Code, w.Body.String())
	}
	var createGroupResp struct {
		Group org.Group `json:"group"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &createGroupResp); err != nil {
		t.Fatal(err)
	}
	if createGroupResp.Group.TenantID != 2 {
		t.Fatalf("body tenant_id was trusted on group create: %+v", createGroupResp.Group)
	}
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPatch, "/api/v1/console/org/groups/101", `{"name":"Hacked"}`},
		{http.MethodDelete, "/api/v1/console/org/groups/101", ""},
		{http.MethodGet, "/api/v1/console/org/groups/101/members", ""},
		{http.MethodPost, "/api/v1/console/org/groups/101/members", `{"mailbox_id":40}`},
		{http.MethodDelete, "/api/v1/console/org/groups/101/members/40", ""},
	} {
		w = doOrgRequest(t, r, tc.method, tc.path, "2", tc.body)
		if w.Code != http.StatusNotFound && w.Code != http.StatusForbidden {
			t.Fatalf("%s %s across tenants = %d body=%s", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
	if st.groups[101].Name != "Tenant1 Group" {
		t.Fatalf("tenant 1 group mutated: %+v", st.groups[101])
	}
	if _, ok := st.groupMembers[101]; ok {
		t.Fatalf("tenant 1 group members changed: %+v", st.groupMembers[101])
	}
	w = doOrgRequest(t, r, http.MethodPost, "/api/v1/console/org/groups/201/members", "2", `{"mailbox_id":10}`)
	if w.Code != http.StatusNotFound {
		t.Fatalf("cross-tenant group mailbox assignment = %d body=%s", w.Code, w.Body.String())
	}
	if _, ok := st.groupMembers[201][10]; ok {
		t.Fatal("cross-tenant group membership was written")
	}

	// Tenant 1 still sees its own objects only.
	w = doOrgRequest(t, r, http.MethodGet, "/api/v1/console/org/departments", "1", "")
	if err := json.Unmarshal(w.Body.Bytes(), &deptResp); err != nil {
		t.Fatal(err)
	}
	if len(deptResp.Departments) != 1 || deptResp.Departments[0].ID != 101 {
		t.Fatalf("tenant 1 departments = %+v", deptResp.Departments)
	}

	// Missing tenant context fails closed instead of falling back to tenant 1.
	w = doOrgRequest(t, r, http.MethodGet, "/api/v1/console/org/departments", "", "")
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("missing tenant context = %d body=%s", w.Code, w.Body.String())
	}

	// directory_settings is a single global row; a tenant admin must not change it.
	w = doOrgRequest(t, r, http.MethodPut, "/api/v1/console/org/directory-settings", "2", `{"visibility_policy":"domain"}`)
	if w.Code != http.StatusForbidden {
		t.Fatalf("tenant admin directory-settings write = %d body=%s, want 403", w.Code, w.Body.String())
	}
	if st.settings.VisibilityPolicy != org.VisibilityAll {
		t.Fatalf("tenant admin changed global directory settings: %q", st.settings.VisibilityPolicy)
	}
}

func TestMailboxDirectoryTenantIsolation(t *testing.T) {
	gin.SetMode(gin.TestMode)
	st := newStubOrgStore()
	svc, err := org.NewService(st)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	h := &OrgDirectoryHandler{Service: svc}
	st.depts[101] = org.Department{ID: 101, TenantID: 1, Name: "Tenant1 Eng", Slug: "tenant1-eng"}
	st.depts[201] = org.Department{ID: 201, TenantID: 2, Name: "Tenant2 Ops", Slug: "tenant2-ops"}
	st.deptMembers[101] = map[int64]org.DepartmentMember{1: {DepartmentID: 101, MailboxID: 1}}
	st.deptMembers[201] = map[int64]org.DepartmentMember{4: {DepartmentID: 201, MailboxID: 4}}
	st.groups[101] = org.Group{ID: 101, TenantID: 1, Name: "Tenant1 Group", Slug: "t1-group"}
	st.groups[201] = org.Group{ID: 201, TenantID: 2, Name: "Tenant2 Group", Slug: "t2-group"}
	st.groupMembers[101] = map[int64]org.GroupMember{1: {GroupID: 101, MailboxID: 1, Role: org.GroupRoleMember}}
	st.groupMembers[201] = map[int64]org.GroupMember{4: {GroupID: 201, MailboxID: 4, Role: org.GroupRoleMember}}
	st.mailboxes[1] = org.DirectoryMember{MailboxID: 1, TenantID: 1, DomainID: 1, Address: "alice@one.test", DisplayName: "Alice"}
	st.mailboxes[2] = org.DirectoryMember{MailboxID: 2, TenantID: 1, DomainID: 1, Address: "bob@one.test", DisplayName: "Bob"}
	st.mailboxes[4] = org.DirectoryMember{MailboxID: 4, TenantID: 2, DomainID: 3, Address: "dave@two.test", DisplayName: "Dave"}
	st.settings.VisibilityPolicy = org.VisibilityAll

	r := gin.New()
	mbGroup := r.Group("/api/v1/mailbox")
	mbGroup.Use(func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.GetHeader("X-Test-Mailbox-ID"), 10, 64)
		if id > 0 {
			tenant := int64(1)
			if id == 4 {
				tenant = 2
			}
			c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: tenant, MailboxID: id})
			c.Set(middleware.ContextTenantID, tenant)
		}
		c.Next()
	})
	h.RegisterMailboxRoutes(mbGroup)

	get := func(path string, mailboxID int64) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
		if mailboxID > 0 {
			req.Header.Set("X-Test-Mailbox-ID", strconv.FormatInt(mailboxID, 10))
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// Tenant 2 viewer must not see tenant 1's directory even with policy "all".
	w := get("/api/v1/mailbox/directory/members", 4)
	if w.Code != http.StatusOK {
		t.Fatalf("tenant 2 members = %d body=%s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "alice@one.test") || strings.Contains(w.Body.String(), "bob@one.test") {
		t.Fatalf("tenant 1 members leaked to tenant 2: %s", w.Body.String())
	}
	var membersResp struct {
		Members []org.DirectoryMember `json:"members"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &membersResp); err != nil {
		t.Fatal(err)
	}
	if len(membersResp.Members) != 1 || membersResp.Members[0].MailboxID != 4 {
		t.Fatalf("tenant 2 visible members = %+v", membersResp.Members)
	}

	w = get("/api/v1/mailbox/directory/members?q=alice", 4)
	if err := json.Unmarshal(w.Body.Bytes(), &membersResp); err != nil {
		t.Fatal(err)
	}
	if len(membersResp.Members) != 0 {
		t.Fatalf("tenant 2 search found tenant 1 members: %+v", membersResp.Members)
	}

	w = get("/api/v1/mailbox/directory/tree", 4)
	if w.Code != http.StatusOK {
		t.Fatalf("tenant 2 tree = %d body=%s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "Tenant1 Eng") || strings.Contains(w.Body.String(), `"id":101`) {
		t.Fatalf("tenant 1 department tree leaked to tenant 2: %s", w.Body.String())
	}
	var treeResp struct {
		Tree []*org.DepartmentNode `json:"tree"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &treeResp); err != nil {
		t.Fatal(err)
	}
	if len(treeResp.Tree) != 1 || treeResp.Tree[0].ID != 201 {
		t.Fatalf("tenant 2 tree = %+v", treeResp.Tree)
	}

	w = get("/api/v1/mailbox/directory/groups", 4)
	if w.Code != http.StatusOK {
		t.Fatalf("tenant 2 groups = %d body=%s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "Tenant1 Group") || strings.Contains(w.Body.String(), `"id":101`) {
		t.Fatalf("tenant 1 groups leaked to tenant 2: %s", w.Body.String())
	}
	var groupsResp struct {
		Groups []org.Group `json:"groups"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &groupsResp); err != nil {
		t.Fatal(err)
	}
	if len(groupsResp.Groups) != 1 || groupsResp.Groups[0].ID != 201 {
		t.Fatalf("tenant 2 groups = %+v", groupsResp.Groups)
	}

	// The tenant 1 viewer still receives its own tenant's directory only.
	w = get("/api/v1/mailbox/directory/members", 1)
	if err := json.Unmarshal(w.Body.Bytes(), &membersResp); err != nil {
		t.Fatal(err)
	}
	if len(membersResp.Members) != 3 {
		t.Fatalf("tenant 1 visible members = %+v", membersResp.Members)
	}
	for _, m := range membersResp.Members {
		if m.MailboxID == 4 {
			t.Fatalf("tenant 2 member leaked to tenant 1: %+v", membersResp.Members)
		}
	}
}
