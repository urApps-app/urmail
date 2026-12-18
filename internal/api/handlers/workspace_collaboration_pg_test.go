package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/services/workspace"
)

func TestWorkspaceSeriesAtomicUpdate(t *testing.T) {
	s := newSchedHTTP(t, "none")
	var cal int64
	if err := s.f.pool.QueryRow(t.Context(), `INSERT INTO mailbox_calendars(tenant_id,mailbox_id,name) VALUES($1,$2,'Ordinary') RETURNING id`, s.tenant, s.box).Scan(&cal); err != nil {
		t.Fatal(err)
	}
	const base = "/api/v1/mailbox/calendars/events"
	body := fmt.Sprintf(`{"calendar_id":%d,"summary":"Original","starts_at":"2027-01-01T09:00:00Z","ends_at":"2027-01-01T10:00:00Z","timezone":"UTC","rrule":"FREQ=DAILY;COUNT=5;WKST=MO"}`, cal)
	created := s.do("POST", base, body, nil)
	var saved calendarEventView
	if created.Code != 201 || json.Unmarshal(created.Body.Bytes(), &saved) != nil {
		t.Fatalf("create: %d %s", created.Code, created.Body.String())
	}
	path := fmt.Sprintf("%s/%d", base, saved.ID)
	changed := strings.ReplaceAll(strings.ReplaceAll(body, "Original", "Future"), "2027-01-01", "2027-01-04")
	changed = fmt.Sprintf(`%s,"scope":"thisandfuture","recurrence_id":"2027-01-03T09:00:00Z","version":%d}`, strings.TrimSuffix(changed, "}"), saved.Version)
	s.exec(`ALTER TABLE mailbox_events ADD CONSTRAINT test_block_series_insert CHECK (summary<>'Future')`)
	if rec := s.do("PUT", path, changed, nil); rec.Code < 400 {
		t.Fatalf("forced failure %s", rec.Body.String())
	}
	if s.count(`SELECT count(*) FROM mailbox_events WHERE calendar_id=$1 AND version=$2 AND rrule LIKE '%COUNT=5%'`, cal, saved.Version) != 1 {
		t.Fatal("failed split truncated old series")
	}
	s.exec(`ALTER TABLE mailbox_events DROP CONSTRAINT test_block_series_insert`)
	if rec := s.do("PUT", path, changed, nil); rec.Code != 200 {
		t.Fatalf("split %d %s", rec.Code, rec.Body.String())
	}
	if rec := s.do("PUT", path, changed, nil); rec.Code != 409 {
		t.Fatalf("replay %d %s", rec.Code, rec.Body.String())
	}
	if s.count(`SELECT count(*) FROM mailbox_events WHERE calendar_id=$1 AND rrule LIKE '%COUNT=3%'`, cal) != 1 || s.count(`SELECT count(*) FROM mailbox_events WHERE calendar_id=$1 AND rrule LIKE '%UNTIL=20270103T085959Z%'`, cal) != 1 {
		t.Fatal("expected 2+3")
	}
}

