package engine

import (
	"errors"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5"

	appcollab "github.com/bushixiucai/urmail/internal/collab"
)

func prepareDeleteReview(t *testing.T, n int) (*testEnv, string, DeletePreview, int64) {
	t.Helper()
	v := newEnv(t, envOpts{})
	for i := range n + 5 {
		v.seedRemote(fmt.Sprintf("e%d.ics", i), v.ics(fmt.Sprintf("uid-%d", i), fmt.Sprintf("Item %d", i)))
	}
	v.runOK()
	rows := v.localRows()
	if len(rows) != n+5 {
		t.Fatalf("expected %d local rows, got %d", n+5, len(rows))
	}
	for _, row := range rows[:n] {
		v.memberDelete(row.ID)
	}
	v.settle(2)
	var id int64
	if err := v.pool.QueryRow(v.ctx, "SELECT id FROM workspace.sync_outbox WHERE source_id=$1 AND status='held' ORDER BY id LIMIT 1", v.linkID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	issue := "o" + itoa(id)
	p, err := v.e.PreviewDeletes(v.ctx, v.owner, issue)
	if err != nil || p.Count != n || len(p.Items) != n || len(v.calls("delete")) != 0 {
		t.Fatalf("expected all %d items and no dispatch, got %d items and %d calls: %v", n, p.Count, len(v.calls("delete")), err)
	}
	return v, issue, p, rows[n].ID
}

func TestDeleteApprovalReauthAcrossPushPages(t *testing.T) {
	v, issue, p, _ := prepareDeleteReview(t, 201)
	if !p.NeedsReauth {
		t.Fatal("push pagination bypassed reauthentication")
	}
	if err := v.e.ConfirmDeletes(v.ctx, v.owner, issue, p.Digest, false); !errors.Is(err, ErrInvalidState) {
		t.Fatalf("approval without reauthentication: %v", err)
	}
	if err := v.e.ConfirmDeletes(v.ctx, v.owner, issue, p.Digest, true); err != nil {
		t.Fatal(err)
	}
	if v.outboxCount(OutboxPending) != 201 {
		t.Fatal("incomplete approval")
	}
}

func TestDeleteApprovalRejectsNewMemberDeletion(t *testing.T) {
	v, issue, p, next := prepareDeleteReview(t, 25)
	v.memberDelete(next)
	if err := v.e.ConfirmDeletes(v.ctx, v.owner, issue, p.Digest, false); !errors.Is(err, ErrInvalidState) {
		t.Fatalf("stale approval: %v", err)
	}
	v.settle(2)
	if len(v.calls("delete")) != 0 || len(v.remoteItems()) != 30 {
		t.Fatal("stale approval sent upstream deletes")
	}
	refreshed, err := v.e.PreviewDeletes(v.ctx, v.owner, issue)
	if err != nil || refreshed.Count != 26 || refreshed.Digest == p.Digest {
		t.Fatalf("new preview covered %d rows: %v", refreshed.Count, err)
	}
}

func TestDeleteApprovalRechecksAfterPreparation(t *testing.T) {
	v := newEnv(t, envOpts{})
	v.seedRemote("one.ics", v.ics("uid-a", "Item A"))
	v.runOK()
	row := v.localRows()[0]
	v.memberDelete(row.ID)
	mustExec(v, "UPDATE workspace.sync_outbox SET status='held', hold_reason='MASS_DELETE' WHERE local_id=$1", row.ID)
	if err := confirmTestBatch(t, v, "outbound"); err != nil {
		t.Fatal(err)
	}
	v.release()
	l, err := v.e.getLink(v.ctx, v.owner, v.linkID)
	if err != nil {
		t.Fatal(err)
	}
	r := &runCtx{e: v.e, l: l, ad: v.ad, counts: map[string]int{}}
	rows, err := r.dueOutbox(v.ctx)
	if err != nil || len(rows) != 1 {
		t.Fatal(len(rows), err)
	}
	o := rows[0]
	var prep pushPrep
	if err := v.e.fencedTx(v.ctx, l, func(tx pgx.Tx) error {
		var err error
		prep, err = r.preparePush(v.ctx, tx, o)
		return err
	}); err != nil || prep.skip || prep.op != "delete" {
		t.Fatal(prep.skip, prep.op, err)
	}
	err = v.withTx(func(_ appcollab.Service, tx pgx.Tx) error {
		cur, err := loadLocal(v.ctx, tx, v.kind, 1, 1, row.ID, true)
		if err != nil {
			return err
		}
		_, err = writeLocalRestore(v.ctx, tx, appcollab.Principal{TenantID: 1, MailboxID: 1}, cur)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	var op string
	var gen int64
	if err := v.pool.QueryRow(v.ctx, "SELECT op_hint,dirty_gen FROM workspace.sync_outbox WHERE id=$1", o.ID).Scan(&op, &gen); err != nil {
		t.Fatal(err)
	}
	if gen <= o.DirtyGen || op != "upsert" {
		t.Fatal("member restore did not supersede prepared deletion")
	}
	ok, _, err := r.send(v.ctx, o, prep)
	if err != nil || ok || len(v.calls("delete")) > 0 || len(v.remoteItems()) != 1 || v.outboxCount(OutboxPending) != 1 {
		t.Fatal("deleted after restore", len(v.calls("delete")), ok, err)
	}
}
