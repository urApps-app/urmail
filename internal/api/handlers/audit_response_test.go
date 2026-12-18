package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgtype"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/store"
)

func TestAuditResponseDetailIsBoundedJSONObject(t *testing.T) {
	for _, raw := range []string{`{"status":200,"outcome":"succeeded","phase":"transaction","private_payload":"DO_NOT_RETURN"}`, `invalid DO_NOT_RETURN`, `["DO_NOT_RETURN"]`, `"DO_NOT_RETURN"`, `{"status":99999999,"private_payload":"DO_NOT_RETURN"}`} {
		result := auditResponses([]store.AuditLogs{{ID: 1, Detail: []byte(raw)}})
		encoded, err := json.Marshal(result)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(encoded), "DO_NOT_RETURN") || strings.Contains(string(encoded), "private_payload") {
			t.Fatalf("unexpected audit data%s", encoded)
		}
		var decoded []map[string]any
		if err = json.Unmarshal(encoded, &decoded); err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(raw, `{"status":200`) {
			detail, ok := decoded[0]["detail"].(map[string]any)
			if !ok || detail["status"] != float64(200) || detail["outcome"] != "succeeded" || detail["phase"] != "transaction" {
				t.Fatalf("non-object detail%s", encoded)
			}
		} else if decoded[0]["detail"] != nil {
			t.Fatalf("invalid detail did not fail safely%s", encoded)
		}
	}
}

