package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
)

// Exercise actual scheduling previews, event writes and the versioned undo
// route. Both an unpushed create and an edit need a fresh plan after undo.
func TestUndoMergedSchedulePreservesMemberInput(t *testing.T) {
	for _, published := range []bool{false, true} {
		s := newSyncHandlerHTTP(t)
		id, ver := s.createGoverned("Initial", "bob@ext.test")
		path := fmt.Sprintf("%s/%d", evBase, id)
		update := func(version int64, title string) int64 {
			t.Helper()
			pv, rec := s.preview(path+"/sync-preview", fmt.Sprintf(`{"op":"update","version":%d,"changes":{"summary":%q}}`, version, title))
			if rec.Code != 200 || pv.Confirm == nil {
				t.Fatalf("update preview %d %s", rec.Code, rec.Body)
			}
			s.skipDwell()
			body := fmt.Sprintf(`{"version":%d,"summary":%q,"starts_at":"2027-02-01T09:00:00Z","ends_at":"2027-02-01T10:00:00Z","timezone":"UTC","attendees":["bob@ext.test"]}`, version, title)
			rec = s.do(http.MethodPut, path, withAck(body, ackJSON(pv, "")), map[string]string{evToken: pv.Confirm.Token})
			if rec.Code != 200 {
				t.Fatalf("update %d %s", rec.Code, rec.Body)
			}
			return int64(s.count("SELECT version FROM mailbox_events WHERE id=$1", id))
		}
		if published {
			if _, err := s.f.pool.Exec(t.Context(), `DELETE FROM workspace.sync_outbox WHERE source_id=$1 AND local_id=$2`, s.link, id); err != nil {
				t.Fatal(err)
			}
			if _, err := s.f.pool.Exec(t.Context(), `INSERT INTO workspace.dav_source_items(tenant_id,mailbox_id,source_id,upstream_path,content_digest,resource_id,base_version)
 VALUES($1,$2,$3,'old.ics','baseline',$4,$5)`, s.tenant, s.box, s.link, id, ver); err != nil {
				t.Fatal(err)
			}
			ver = update(ver, "Unsynced")
		}
		pv, rec := s.preview(path+"/sync-preview", fmt.Sprintf(`{"op":"delete","version":%d}`, ver))
		if rec.Code != 200 || pv.Confirm == nil {
			t.Fatal(rec.Code, rec.Body)
		}
		s.skipDwell()
		rec = s.do(http.MethodDelete, fmt.Sprintf("%s?version=%d", path, ver), `{"sync_ack":`+ackJSON(pv, "")+`}`, map[string]string{evToken: pv.Confirm.Token})
		if rec.Code != 200 {
			t.Fatal(rec.Code, rec.Body)
		}
		var out struct {
			ID  int64 `json:"outbox_id"`
			Gen int64 `json:"undo_version"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || out.Gen != 2 {
			t.Fatal(err, rec.Body)
		}
		undo := fmt.Sprintf("/api/v1/workspace/sync/outbox/%d/undo", out.ID)
		if rec := s.call(http.MethodPost, undo, "{}", s.member()); rec.Code == 200 {
			t.Fatal("unversioned merged undo accepted")
		}
		receipt := fmt.Sprintf(`{"undo_version":%d}`, out.Gen)
		rec = s.call(http.MethodPost, undo, receipt, s.member())
		if rec.Code != 200 {
			t.Fatal(rec.Code, rec.Body)
		}
		expected := "Initial"
		if published {
			expected = "Unsynced"
		}
		if s.count("SELECT count(*) FROM mailbox_events WHERE id=$1 AND deleted_at IS NULL AND summary=$2", id, expected) != 1 {
			t.Fatal("lost member edits")
		}
		if s.count("SELECT count(*) FROM workspace.sync_outbox WHERE id=$1 AND status='held' AND hold_reason='SCHED_REBASE' AND op_hint='upsert'", out.ID) != 1 {
			t.Fatal("unreviewed restore is not held")
		}
		if s.count(`SELECT count(*) FROM workspace.sync_confirmations c JOIN workspace.sync_outbox o ON c.id=ANY(o.confirm_ids)
  WHERE o.id=$1 AND (c.notify_plan ? 'recipients' OR c.notify_plan ? 'cred')`, out.ID) != 0 {
			t.Fatal("withdrawn plan retains sensitive fields")
		}
		version := int64(s.count("SELECT version FROM mailbox_events WHERE id=$1", id))
		update(version, "Reconfirmed")
		if s.count(`SELECT count(*) FROM workspace.sync_outbox o JOIN workspace.sync_confirmations c ON c.id=ANY(o.confirm_ids)
  WHERE o.id=$1 AND o.status='pending' AND cardinality(o.confirm_ids)=1 AND (c.notify_plan->>'undo_gen')::bigint=o.dirty_gen AND c.notify_plan ? 'recipients'`, out.ID) != 1 {
			t.Fatal("fresh confirmation did not supersede old plans")
		}
		if rec := s.call(http.MethodPost, undo, receipt, s.member()); rec.Code == 200 {
			t.Fatal("old undo receipt withdrew reconfirmed event")
		}
		if !published {
			gen := s.count("SELECT dirty_gen FROM workspace.sync_outbox WHERE id=$1", out.ID)
			rec = s.call(http.MethodPost, undo, fmt.Sprintf(`{"undo_version":%d}`, gen), s.member())
			if rec.Code != 200 || s.count("SELECT count(*) FROM mailbox_events WHERE id=$1", id) != 0 {
				t.Fatal("new receipt did not withdraw unpublished event", rec.Code, rec.Body)
			}
		}
	}
}