func TestWorkspaceVisibilityAndSummary(t *testing.T) {
	s := newSchedHTTP(t, "none")
	svc := workspace.NewService(workspace.NewPGStore(s.f.pool.Pool))
	ctx := t.Context()
	var other, group int64
	if err := s.f.pool.QueryRow(ctx, `INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,status) SELECT tenant_id,domain_id,'colleague','colleague@'||split_part(address,'@',2),'x','active' FROM mailboxes WHERE id=$1 RETURNING id`, s.box).Scan(&other); err != nil {
		t.Fatal(err)
	}
	if err := s.f.pool.QueryRow(ctx, `INSERT INTO identity.groups(tenant_id,name,slug) VALUES($1,'Team','team') RETURNING id`, s.tenant).Scan(&group); err != nil {
		t.Fatal(err)
	}
	s.exec(`INSERT INTO identity.group_members(group_id,mailbox_id) VALUES($1,$2),($1,$3)`, group, s.box, other)
	opts, err := svc.ScopeOptions(ctx, s.tenant, s.box)
	if err != nil || len(opts) != 1 || opts[0].ID != group {
		t.Fatalf("scopes %+v %v", opts, err)
	}
	task, err := svc.CreateTaskFromEmail(ctx, workspace.CreateTaskFromEmailInput{TenantID: s.tenant, CreatorMailboxID: s.box, ScopeType: "group", ScopeID: &group, SourceFolder: "INBOX", SourceSubject: "Subject", SourceMessageUID: 12, AssigneeMailboxID: &other, Status: "in_progress"})
	if err != nil || task.Status != "in_progress" {
		t.Fatalf("create %+v %v", task, err)
	}
	scope, title := "personal", "Edited"
	patch := workspace.UpdateTaskInput{ScopeType: &scope, Title: &title}
	if _, err := svc.UpdateTask(ctx, s.tenant, other, task.ID, patch); !errors.Is(err, workspace.ErrForbidden) {
		t.Fatalf("nonowner: %v", err)
	}
	if _, err := svc.UpdateTask(ctx, s.tenant, s.box, task.ID, patch); !errors.Is(err, workspace.ErrInvalidInput) {
		t.Fatalf("assignee: %v", err)
	}
	old, err := svc.GetTask(ctx, s.tenant, other, task.ID)
	if err != nil || old.Title != "Subject" {
		t.Fatalf("partial mutation %+v %v", old, err)
	}
	patch.ClearAssignee = true
	if _, err := svc.UpdateTask(ctx, s.tenant, s.box, task.ID, patch); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.GetTask(ctx, s.tenant, other, task.ID); !errors.Is(err, workspace.ErrForbidden) {
		t.Fatalf("old access %v", err)
	}
	s.exec(`INSERT INTO workspace.tasks(tenant_id,creator_mailbox_id,title,scope_type) SELECT $1,$2,'Task '||n,'team' FROM generate_series(1,10000) n`, s.tenant, s.box)
	list, err := svc.ListTasks(ctx, s.tenant, other, workspace.TaskFilter{})
	if err != nil || len(list) != 10000 {
		t.Fatalf("visible %d %v", len(list), err)
	}
	summary, err := svc.TaskSummary(ctx, s.tenant, other, time.Now(), time.Now().AddDate(0, 0, 1))
	if err != nil || summary.Open != len(list) || len(summary.Tasks) != 6 || summary.Tasks[0].ID != list[0].ID {
		t.Fatalf("summary %+v %v", summary, err)
	}
	s.exec(`INSERT INTO workspace.note_spaces(tenant_id,owner_mailbox_id,name,visibility) SELECT $1,$2,'Space '||n,'team' FROM generate_series(1,100) n`, s.tenant, s.box)
	s.exec(`INSERT INTO workspace.notes(tenant_id,space_id,author_mailbox_id,title) SELECT t.tenant_id,t.id,$2,'Note '||n FROM workspace.note_spaces t CROSS JOIN generate_series(1,100) n WHERE t.tenant_id=$1`, s.tenant, s.box)
	notes, ok, err := svc.RecentNotes(ctx, s.tenant, other, 6)
	if err != nil || !ok || len(notes) != 6 || notes[0].ID <= notes[1].ID {
		t.Fatalf("recent %+v %v", notes, err)
	}
}

