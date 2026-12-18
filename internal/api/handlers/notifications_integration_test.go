package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/store"
)

func TestOnboardingNoticeHistory(t *testing.T) {
	platform, app := authIntegrationDatabase(t)
	ctx := t.Context()
	scalar := func(query string, args ...any) int64 {
		t.Helper()
		var n int64
		if err := platform.QueryRow(ctx, query, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := platform.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	brand := scalar("INSERT INTO brands(slug,name) VALUES('notices','Notices') RETURNING id")
	user := scalar("INSERT INTO users(email,password_hash) VALUES('owner@example.test','hash') RETURNING id")
	other := scalar("INSERT INTO users(email,password_hash) VALUES('other@example.test','hash') RETURNING id")
	tenant := scalar("INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'Notices','notices','active') RETURNING id", brand)
	foreign := scalar("INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'Other','other','active') RETURNING id", brand)
	exec("INSERT INTO user_tenant_roles(user_id,tenant_id,role) VALUES($1,$2,'owner')", user, tenant)
	domain := scalar("INSERT INTO domains(tenant_id,fqdn,status,verification_token) VALUES($1,'visible.example.test','pending_dns','proof') RETURNING id", tenant)
	task := scalar("INSERT INTO onboarding_tasks(tenant_id,domain_id,status) VALUES($1,$2,'failed') RETURNING id", tenant, domain)
	key := fmt.Sprintf("onboarding:%d", task)
	exec(`INSERT INTO operational_alerts(tenant_id,kind,alert_key,state,first_seen_at,resolved_at)
          VALUES($1,'onboarding_requires_review',$2,'resolved','2026-12-08T10:54:23.531482Z','2026-12-18T15:30:00Z')`, tenant, key)
	exec(`INSERT INTO notification_outbox(tenant_id,kind,message_key,dedupe_key,channel,state)
          SELECT $1,'other','notification.other','ordinary:'||i,'in_app','delivered' FROM generate_series(1,52) i`, tenant)
	exec(`INSERT INTO notification_outbox(tenant_id,kind,message_key,params,dedupe_key,channel,state,created_at,read_at)
          SELECT $1,'onboarding_requires_review','notification.onboarding_requires_review','{"workflow":"onboarding"}',
                 $2||':'||to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD-HH24'),'in_app','delivered',ts,
                 CASE WHEN i=244 THEN ts END
          FROM generate_series(0,244) i,
          LATERAL (SELECT '2026-12-08T10:54:23.531482Z'::timestamptz+i*interval '1 hour' AS ts) t ORDER BY i`, tenant, key)
	exec(`INSERT INTO notification_outbox(tenant_id,user_id,kind,message_key,dedupe_key,channel,state)
          VALUES ($1,$2,'private','private','private','in_app','delivered'),($3,NULL,'foreign','foreign','foreign','in_app','delivered'),
                 ($1,NULL,'archive_approval','hidden','archive','in_app','delivered')`, tenant, other, foreign)
	type notice struct {
		ID          int64
		Kind        string
		Domain      string
		Occurrences int64
		UnreadCount int64      `json:"unread_count"`
		AlertState  string     `json:"alert_state"`
		ReadAt      *time.Time `json:"read_at"`
	}
	var access *middleware.AdminAccess
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set(middleware.ContextTenantID, tenant)
		c.Set(middleware.ContextUserID, user)
		c.Set(middleware.ContextAdminAccess, access)
	}, middleware.RequireTenantTx(app, zap.NewNop()))
	router.GET("/notifications", (&NotificationHandler{Store: store.New(app.Pool)}).List)
	list := func(query string) []notice {
		t.Helper()
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequestWithContext(ctx, http.MethodGet, "/notifications"+query, nil))
		var out struct{ Notifications []notice }
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatalf("list %d %s", w.Code, w.Body.String())
		}
		return out.Notifications
	}
	rows := list("")
	if len(rows) != 50 || rows[0].Occurrences != 245 || rows[0].UnreadCount != 244 || rows[0].ReadAt == nil || rows[0].Domain != "visible.example.test" || rows[0].AlertState != "resolved" || rows[1].Kind != "other" {
		t.Fatalf("unexpected grouped notices: %d %+v", len(rows), rows[:min(len(rows), 2)])
	}
	if next := list(fmt.Sprintf("?before=%d", rows[49].ID)); len(next) != 3 || next[0].Kind != "other" {
		t.Fatalf("event repeated past cursor: %+v", next)
	}
	if raw := list("?history=1"); len(raw) != 50 || raw[0].Occurrences != 1 || raw[0].ReadAt == nil || raw[1].ReadAt != nil {
		t.Fatalf("raw read state changed: %+v", raw)
	}
	access = &middleware.AdminAccess{DomainScope: rbac.DomainScopeSelected}
	if rows := list("?history=1"); rows[0].Kind != "other" {
		t.Fatal("empty domain scope leaked notices")
	}
	access.AllowedDomainIDs = []int64{domain}
	if rows := list(""); rows[0].Occurrences != 245 {
		t.Fatal("selected domain notice missing")
	}
	access = nil
	exec(`UPDATE operational_alerts SET first_seen_at='2026-12-18T16:00:00Z',state='firing',resolved_at=NULL WHERE alert_key=$1`, key)
	exec(`INSERT INTO notification_outbox(tenant_id,user_id,kind,message_key,params,dedupe_key,channel,state,created_at)
          SELECT $1, recipient,'onboarding_requires_review','notification.onboarding_requires_review',
                 jsonb_build_object('workflow','onboarding','alert_key',$2::text,'task_id',$3::bigint,
                  'domain','visible.example.test','episode',episode),
                 $2||':'||episode||':2026-12-18-'||hh,'in_app','delivered',('2026-12-18T'||hh||':30:00Z')::timestamptz
          FROM (VALUES ('2026-12-08T10:54:23.531482Z','15',NULL::bigint),
                       ('2026-12-18T16:00:00.000000Z','16',NULL),
                       ('2026-12-18T16:00:00.000000Z','17',$4::bigint),
                       ('2026-12-18T16:00:00.000000Z','18',$5::bigint),
                       ('2026-12-18T16:00:00.000000Z','19',NULL)) e(episode,hh,recipient)`, tenant, key, task, user, other)
	rows = list("")
	if rows[0].Occurrences != 2 || rows[0].AlertState != "firing" || rows[1].Occurrences != 1 || rows[2].Occurrences != 246 || rows[2].AlertState != "resolved" || rows[3].Kind != "other" {
		t.Fatalf("mixed episodes or recipients: %+v", rows[:4])
	}
	if n := scalar("SELECT count(*) FROM notification_outbox WHERE kind='onboarding_requires_review' AND read_at IS NULL"); n != 249 {
		t.Fatalf("history was modified: %d unread", n)
	}

	// A gap in the old hourly sequence cannot prove continuity. Invalid
	// suffixes must not borrow a matching prefix's incident or domain.
	exec(`INSERT INTO notification_outbox(tenant_id,kind,message_key,params,dedupe_key,channel,state,created_at)
          SELECT $1,'onboarding_requires_review','notification.onboarding_requires_review','{"workflow":"onboarding"}',
                 $2||':'||suffix,'in_app','delivered',ts::timestamptz
          FROM (VALUES ('2026-12-08-08','2026-12-08T08:00:00Z'),
                       ('2026-12-08-09-extra','2026-12-08T09:00:00Z'),
                       ('2026-12-08-07','2026-12-08T09:00:00Z')) e(suffix,ts)`, tenant, key)
	rows = list("")
	if len(rows) < 4 || rows[0].Domain != "" || rows[1].AlertState != "" || rows[2].Occurrences != 1 || rows[2].AlertState != "resolved" {
		t.Fatalf("ambiguous legacy records folded: %+v", rows[:min(len(rows), 4)])
	}
	access = &middleware.AdminAccess{DomainScope: rbac.DomainScopeSelected, AllowedDomainIDs: []int64{domain + 1}}
	if rows := list(""); rows[0].Kind != "other" {
		t.Fatal("unrelated domain leaked a notice")
	}
}
