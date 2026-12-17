package engine

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	appcollab "github.com/bushixiucai/urmail/internal/collab"
	"github.com/bushixiucai/urmail/internal/services/workspace/sync/synctypes"
)

func (e *Engine) cancelQueued(ctx context.Context, tx pgx.Tx, l *Link, o *OutboxRow) error {
	if len(o.ConfirmIDs) == 0 {
		return nil
	}
	c, ok := e.gate.(NotificationCanceller)
	if !ok {
		return synctypes.ErrUndoExpired
	}
	// A delivery already attempted cannot be withdrawn. Serialize with ledger
	// transitions so a response cannot claim cancellation after dispatch.
	rows, err := tx.Query(ctx, `SELECT status,sender_mode FROM workspace.sync_notify_ledger WHERE tenant_id=$1 AND mailbox_id=$2 AND source_id=$3 AND confirm_id=ANY($4) FOR UPDATE`, l.TenantID, l.MailboxID, l.ID, o.ConfirmIDs)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var status, mode string
		if err := rows.Scan(&status, &mode); err != nil {
			return err
		}
		if status != "planned" && status != "cancelled" && (status != "unknown" || mode != "none") {
			return synctypes.ErrUndoExpired
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	_, err = c.CancelNotifications(ctx, tx, synctypes.Owner{TenantID: l.TenantID, MailboxID: l.MailboxID}, o.ConfirmIDs)
	return err
}

type scheduledUndo struct {
	row   *OutboxRow
	local *localItem
	item  *Item
	role  *splitRole
}

func (r *runCtx) lockScheduledUndo(ctx context.Context, tx pgx.Tx, o *OutboxRow) (scheduledUndo, error) {
	l := r.l
	var u scheduledUndo
	if o.Kind != synctypes.KindCalendar || o.OpHint != "upsert" || o.Status != OutboxPending || len(o.ConfirmIDs) == 0 || o.Attempts != 0 || len(o.Intent) > 0 {
		return u, synctypes.ErrUndoExpired
	}
	local, err := loadLocal(ctx, tx, o.Kind, l.TenantID, l.MailboxID, o.LocalID, true)
	if errors.Is(err, pgx.ErrNoRows) {
		return u, synctypes.ErrUndoExpired
	}
	if err != nil {
		return u, err
	}
	if local.Version != o.LocalVersion || local.Deleted || local.CollectionID != l.CollectionID {
		return u, synctypes.ErrUndoExpired
	}
	item, _, err := getItemByResource(ctx, tx, l.ID, o.LocalID, true)
	if err != nil {
		return u, err
	}
	var created, valid bool
	err = tx.QueryRow(ctx, `SELECT coalesce(bool_or((op='create' OR notify_plan->>'unpublished'='true') AND event_uid=$5),false),
 coalesce(bool_or(notify_plan->>'undo_gen'=$6 AND ((op='create' AND event_uid=$5) OR event_id=$7)),false) AND $8::timestamptz>clock_timestamp()
 FROM workspace.sync_confirmations WHERE tenant_id=$1 AND mailbox_id=$2 AND source_id=$3 AND id=ANY($4) AND consumed_at IS NOT NULL`,
		l.TenantID, l.MailboxID, l.ID, o.ConfirmIDs, local.UID, itoa(o.DirtyGen), o.LocalID, o.NotBefore).Scan(&created, &valid)
	if err != nil {
		return u, err
	}
	if !valid || created && (item != nil && item.State != ItemPendingCreate) || !created && (item == nil || len(item.RemoteRaw) == 0) {
		return u, synctypes.ErrUndoExpired
	}
	role, _, err := r.splitRoleOf(ctx, tx, o, local)
	return scheduledUndo{row: o, local: local, item: item, role: role}, err
}

func (e *Engine) undoSchedule(ctx context.Context, tx pgx.Tx, l *Link, o *OutboxRow) error {
	r := runCtx{l: l, e: e}
	u, err := r.lockScheduledUndo(ctx, tx, o)
	if err != nil {
		return err
	}
	changes := []scheduledUndo{u}
	if role := u.role; role != nil {
		other, found, err := getOutbox(ctx, tx, l.ID, l.Kind, role.PairID, true)
		if err != nil {
			return err
		}
		if !found {
			return synctypes.ErrUndoExpired
		}
		pair, err := r.lockScheduledUndo(ctx, tx, other)
		if err != nil {
			return err
		}
		if pair.role == nil || pair.role.PairID != o.LocalID || pair.role.Batch != role.Batch || pair.role.Role == role.Role {
			return synctypes.ErrUndoExpired
		}
		changes = append(changes, pair)
	}
	p := appcollab.Principal{TenantID: l.TenantID, MailboxID: l.MailboxID}
	for _, change := range changes {
		if err := e.cancelQueued(ctx, tx, l, change.row); err != nil {
			return err
		}
		it, cur := change.item, change.local
		if it == nil || it.State == ItemPendingCreate {
			// Emit a device tombstone, then remove the never-published draft. Do not
			// leave a restorable trash entry that could send the abandoned invitation.
			ver, err := writeLocalDelete(ctx, tx, p, cur)
			if err != nil {
				return err
			}
			if it != nil {
				if _, err := tx.Exec(ctx, `DELETE FROM workspace.dav_source_items WHERE id=$1`, it.ID); err != nil {
					return err
				}
			}
			tag, err := tx.Exec(ctx, `DELETE FROM public.mailbox_events WHERE tenant_id=$1 AND mailbox_id=$2 AND id=$3 AND version=$4 AND deleted_at IS NOT NULL`, l.TenantID, l.MailboxID, cur.ID, ver)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return synctypes.ErrUndoExpired
			}
		} else {
			m, err := parseRemote(l.Kind, it.RemoteRaw)
			if err != nil || m.Event == nil {
				return synctypes.ErrUndoExpired
			}
			ver, err := writeLocalUpdate(ctx, tx, p, cur, m)
			if err != nil {
				return err
			}
			restored, err := loadLocal(ctx, tx, l.Kind, l.TenantID, l.MailboxID, cur.ID, false)
			if err != nil {
				return err
			}
			it.State, it.BaseVersion, it.BaseModelDigest, it.LastErrorCode = ItemSynced, ver, restored.Digest, ""
			if err := updateItem(ctx, tx, it); err != nil {
				return err
			}
		}
		if err := deleteOutbox(ctx, tx, l.ID, l.Kind, cur.ID); err != nil {
			return err
		}
	}
	return nil
}

