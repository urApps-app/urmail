package mailboxschedule

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/store"
	"github.com/bushixiucai/urmail/internal/testdb"
)

func TestScheduleAuditOutageNeverRequeuesSMTP(t *testing.T) {
	p, q, tenant, mailbox := scheduleDatabase(t)
	ctx := t.Context()
	row := createDueSchedule(t, q, tenant, mailbox, 42)
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `LOCK TABLE public.audit_logs IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	submit := &fakeSubmitter{}
	w := NewWorker(Options{Store: q, Secrets: fakeSecrets{plain: "password"}, Dialer: fakeDialer{&fakeIMAP{validity: 9}}, Submitter: submit})
	task, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if worked, stepErr := w.Step(task); stepErr != nil || !worked || submit.calls != 1 {
		t.Fatalf("worked=%t SMTP=%d err=%v", worked, submit.calls, stepErr)
	}
	retry, stop := context.WithTimeout(ctx, 100*time.Millisecond)
	defer stop()
	if _, err = q.PlatformDrainScheduledAudit(retry); err == nil {
		t.Fatal("audit insert succeeded despite lock")
	}
	var pending int
	if err = p.QueryRow(ctx, `SELECT count(*) FROM public.scheduled_audit_pending WHERE tenant_id=$1 AND schedule_id=$2`, tenant, row.ID).Scan(&pending); err != nil || pending != 2 {
		t.Fatalf("pending=%d err=%v", pending, err)
	}
	if err = tx.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	for _, want := range []int64{2, 0} {
		if n, e := q.PlatformDrainScheduledAudit(ctx); e != nil || n != want {
			t.Fatalf("drained=%d want=%d err=%v", n, want, e)
		}
	}
	if worked, stepErr := w.Step(ctx); stepErr != nil || worked || submit.calls != 1 {
		t.Fatalf("replayed SMTP %d worked=%t err=%v", submit.calls, worked, stepErr)
	}
	var outcomes []string
	if err = p.QueryRow(ctx, `SELECT array_agg(detail->>'outcome' ORDER BY id) FROM public.audit_logs WHERE target_type='mailbox_scheduled_send' AND tenant_id=$1 AND target_id=$2::bigint::text`, tenant, row.ID).Scan(&outcomes); err != nil || len(outcomes) != 3 || outcomes[0] != "queued" || outcomes[1] != "accepted_copy_pending" || outcomes[2] != "copy_saved" {
		t.Fatalf("outcomes=%v err=%v", outcomes, err)
	}
}

func TestScheduleAuditStateTransitionsAndCopyOrigin(t *testing.T) {
	p, q, tenant, box := scheduleDatabase(t)
	ctx := t.Context()
	first := createDueSchedule(t, q, tenant, box, 1)
	for _, set := range []string{"send_at=send_at+interval '1 minute'", "status='preparing'", "status='pending'", "status='review'", "status='pending'", "status='submitting'", "status='uncertain'", "status='cancelled'", "status='cancelled'"} { //nolint:misspell // Persisted state.
		if _, err := p.Exec(ctx, "UPDATE mailbox_scheduled_sends SET "+set+" WHERE id=$1", first.ID); err != nil {
			t.Fatal(err)
		}
	}
	var outcomes []string
	err := p.QueryRow(ctx, `SELECT array_agg(detail->>'outcome' ORDER BY id) FROM audit_logs WHERE target_type='mailbox_scheduled_send' AND tenant_id=$1 AND target_id=$2::bigint::text`, tenant, first.ID).Scan(&outcomes)
	if err != nil || !slices.Equal(outcomes, []string{"queued", "rescheduled", "retrying", "review_required", "reconfirmed", "delivery_uncertain", "acknowledged"}) {
		t.Fatalf("outcomes=%v err=%v", outcomes, err)
	}
	for i, actor := range []string{"mailbox", "system"} {
		row := createDueSchedule(t, q, tenant, box, int64(i+2))
		if _, err = p.Exec(ctx, `UPDATE mailbox_scheduled_sends SET status='sent',sent_copy_state='pending',sent_raw_secret='sealed',copy_pending_since=now() WHERE id=$1`, row.ID); err != nil {
			t.Fatal(err)
		}
		claim, e := q.PlatformClaimOwnedScheduledSentCopy(ctx, store.PlatformClaimOwnedScheduledSentCopyParams{TenantID: tenant, MailboxID: box, ID: row.ID})
		if e != nil {
			t.Fatal(e)
		}
		if actor == "system" {
			if _, err = p.Exec(ctx, `UPDATE mailbox_scheduled_sends SET lease_until=now()-interval '1 minute' WHERE id=$1`, row.ID); err != nil {
				t.Fatal(err)
			}
			if claim, e = q.PlatformClaimScheduledSentCopy(ctx); e != nil {
				t.Fatal(e)
			}
		}
		if _, err = q.PlatformCompleteScheduledSentCopy(ctx, store.PlatformCompleteScheduledSentCopyParams{TenantID: tenant, MailboxID: box, ID: row.ID, ClaimToken: claim.ClaimToken}); err != nil {
			t.Fatal(err)
		}
		var count int
		err = p.QueryRow(ctx, `SELECT count(*) FROM audit_logs WHERE action='mailbox.scheduled_send.sent_copy_repaired' AND tenant_id=$1 AND target_id=$2::bigint::text AND detail->>'actor_type'=$3 AND detail->>'outcome'='copy_repaired' AND detail->>'result'='complete'`, tenant, row.ID, actor).Scan(&count)
		if err != nil || count != 1 {
			t.Fatalf("actor=%s count=%d err=%v", actor, count, err)
		}
	}
}

func TestScheduleAuditDowngradeDrainsPendingAndRestrictsReceipts(t *testing.T) {
	ctx := t.Context()
	dsn := testdb.New(t)
	testdb.MigrateTo(t, dsn, 291)
	p, err := db.OpenPlatform(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	var protected int
	err = p.QueryRow(ctx, `SELECT count(*) FROM pg_class WHERE oid IN ('public.scheduled_audit_pending'::regclass,'workspace.notification_read_receipts'::regclass) AND relrowsecurity AND relforcerowsecurity AND NOT has_table_privilege('urmail_app',oid,'SELECT,UPDATE,DELETE,INSERT')`).Scan(&protected)
	if err != nil || protected != 2 {
		t.Fatalf("unprotected receipt table: count=%d err=%v", protected, err)
	}
	if _, err = p.Exec(ctx, `INSERT INTO public.scheduled_audit_pending(schedule_id,action,detail) VALUES(77,'mailbox.scheduled_send.failed','{"outcome":"stopped"}')`); err != nil {
		t.Fatal(err)
	}
	testdb.MigrateTo(t, dsn, 290)
	testdb.MigrateTo(t, dsn, 291)
	var n int
	err = p.QueryRow(ctx, `SELECT count(*) FROM audit_logs WHERE target_type='mailbox_scheduled_send' AND target_id='77' AND detail->>'outcome'='stopped'`).Scan(&n)
	if err != nil || n != 1 {
		t.Fatalf("restore lost or duplicated pending audit: %d %v", n, err)
	}
}
