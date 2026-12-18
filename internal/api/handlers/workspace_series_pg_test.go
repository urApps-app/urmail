package handlers

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	appcollab "github.com/bushixiucai/urmail/internal/collab"
	"github.com/bushixiucai/urmail/internal/store"
)

func TestWorkspaceSplitExceptionsPG(t *testing.T) {
	for _, managed := range []bool{false, true} {
		t.Run(fmt.Sprintf("managed=%t", managed), func(t *testing.T) {
			s := newSchedHTTP(t, "none")
			cal := s.cal
			if !managed {
				if err := s.f.pool.QueryRow(t.Context(), `INSERT INTO mailbox_calendars(tenant_id,mailbox_id,name) VALUES($1,$2,'Personal') RETURNING id`, s.tenant, s.box).Scan(&cal); err != nil {
					t.Fatal(err)
				}
			}
			const base = "/api/v1/mailbox/calendars/events"
			h := MailboxCalendarHandler{Native: s.f.native, Pool: s.f.pool, Service: appcollab.Service{Q: store.New(s.f.pool)}, Sched: s.svc, Vault: s.f.native.Vault}
			s.r.GET(base, h.ListEvents)
			s.r.GET("/api/v1/mailbox/calendars/export.ics", h.ExportCalendarICS)
			RegisterTrashRoutes(s.r.Group("/api/v1"), &WorkspaceTrashHandler{PlatformPool: s.f.pool})
			call := func(method, path, body string, status int) string {
				t.Helper()
				r := s.do(method, path, body, nil)
				if r.Code != status {
					t.Fatalf("%s %s expected %d got %d %.500s", method, path, status, r.Code, r.Body.String())
				}
				return r.Body.String()
			}
			var saved calendarEventView
			raw := call("POST", base, fmt.Sprintf(`{"calendar_id":%d,"summary":"Original","starts_at":"2026-12-07T02:00:00Z","ends_at":"2026-12-07T03:00:00Z","timezone":"Asia/Shanghai","rrule":"FREQ=WEEKLY;BYDAY=MO;COUNT=6"}`, cal), 201)
			if err := json.Unmarshal([]byte(raw), &saved); err != nil {
				t.Fatal(err)
			}
			path := fmt.Sprintf("%s/%d", base, saved.ID)
			call("PUT", path, fmt.Sprintf(`{"calendar_id":%d,"summary":"Shifted","starts_at":"2027-01-06T02:00:00Z","ends_at":"2027-01-06T03:00:00Z","timezone":"Asia/Shanghai","scope":"this","recurrence_id":"2027-01-04T02:00:00Z","version":1}`, cal), 200)
			call("DELETE", path+"?version=2&recurrence_id=2027-01-11T02:00:00Z", "", 200)
			split := fmt.Sprintf(`{"calendar_id":%d,"summary":"Original","starts_at":"2026-12-22T02:00:00.000Z","ends_at":"2026-12-22T03:00:00.000Z","timezone":"Asia/Shanghai","rrule":"FREQ=WEEKLY;BYDAY=MO;COUNT=6","scope":"thisandfuture","recurrence_id":"2026-12-21T02:00:00Z","version":3}`, cal)
			call("PUT", path, split, 200)
			call("PUT", path, split, 409)
			query := base + "?start=2026-12-01T00:00:00Z&end=2027-02-01T00:00:00Z"
			var fresh int64
			check := func() {
				t.Helper()
				var events struct {
					Events []calendarEventView `json:"events"`
				}
				if err := json.Unmarshal([]byte(call("GET", query, "", 200)), &events); err != nil || len(events.Events) != 2 {
					t.Fatalf("list %v %v", err, events)
				}
				old, next := events.Events[0], events.Events[1]
				fresh = next.ID
				if len(old.RecurrenceOverrides) != 0 || len(old.Instances) != 2 || len(next.Instances) != 3 || len(next.RecurrenceOverrides) != 2 || next.Instances[2].StartsAt.UTC().Day() != 6 || next.Instances[2].RecurrenceID.UTC().Day() != 5 || next.RecurrenceOverrides[1].RecurrenceID.UTC().Day() != 12 || next.RecurrenceOverrides[1].Status != "cancelled" {
					t.Fatalf("series %+v", events)
				}
			}
			check()
			const export = "/api/v1/mailbox/calendars/export.ics?from=2026-12-01T00:00:00Z&to=2027-02-01T00:00:00Z"
			if strings.Count(call("GET", export, "", 200), "BEGIN:VEVENT") != 4 {
				t.Fatal("incomplete export")
			}
			call("DELETE", fmt.Sprintf("%s/%d?version=1", base, fresh), "", 200)
			call("POST", fmt.Sprintf("/api/v1/workspace/trash/event/%d/restore", fresh), "{}", 200)
			check()
			s.exec(`UPDATE mailbox_events SET recurrence_overrides=(SELECT recurrence_overrides FROM mailbox_events WHERE id=$1) WHERE id=$2`, fresh, saved.ID)
			call("GET", query, "", 502)
			call("GET", export, "", 503)
			data := call("GET", query+"&allow_partial=true", "", 200)
			if !strings.Contains(data, `"incomplete":true`) || !strings.Contains(data, "Shifted") || s.legacySends != 0 {
				t.Fatalf("partial result %s", data)
			}
		})
	}
}
