package engine

import (
	"errors"
	"testing"

	"github.com/bushixiucai/urmail/internal/db"
)

func TestPullOnlyMemberPauseResume(t *testing.T) {
	v := newEnv(t, envOpts{noWritable: true})
	if err := v.e.Pause(v.ctx, v.owner, v.linkID, false); err != nil {
		t.Fatal(err)
	}
	if err := v.e.Resume(v.ctx, v.owner, v.linkID); err != nil {
		t.Fatal(err)
	}
	l, err := v.e.getLink(v.ctx, v.owner, v.linkID)
	if err != nil || l.Direction != "pull" || l.State != StateActive {
		t.Fatal("resume changed mirror ownership", err)
	}
}

func TestPauseScopeKeepsAttentionAndRechecksGeneration(t *testing.T) {
	v := newEnv(t, envOpts{})
	mustExec(v, "UPDATE workspace.dav_sources SET endpoint='provider://fixture/attention',sync_state='needs_attention',state_reason='RESTORE_RECONCILE' WHERE id=$1", v.linkID)
	var peer int64
	if err := v.pool.QueryRow(v.ctx, `INSERT INTO workspace.dav_sources(tenant_id,mailbox_id,kind,name,endpoint,credentials,collection_id,direction) VALUES(1,1,'calendar','peer','provider://fixture/active','x',999,'both') RETURNING id`).Scan(&peer); err != nil {
		t.Fatal(err)
	}
	n, err := v.e.AdminPausePlugin(v.ctx, 1, "fixture")
	if err != nil || n != 1 {
		t.Fatalf("paused=%d err=%v", n, err)
	}
	if st, reason := v.linkState(); st != StateNeedsAttention || reason != ReasonRestoreReconcile {
		t.Fatal(st, reason)
	}
	if err := v.e.resumeSelected(v.ctx, v.owner, peer, resumeOperator, 1); !errors.Is(err, ErrInvalidState) {
		t.Fatal("stale operator selection accepted", err)
	}
	if err := v.e.Resume(v.ctx, v.owner, peer); !errors.Is(err, ErrInvalidState) {
		t.Fatal("member undid operator pause", err)
	}
	n, err = v.e.AdminPausePlugin(v.ctx, 1, "fixture")
	if err != nil || n != 0 {
		t.Fatal(n, err)
	}
}

func TestRestorePreservesPauseOwnershipAndDeleteFence(t *testing.T) {
	v := newEnv(t, envOpts{})
	if err := v.e.Pause(v.ctx, v.owner, v.linkID, true); err != nil {
		t.Fatal(err)
	}
	mustExec(v, `INSERT INTO workspace.dav_sources(tenant_id,mailbox_id,kind,name,endpoint,credentials,collection_id,direction,sync_state,state_reason)
 VALUES(1,1,'calendar','peer','https://cal.fixture.example/paused','x',999,'both','paused','USER_PAUSE')`)
	before, err := v.e.getLink(v.ctx, v.owner, v.linkID)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.HoldRestoredSideEffects(v.ctx, v.pool.Config().ConnConfig.ConnString(), "pause-restore"); err != nil {
		t.Fatal(err)
	}
	after, err := v.e.getLink(v.ctx, v.owner, v.linkID)
	if err != nil || after.State != StatePaused || after.StateReason != ReasonAdminPause || !after.HoldDeletes || after.CursorEpoch <= before.CursorEpoch {
		t.Fatal("lost operator pause or delete fence", err)
	}
	if err := v.e.Resume(v.ctx, v.owner, v.linkID); !errors.Is(err, ErrInvalidState) {
		t.Fatal("member undid restored operator pause", err)
	}
	if n, err := v.e.CtlPause(v.ctx, CtlScope{All: true}, false, ""); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	var held bool
	if err := v.pool.QueryRow(v.ctx, `SELECT sync_state='paused' AND state_reason='USER_PAUSE' AND hold_deletes FROM workspace.dav_sources WHERE name='peer'`).Scan(&held); err != nil || !held {
		t.Fatal("lost member pause or delete fence", err)
	}
}
