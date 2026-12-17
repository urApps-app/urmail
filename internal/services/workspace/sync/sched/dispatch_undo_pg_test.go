package sched

import (
	"context"
	"errors"
	"testing"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/services/workspace/sync/synctypes"
	"github.com/bushixiucai/urmail/internal/testsupport/davfixture"
)

type cancellationAtSend struct {
	svc    *Service
	ids    []int64
	calls  int
	result error
}

func (s *cancellationAtSend) Send(ctx context.Context, o synctypes.Owner, _ Message) error {
	s.calls++
	tx, err := s.svc.Pool.MailboxTx(ctx, o.TenantID, o.MailboxID)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	_, s.result = s.svc.CancelNotifications(ctx, tx, o, s.ids)
	return nil
}

func TestDispatchReservationRejectsConcurrentUndo(t *testing.T) {
	m := newMini(t, davfixture.SchedNone)
	m.createMeeting(bobRemote)
	sender := &cancellationAtSend{svc: m.e.svc, ids: m.outbox()[0].confirm}
	m.e.svc.Sender = sender
	m.repeatAfter = true
	m.drain()
	if sender.calls != 1 || !errors.Is(sender.result, synctypes.ErrUndoExpired) || m.ledgerStatuses()["sent_client"] != 1 {
		t.Fatalf("calls=%d cancellation=%v ledger=%v", sender.calls, sender.result, m.ledgerStatuses())
	}
}

func TestRestoreWithdrawsServerNotificationBeforeReplay(t *testing.T) {
	m := newMini(t, davfixture.SchedAuto)
	id := m.createMeeting(bobRemote)
	if err := m.remove(id); err != nil {
		t.Fatal(err)
	}
	if err := db.HoldRestoredSideEffects(t.Context(), m.e.platform.Config().ConnConfig.ConnString(), "schedule-restore"); err != nil {
		t.Fatal(err)
	}
	if n := m.e.count(`SELECT count(*) FROM workspace.sync_outbox WHERE status='held' AND hold_reason='SCHED_REBASE' AND op_hint='delete'`); n != 1 {
		t.Fatalf("delete not isolated: %d", n)
	}
	if n := m.e.count(`SELECT count(*) FROM workspace.sync_confirmations WHERE notify_plan ? 'recipients' OR notify_plan ? 'cred'`); n != 0 {
		t.Fatal("restored credentials and recipients are still live")
	}
	// The harness deliberately bypasses hold status, exercising the second fence.
	m.drain()
	if len(m.holds) != 1 || m.holds[0] != "SCHED_REBASE" || len(m.fx.ITIPLog()) > 0 || len(m.sink.Sent()) > 0 {
		t.Fatal("restored invitation escaped its fence", m.holds)
	}
}