// Keep unsent edits visible without letting a repair run recreate an outbound
// operation. A fresh, confirmed edit replaces this held plan in sched.Record.
func retainMergedSchedule(ctx context.Context, tx pgx.Tx, l *Link, o *OutboxRow, local *localItem, ver int64) error {
	r := runCtx{l: l}
	role, _, err := r.splitRoleOf(ctx, tx, o, local)
	if err != nil {
		return err
	}
	if role != nil {
		// A split must never lose one half of its prerequisite pair.
		return synctypes.ErrUndoExpired
	}
	tag, err := tx.Exec(ctx, `UPDATE workspace.sync_outbox SET status='held',hold_reason='SCHED_REBASE',op_hint='upsert',
  local_version=$3,dirty_gen=dirty_gen+1,not_before=now(),approved_delete_gen=NULL,approved_delete_epoch=NULL,
  approved_delete_etag=NULL,approved_delete_path=NULL
 WHERE id=$1 AND source_id=$2 AND dirty_gen=$4 AND op_hint='delete'`, o.ID, l.ID, ver, o.DirtyGen)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return synctypes.ErrUndoExpired
	}
	_, err = tx.Exec(ctx, `UPDATE workspace.dav_source_items SET item_state='held_sched'
 WHERE source_id=$1 AND resource_id=$2 AND item_state NOT IN ('pending_create','deleted')`, l.ID, o.LocalID)
	return err
}