func TestTenantAndPlatformAuditHTTPReturnOutcomeObjects(t *testing.T) {
	p, app := authIntegrationDatabase(t)
	ctx := t.Context()
	q := store.New(p.Pool)
	var brand, tenant, user int64
	for _, entry := range []struct {
		sql    string
		target *int64
	}{{"INSERT INTO brands(slug,name) VALUES('audit-json','Audit') RETURNING id", &brand}, {"INSERT INTO users(email,password_hash) VALUES('audit-json@example.test','unused') RETURNING id", &user}} {
		if err := p.QueryRow(ctx, entry.sql).Scan(entry.target); err != nil {
			t.Fatal(err)
		}
	}
	if err := p.QueryRow(ctx, "INSERT INTO tenants(brand_id,name,slug,owner_user_id) VALUES($1,'Audit','audit-json',$2) RETURNING id", brand, user).Scan(&tenant); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, "INSERT INTO user_tenant_roles(user_id,tenant_id,role) VALUES($1,$2,'owner')", user, tenant); err != nil {
		t.Fatal(err)
	}
	if _, err := q.CreateAuditLog(ctx, store.CreateAuditLogParams{TenantID: pgtype.Int8{Int64: tenant, Valid: true}, ActorUserID: pgtype.Int8{Int64: user, Valid: true}, Action: "VERIFY billing.calendar", TargetType: pgtype.Text{String: "tenants", Valid: true}, TargetID: pgtype.Text{String: "fixture", Valid: true}, Detail: []byte(`{"status":200,"outcome":"succeeded","phase":"transaction","private_payload":"DO_NOT_RETURN"}`)}); err != nil {
		t.Fatal(err)
	}
	legacy := scheduleAuditRow("sent", "system", `,"result_code":"SENT_COPY_PENDING"`)
	if _, err := q.CreateAuditLog(ctx, store.CreateAuditLogParams{TenantID: pgtype.Int8{Int64: tenant, Valid: true}, Action: legacy.Action, TargetType: legacy.TargetType, TargetID: legacy.TargetID, Detail: legacy.Detail}); err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set(middleware.ContextTenantID, tenant); c.Set(middleware.ContextUserID, user) })
	r.GET("/audit", middleware.RequireTenantTx(app, zap.NewNop()), NewAuditHandler(store.New(app.Pool)).List)
	r.GET("/platform/audit", NewPlatformHandler(q).AuditLogs)
	for _, path := range []string{"/audit", "/platform/audit"} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequestWithContext(ctx, http.MethodGet, path, nil))
		if w.Code != 200 {
			t.Fatalf("audit%s HTTP%d %s", path, w.Code, w.Body)
		}
		var response struct {
			Logs []struct {
				Action string         `json:"action"`
				Detail map[string]any `json:"detail"`
			} `json:"logs"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
			t.Fatalf("audit%s detail not JSON object: %v", path, err)
		}
		found, scheduled := false, false
		for _, row := range response.Logs {
			if row.Action == legacy.Action {
				scheduled = row.Detail["outcome"] == "accepted_copy_pending" && row.Detail["phase"] == "submission" && row.Detail["status"] == nil
			}
			if row.Action == "VERIFY billing.calendar" {
				found = true
				if row.Detail["status"] != float64(200) || row.Detail["outcome"] != "succeeded" || row.Detail["phase"] != "transaction" {
					t.Fatalf("audit%s missing facts%v", path, row.Detail)
				}
			}
		}
		if !found || !scheduled || strings.Contains(w.Body.String(), "DO_NOT_RETURN") || strings.Contains(w.Body.String(), "private_payload") {
			t.Fatalf("audit%s exposed extras/lost row%s", path, w.Body)
		}
	}
}

func TestAuditAndDNSMatchZoneDomainScopeSelectedRejected(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(middleware.ContextTenantID, int64(1))
		c.Set(middleware.ContextUserID, int64(5))
		c.Set(middleware.ContextAdminAccess, &middleware.AdminAccess{
			UserID:           5,
			IsSuperAdmin:     false,
			Permissions:      []string{rbac.PermAuditRead, rbac.PermAuditExport, rbac.PermDomainsWrite},
			DomainScope:      rbac.DomainScopeSelected,
			AllowedDomainIDs: []int64{10},
		})
		c.Next()
	})
	auditH := NewAuditHandler(nil)
	dnsH := &PlatformDNSCredentialHandler{}
	r.GET("/audit", auditH.List)
	r.GET("/audit/export", auditH.Export)
	r.POST("/dns/credentials/:cred_id/match-zone", dnsH.MatchZone)

	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/audit"},
		{http.MethodGet, "/audit/export"},
		{http.MethodPost, "/dns/credentials/1/match-zone"},
	} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequestWithContext(context.Background(), tc.method, tc.path, nil))
		if w.Code != http.StatusForbidden {
			t.Fatalf("%s %s: expected 403 for domain_scope=selected, got %d (%s)", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
}

type auditPermissionStore struct {
	rows []store.AuditLogs
}

func (s auditPermissionStore) ListAuditLogsByTenant(context.Context, store.ListAuditLogsByTenantParams) ([]store.AuditLogs, error) {
	return s.rows, nil
}

func (s auditPermissionStore) GetAuditCursorAnchor(context.Context, store.GetAuditCursorAnchorParams) (int64, error) {
	return 0, nil
}

func (s auditPermissionStore) ExportAuditLogsByTenant(context.Context, store.ExportAuditLogsByTenantParams) ([]store.AuditLogs, error) {
	return s.rows, nil
}

func (s auditPermissionStore) RecordTenantAudit(context.Context, store.RecordTenantAuditParams) error {
	return nil
}

func TestAuditExportImpliesListAndCannotWidenScope(t *testing.T) {
	gin.SetMode(gin.TestMode)
	storeStub := auditPermissionStore{rows: []store.AuditLogs{{ID: 4, Action: "domain.updated"}, scheduleAuditRow("sent", "system", `,"result_code":"SENT_COPY_PENDING"`), scheduleAuditRow("created", "mailbox", "")}}
	auditH := NewAuditHandler(storeStub)
	access := func(perms []string, scope string) gin.HandlerFunc {
		return func(c *gin.Context) {
			c.Set(middleware.ContextTenantID, int64(1))
			c.Set(middleware.ContextUserID, int64(5))
			c.Set(middleware.ContextAdminAccess, &middleware.AdminAccess{
				UserID:       5,
				Permissions:  perms,
				DomainScope:  scope,
				IsSuperAdmin: false,
			})
			c.Next()
		}
	}

	exportOnly := gin.New()
	exportOnly.Use(access([]string{rbac.PermAuditExport}, rbac.DomainScopeAll))
	exportOnly.GET("/audit", middleware.RequirePermission(rbac.PermAuditRead, rbac.PermAuditExport), auditH.List)
	exportOnly.GET("/audit/export", middleware.RequirePermission(rbac.PermAuditExport), auditH.Export)
	listRes := httptest.NewRecorder()
	exportOnly.ServeHTTP(listRes, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/audit", nil))
	if listRes.Code != http.StatusOK || !strings.Contains(listRes.Body.String(), "domain.updated") {
		t.Fatalf("export-only list: %d %s", listRes.Code, listRes.Body.String())
	}
	exportRes := httptest.NewRecorder()
	exportOnly.ServeHTTP(exportRes, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/audit/export", nil))
	csv := exportRes.Body.String()
	if !strings.Contains(csv, ",mailbox_scheduled_send,7,,accepted_copy_pending") || !strings.Contains(csv, ",mailbox_scheduled_send,7,,queued") || strings.Contains(csv, "DO_NOT_RETURN") {
		t.Fatalf("unsafe audit CSV %q", csv)
	}
	if exportRes.Code != http.StatusOK || !strings.Contains(exportRes.Body.String(), "domain.updated") || strings.Contains(exportRes.Body.String(), "hidden.action") {
		t.Fatalf("export body exceeded the store range: %d %s", exportRes.Code, exportRes.Body.String())
	}

	readOnly := gin.New()
	readOnly.Use(access([]string{rbac.PermAuditRead}, rbac.DomainScopeAll))
	readOnly.GET("/audit/export", middleware.RequirePermission(rbac.PermAuditExport), auditH.Export)
	denied := httptest.NewRecorder()
	readOnly.ServeHTTP(denied, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/audit/export", nil))
	if denied.Code != http.StatusForbidden {
		t.Fatalf("read-only export: %d %s", denied.Code, denied.Body.String())
	}

	direct := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(direct)
	c.Request = httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/audit/export", nil)
	c.Set(middleware.ContextTenantID, int64(1))
	c.Set(middleware.ContextAdminAccess, &middleware.AdminAccess{Permissions: []string{rbac.PermAuditRead}, DomainScope: rbac.DomainScopeAll})
	auditH.Export(c)
	if direct.Code != http.StatusForbidden {
		t.Fatalf("direct export without audit:export: %d %s", direct.Code, direct.Body.String())
	}
}

func scheduleAuditRow(action, actor, fields string) store.AuditLogs {
	return store.AuditLogs{
		ID:         18,
		Action:     "mailbox.scheduled_send." + action,
		TargetType: pgtype.Text{String: "mailbox_scheduled_send", Valid: true},
		TargetID:   pgtype.Text{String: "7", Valid: true},
		Detail:     []byte(`{"mailbox_id":9,"schedule_id":7,"actor_type":"` + actor + `","private_payload":"DO_NOT_RETURN"` + fields + `}`),
	}
}

func TestScheduleLegacyAndCurrentAuditProjections(t *testing.T) {
	for _, tc := range []struct{ action, actor, fields, want string }{
		{"created", "mailbox", "", "queued"},
		{"created", "delegated", `,"outcome":"queued","phase":"schedule"`, "queued"},
		{"rescheduled", "mailbox", `,"send_at":"2032-06-01T12:00:00Z"`, "rescheduled"},
		{scheduleCanceledAction, "mailbox", "", scheduleCanceledAction},
		{"retry", "system", `,"result_code":"SCHEDULE_SMTP_REJECTED"`, "retrying"},
		{"failed", "system", `,"result_code":"DRAFT_CHANGED"`, "stopped"},
		{"failed", "system", `,"result_code":"DO_NOT_RETURN"`, ""},
		{"uncertain", "system", `,"result_code":"SCHEDULE_DELIVERY_UNCERTAIN"`, "delivery_uncertain"},
		{"sent", "system", `,"result_code":"SENT_COPY_PENDING"`, "accepted_copy_pending"},
		{"sent", "system", `,"result_code":"SENT_COPY_PENDING","outcome":"accepted_copy_pending","phase":"submission"`, "accepted_copy_pending"},
		{"sent_copy_saved", "system", `,"result":"complete","outcome":"copy_saved","phase":"sent_copy"`, "copy_saved"},
		{"sent_copy_repaired", "mailbox", `,"result":"complete"`, "copy_repaired"},
		{"sent_copy_repaired", "system", `,"result":"complete","outcome":"copy_repaired","phase":"sent_copy"`, "copy_repaired"},
		{"review", "system", `,"phase":"schedule","outcome":"review_required"`, "review_required"},
		{"reconfirmed", "mailbox", `,"phase":"schedule","outcome":"reconfirmed"`, "reconfirmed"},
		{"acknowledged", "mailbox", `,"phase":"schedule","outcome":"acknowledged"`, "acknowledged"},
		{"sent", "system", `,"result_code":"SENT_COPY_PENDING","outcome":"succeeded"`, "needs_review"},
		{"sent", "system", `,"result_code":"SENT_COPY_PENDING","phase":"sent_copy"`, "needs_review"},
		{"sent", "system", `,"status":709,"result_code":"SENT_COPY_PENDING"`, "needs_review"},
		{"sent", "system", "", ""},
		{"sent", "mailbox", `,"result_code":"SENT_COPY_PENDING"`, ""},
		{"not_known", "system", `,"outcome":"DO_NOT_RETURN"`, ""},
	} {
		row := scheduleAuditRow(tc.action, tc.actor, tc.fields)
		detail := safeAuditDetail(row)
		if tc.want == "" {
			if detail != nil {
				t.Errorf("unsafe %s=%+v", tc.action, detail)
			}
		} else if detail == nil || detail.Outcome != tc.want || detail.Status != nil {
			t.Errorf("%s expected %s, got %+v", tc.action, tc.want, detail)
		}
	}
	row := scheduleAuditRow("created", "mailbox", "")
	row.TargetType.String = "other"
	if safeAuditDetail(row) != nil {
		t.Fatal("unrelated target projected")
	}
	row.TargetType.String = "mailbox_scheduled_send"
	for _, raw := range []string{"invalid", "{}", "[]", strings.Repeat("x", 5000)} {
		row.Detail = []byte(raw)
		if safeAuditDetail(row) != nil {
			t.Fatal("malformed audit projected")
		}
	}
}