func TestWorkspaceTargetedImport(t *testing.T) {
	s := newSchedHTTP(t, "none")
	s.r.POST("/data/import/:action", MailboxDataImport{Pool: s.f.pool}.Handle)
	send := func(input metadataImportRequest, action, key string, status int) metadataImportResult {
		t.Helper()
		body, _ := json.Marshal(input)
		rec := s.do("POST", "/data/import/"+action, string(body), map[string]string{"Idempotency-Key": key})
		if rec.Code != status {
			t.Fatalf("%s: %d %s", action, rec.Code, rec.Body.String())
		}
		var result metadataImportResult
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	var book, group int64
	if err := s.f.pool.QueryRow(t.Context(), `INSERT INTO mailbox_addressbooks(tenant_id,mailbox_id,name) VALUES($1,$2,'Peers') RETURNING id`, s.tenant, s.box).Scan(&book); err != nil {
		t.Fatal(err)
	}
	if err := s.f.pool.QueryRow(t.Context(), `INSERT INTO mailbox_contact_groups(tenant_id,mailbox_id,addressbook_id,name) VALUES($1,$2,$3,'Friends') RETURNING id`, s.tenant, s.box, book).Scan(&group); err != nil {
		t.Fatal(err)
	}
	in := metadataImportRequest{Kind: "contacts", Format: "vcf", Mode: "skip", GroupID: group, Content: "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Alex\r\nEMAIL:alex@example.test\r\nEND:VCARD\r\n"}
	preview := send(in, "preview", "", 200)
	if preview.Valid != 1 {
		t.Fatalf("preview %+v", preview)
	}
	in.Digest = preview.Digest
	wrong := in
	wrong.GroupID = 0
	send(wrong, "commit", "contacts-1", 409)
	if result := send(in, "commit", "contacts-1", 200); result.Added != 1 {
		t.Fatalf("import %+v", result)
	}
	send(in, "commit", "contacts-1", 200)
	if result := send(in, "commit", "contacts-2", 200); result.Skipped != 1 {
		t.Fatalf("duplicate %+v", result)
	}
	if s.count(`SELECT count(*) FROM mailbox_contact_group_members m JOIN mailbox_contacts c ON c.id=m.contact_id WHERE m.group_id=$1 AND c.addressbook_id=$2`, group, book) != 1 {
		t.Fatal("expected one membership")
	}
	cal := metadataImportRequest{Kind: "calendar", Format: "ics", Mode: "skip", CalendarID: s.cal, Content: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:import-1\r\nSUMMARY:Imported\r\nORGANIZER:mailto:lead@example.test\r\nATTENDEE:mailto:attendee@example.test\r\nDTSTART:20261221T100000Z\r\nDTEND:20261221T110000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"}
	preview = send(cal, "preview", "", 200)
	if preview.Valid != 1 || preview.Stripped != 2 {
		t.Fatalf("preview %+v", preview)
	}
	cal.Digest = preview.Digest
	if result := send(cal, "commit", "calendar-1", 200); result.Added != 1 || result.Stripped != 2 {
		t.Fatalf("import %+v", result)
	}
	s.exec(`UPDATE workspace.dav_sources SET direction='pull' WHERE id=$1`, s.link)
	send(cal, "commit", "calendar-2", 403)
}

func TestWorkspaceExplicitInvitationVersion(t *testing.T) {
	store := &fakeCalendarStore{}
	seedInvitedEvent(t, store)
	submit := &fakeInvitationSubmitter{}
	r, _, _ := invitationHandler(t, store, submit)
	path := "/api/v1/mailbox/calendars/events/42/invitations"
	for _, test := range []struct {
		body   string
		status int
	}{{`{"version":1}`, 400}, {`{"version":999,"confirm":true}`, 409}, {`{"version":1,"confirm":true,"method":"request"}`, 202}} {
		rec := invitationRequest(r, "POST", path, test.body)
		if rec.Code != test.status {
			t.Fatalf("%s: %d %s", test.body, rec.Code, rec.Body.String())
		}
	}
	if len(submit.calls) != 2 {
		t.Fatalf("calls=%d", len(submit.calls))
	}
}

func TestWorkspaceTaskDateAndReminderPG(t *testing.T) {
	s := newSchedHTTP(t, "none")
	svc := workspace.NewService(workspace.NewPGStore(s.f.pool.Pool))
	ctx := t.Context()
	zone := "Asia/Shanghai"
	loc, err := time.LoadLocation(zone)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().In(loc)
	yesterday := now.AddDate(0, 0, -1).Format(time.DateOnly)
	today := now.Format(time.DateOnly)
	first, err := svc.CreateTask(ctx, workspace.CreateTaskInput{TenantID: s.tenant, CreatorMailboxID: s.box, Title: "Task", DueDate: &yesterday, DueTimezone: &zone})
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.CreateTaskFromEmail(ctx, workspace.CreateTaskFromEmailInput{TenantID: s.tenant, CreatorMailboxID: s.box, SourceFolder: "INBOX", SourceMessageUID: 7, SourceSubject: "From email", DueDate: &today, DueTimezone: &zone})
	if err != nil {
		t.Fatal(err)
	}
	for _, task := range []*workspace.Task{first, second} {
		var queued time.Time
		if err := s.f.pool.QueryRow(ctx, `SELECT next_attempt_at FROM integration.outbox_events WHERE tenant_id=$1 AND event_type='workspace.notification.task_due' AND (payload->>'resource_id')::bigint=$2`, s.tenant, task.ID).Scan(&queued); err != nil {
			t.Fatal(err)
		}
		if task.DueAt == nil || !queued.Equal(*task.DueAt) || queued.In(loc).Format("2006-01-02 15:04:05") != task.DueDate+" 23:59:59" || task.DueTimezone != zone {
			t.Fatalf("deadline %+v queued %s", task, queued)
		}
	}
	// Changing the viewer's day boundaries does not move a zoned calendar date.
	for _, offset := range []int{-12, 0, 8, 14} {
		viewer := now.In(time.FixedZone("viewer", offset*3600))
		start := time.Date(viewer.Year(), viewer.Month(), viewer.Day(), 0, 0, 0, 0, viewer.Location())
		summary, err := svc.TaskSummary(ctx, s.tenant, s.box, start, start.AddDate(0, 0, 1))
		if err != nil || summary.Open != 2 || summary.Overdue != 1 || !summary.PastDue || len(summary.Tasks) != 2 || summary.Tasks[0].ID != first.ID || summary.Tasks[1].DueDate != today {
			t.Fatalf("viewer %d: %+v %v", offset, summary, err)
		}
	}
	exact := time.Date(2026, 12, 18, 23, 59, 59, 0, time.UTC)
	legacy, err := svc.UpdateTask(ctx, s.tenant, s.box, first.ID, workspace.UpdateTaskInput{DueAt: &exact})
	if err != nil || legacy.DueDate != "" || legacy.DueTimezone != "" {
		t.Fatalf("legacy: %+v %v", legacy, err)
	}
	title := "Only title"
	changed, err := svc.UpdateTask(ctx, s.tenant, s.box, first.ID, workspace.UpdateTaskInput{Title: &title})
	if err != nil || !changed.DueAt.Equal(exact) || changed.DueDate != "" {
		t.Fatalf("preserve: %+v %v", changed, err)
	}
	if _, err := svc.UpdateTask(ctx, s.tenant, s.box, first.ID, workspace.UpdateTaskInput{ExpectedUpdatedAt: &legacy.UpdatedAt, DueDate: &today, DueTimezone: &zone}); !errors.Is(err, workspace.ErrConflict) {
		t.Fatalf("stale conversion: %v", err)
	}
	if _, err := svc.UpdateTask(ctx, s.tenant, s.box, first.ID, workspace.UpdateTaskInput{ExpectedUpdatedAt: &changed.UpdatedAt, DueDate: &today, DueTimezone: &zone}); err != nil {
		t.Fatal(err)
	}
	if task, err := svc.UpdateTask(ctx, s.tenant, s.box, first.ID, workspace.UpdateTaskInput{ClearDueAt: true}); err != nil || task.DueAt != nil || task.DueDate != "" {
		t.Fatalf("clear: %+v %v", task, err)
	}
}
