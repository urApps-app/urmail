package mailboxschedule

import (
	"context"
	"testing"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/store"
)

func TestWorkerDelegatedRevocationAndPolicy(t *testing.T) {
	for _, tc := range []struct {
		name     string
		revokeAt int
		reject   bool
		status   string
		calls    int
	}{
		{"allowed", 0, false, "sent", 1},
		{"revoked", 1, false, "failed", 0},
		{"revoked before submission", 2, false, "failed", 0},
		{"policy changed", 0, true, "failed", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w, st, _, smtp := workerFixture()
			st.row.IdempotencyKey = DelegatedPrefix("telegram", 37) + "intent_1"
			checks, hooks := 0, 0
			w.opts.DelegatedAllowed = func(_ context.Context, _ *db.Pool, plugin string, link, box int64) (bool, error) {
				checks++
				if plugin != "telegram" || link != 37 || box != st.row.MailboxID {
					t.Error("wrong binding")
				}
				return checks != tc.revokeAt, nil
			}
			w.opts.BeforeSend = func(context.Context, mailbox.Session, *mailbox.Outgoing) (bool, bool) {
				hooks++
				return !tc.reject, false
			}
			if _, err := w.Step(context.Background()); err != nil {
				t.Fatal(err)
			}
			if smtp.calls != tc.calls || st.row.Status != tc.status || hooks > 1 || tc.revokeAt != 1 && hooks != 1 {
				t.Fatalf("status=%q calls=%d checks=%d hooks=%d", st.row.Status, smtp.calls, checks, hooks)
			}
		})
	}
}

func TestScheduleActiveHistoryAndFailureNotice(t *testing.T) {
	p, q, tenant, box := scheduleDatabase(t)
	ctx := context.Background()
	row := createDueSchedule(t, q, tenant, box, 1)
	for i := 2; i <= 103; i++ {
		createDueSchedule(t, q, tenant, box, int64(i))
	}
	if _, err := p.Exec(ctx, "UPDATE mailbox_scheduled_sends SET status='failed' WHERE tenant_id=$1 AND mailbox_id=$2 AND id<>$3", tenant, box, row.ID); err != nil {
		t.Fatal(err)
	}
	arg := store.PlatformListMailboxScheduledSendsEnrichedParams{TenantID: tenant, MailboxID: box, ViewGroup: "active", PageLimit: 51}
	rows, err := q.PlatformListMailboxScheduledSendsEnriched(ctx, arg)
	if err != nil || len(rows) != 1 || rows[0].ID != row.ID {
		t.Fatalf("active=%d err=%v", len(rows), err)
	}
	arg.ViewGroup = "history"
	rows, err = q.PlatformListMailboxScheduledSendsEnriched(ctx, arg)
	if err != nil || len(rows) != 51 {
		t.Fatalf("history=%d err=%v", len(rows), err)
	}
	arg.ScheduleID = rows[0].ID
	rows, err = q.PlatformListMailboxScheduledSendsEnriched(ctx, arg)
	if err != nil || len(rows) != 1 || rows[0].ID != arg.ScheduleID {
		t.Fatalf("id=%d err=%v", len(rows), err)
	}
	var notices int
	if err = p.QueryRow(ctx, "SELECT count(*) FROM workspace.notifications WHERE tenant_id=$1 AND mailbox_id=$2 AND source_app='core:mail' AND type_id='mail.schedule_failed'", tenant, box).Scan(&notices); err != nil || notices != 102 {
		t.Fatalf("notices=%d err=%v", notices, err)
	}
}
