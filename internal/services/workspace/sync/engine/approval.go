package engine

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/services/workspace/sync/synctypes"
)

// DeletePreview is the complete batch, independent of issue list pagination.
// Private destination identifiers, ETags and upstream paths stay on the server.
type DeletePreview struct {
	SourceID     int64             `json:"source_id"`
	Source       string            `json:"source"`
	Direction    string            `json:"direction"`
	CollectionID int64             `json:"collection_id"`
	Kind         synctypes.Kind    `json:"kind"`
	Items        []DeleteCandidate `json:"items"`
	Count        int               `json:"count"`
	NeedsReauth  bool              `json:"needs_reauth"`
	Digest       string            `json:"digest"`
}

// DeleteCandidate shows one affected item without exposing upstream credentials.
type DeleteCandidate struct {
	ID        int64  `json:"id"`
	LocalID   int64  `json:"local_id"`
	Title     string `json:"title"`
	MayNotify bool   `json:"may_notify"`
	key, etag string
	gen       int64
}

func (e *Engine) deleteSource(ctx context.Context, owner synctypes.Owner, issue string) (int64, int64, error) {
	if len(issue) < 2 {
		return 0, 0, ErrNotFound
	}
	n, err := strconv.ParseInt(issue[1:], 10, 64)
	if err != nil || n <= 0 {
		return 0, 0, ErrNotFound
	}
	if issue[0] == 'r' {
		return n, 0, nil
	}
	if issue[0] != 'o' {
		return 0, 0, ErrNotFound
	}
	var id int64
	err = e.pool.QueryRow(ctx, `SELECT source_id FROM workspace.sync_outbox WHERE id=$1 AND tenant_id=$2 AND mailbox_id=$3
 AND status='held' AND op_hint='delete' AND hold_reason IN ('MASS_DELETE','RESTORE')`, n, owner.TenantID, owner.MailboxID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, 0, ErrNotFound
	}
	return id, n, err
}

func deleteBatch(ctx context.Context, tx pgx.Tx, l *Link, anchor int64, inbound []int64) (DeletePreview, error) {
	p := DeletePreview{SourceID: l.ID, Source: l.Name, Kind: l.Kind, CollectionID: l.CollectionID, Direction: "outbound"}
	// Lock the authoritative rows in ID order. Include the actual local revision
	// as well as the revision captured when the work was queued.
	q := `SELECT o.id,o.local_id,o.dirty_gen,coalesce(i.upstream_path,''),coalesce(i.remote_etag,''),
 coalesce(cardinality(o.confirm_ids)>0,false) OR coalesce(i.attendee_count>0,false),
 jsonb_build_array(o.local_version,o.hold_reason,o.confirm_ids,i.id,i.base_version,i.content_digest,o.not_before)::text`
	from := ` FROM workspace.sync_outbox o LEFT JOIN workspace.dav_source_items i ON i.source_id=o.source_id AND i.resource_id=o.local_id
 `
	where := ` WHERE o.source_id=$1 AND o.tenant_id=$2 AND o.mailbox_id=$3 AND o.op_hint='delete'
 AND ((o.status='held' AND o.hold_reason IN ('MASS_DELETE','RESTORE')) OR
 (o.status IN ('pending','retry') AND (o.approved_delete_gen IS DISTINCT FROM o.dirty_gen OR o.approved_delete_epoch IS DISTINCT FROM $4)))
 ORDER BY o.id FOR UPDATE OF o`
	args := []any{l.ID, l.TenantID, l.MailboxID, l.CursorEpoch}
	alias := "o.local_id"
	if anchor == 0 {
		p.Direction = "inbound"
		q = `SELECT i.id,i.resource_id,coalesce(o.dirty_gen,0),i.upstream_path,i.remote_etag,false,
 jsonb_build_array(i.base_version,i.content_digest,i.item_state,o.id,o.local_version)::text`
		from = ` FROM workspace.dav_source_items i LEFT JOIN workspace.sync_outbox o ON o.source_id=i.source_id AND o.local_id=i.resource_id `
		where = ` WHERE i.source_id=$1 AND i.tenant_id=$2 AND i.mailbox_id=$3 AND i.id=ANY($4::bigint[])
 AND i.item_state NOT IN ('deleted','remote_gone','suppressed') ORDER BY i.id FOR UPDATE OF i`
		args[3] = inbound
		alias = "i.resource_id"
	}
	table, title := "public.mailbox_events", "summary"
	if l.Kind != synctypes.KindCalendar {
		table, title = "public.mailbox_contacts", "display_name"
	}
	rows, err := tx.Query(ctx, q+",coalesce(m."+title+",''),coalesce(m.version,0)"+from+"LEFT JOIN "+table+" m ON m.tenant_id=$2 AND m.mailbox_id=$3 AND m.id="+alias+where, args...)
	if err != nil {
		return p, err
	}
	defer rows.Close()
	var observation int64
	if anchor == 0 {
		observation = l.RemoteDeleteObservation
	}
	h := sha256.New()
	enc := json.NewEncoder(h)
	if err := enc.Encode([]any{l.TenantID, l.MailboxID, l.ID, l.Endpoint, l.Kind, l.Name, l.CollectionID, l.CursorEpoch, l.Direction, l.DeletePolicy, p.Direction, "delete", observation}); err != nil {
		return p, err
	}
	found := anchor == 0
	for rows.Next() {
		var c DeleteCandidate
		var revision string
		var version int64
		if err := rows.Scan(&c.ID, &c.LocalID, &c.gen, &c.key, &c.etag, &c.MayNotify, &revision, &c.Title, &version); err != nil {
			return p, err
		}
		found = found || c.ID == anchor
		if err := enc.Encode([]any{c, c.gen, c.key, c.etag, revision, version}); err != nil {
			return p, err
		}
		p.Items = append(p.Items, c)
	}
	if err := rows.Err(); err != nil {
		return p, err
	}
	p.Count = len(p.Items)
	if !found || p.Count == 0 || anchor == 0 && p.Count != len(inbound) {
		return p, ErrInvalidState
	}
	p.NeedsReauth = p.Count > MassDeleteReauthThreshold
	p.Digest = fmt.Sprintf("%x", h.Sum(nil))
	return p, nil
}

func (e *Engine) reviewDeletes(ctx context.Context, owner synctypes.Owner, issue, digest string, confirm, reauth bool) (DeletePreview, error) {
	var p DeletePreview
	id, anchor, err := e.deleteSource(ctx, owner, issue)
	if err != nil {
		return p, err
	}
	lock := e.undoExternal
	if confirm {
		lock = e.external
	}
	_, err = lock(ctx, owner, id, func(tx pgx.Tx, l *Link) error {
		reviewable := l.State == StateNeedsAttention && validEnum(l.StateReason, ReasonMassDeleteHold, ReasonRestoreReconcile, ReasonRemoteMassDelete)
		if l.State != StateActive && l.State != StateDegraded && !reviewable {
			return ErrInvalidState
		}
		if anchor != 0 {
			var valid bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM workspace.sync_outbox WHERE source_id=$1 AND id=$2
				AND status='held' AND op_hint='delete' AND hold_reason IN ('MASS_DELETE','RESTORE'))`, id, anchor).Scan(&valid); err != nil {
				return err
			}
			if !valid {
				return ErrInvalidState
			}
		}
		if anchor != 0 && !l.Writable() {
			return ErrNotWritable
		}
		if anchor == 0 && l.RemoteDeleteApproval != "" {
			return ErrInvalidState
		}
		pol, err := e.policy.Get(ctx, owner.TenantID)
		if err != nil {
			return err
		}
		dec, err := e.auth.Authorize(ctx, l, pol, e.switches())
		if err != nil {
			return err
		}
		if !dec.OK {
			return ErrNotWritable
		}
		p, err = deleteBatch(ctx, tx, l, anchor, l.PendingRemoteDeletes)
		if err != nil || !confirm {
			return err
		}
		if digest != p.Digest || p.NeedsReauth && !reauth {
			return ErrInvalidState
		}
		if anchor == 0 {
			_, err = tx.Exec(ctx, `UPDATE workspace.dav_sources SET remote_delete_approval=$2,stats=stats||'{"confirm_missing":true}'::jsonb WHERE id=$1`, id, digest)
			if err != nil {
				return err
			}
		} else {
			for _, c := range p.Items {
				tag, err := tx.Exec(ctx, `UPDATE workspace.sync_outbox SET status='pending',hold_reason='',
 approved_delete_gen=dirty_gen,approved_delete_epoch=$3,approved_delete_etag=$4,approved_delete_path=$5
 WHERE id=$1 AND source_id=$2 AND dirty_gen=$6 AND status IN ('held','pending','retry') AND op_hint='delete'`, c.ID, id, l.CursorEpoch, c.etag, c.key, c.gen)
				if err != nil {
					return err
				}
				if tag.RowsAffected() != 1 {
					return ErrInvalidState
				}
				if _, err := tx.Exec(ctx, `UPDATE workspace.dav_source_items SET item_state='pending_delete' WHERE source_id=$1 AND resource_id=$2 AND item_state='held_delete'`, id, c.LocalID); err != nil {
					return err
				}
			}
		}
		_, err = tx.Exec(ctx, `UPDATE workspace.dav_sources SET sync_state='active',state_reason='',failure_count=0,backoff_until=NULL,next_sync_at=now() WHERE id=$1`, id)
		return err
	})
	if err == nil && confirm {
		e.audit.Record(ctx, AuditEvent{TenantID: owner.TenantID, MailboxID: owner.MailboxID, Action: "sync.mass_delete.confirmed", TargetType: "sync_link", TargetID: itoa(id), Detail: map[string]any{"direction": p.Direction, "count": p.Count, "digest": p.Digest}})
	}
	return p, err
}

// PreviewDeletes loads the full batch containing an issue.
func (e *Engine) PreviewDeletes(ctx context.Context, owner synctypes.Owner, issue string) (DeletePreview, error) {
	return e.reviewDeletes(ctx, owner, issue, "", false, false)
}

// ConfirmDeletes queues only an unchanged and authorized batch.
func (e *Engine) ConfirmDeletes(ctx context.Context, owner synctypes.Owner, issue, digest string, reauth bool) error {
	_, err := e.reviewDeletes(ctx, owner, issue, digest, true, reauth)
	return err
}

// Consume a complete observation atomically. An interrupted run cannot
// accidentally authorize a different subset the next time it lists the source.
func (r *runCtx) consumeRemoteApproval(ctx context.Context, ids []int64) (bool, error) {
	l := r.l
	applied := false
	err := r.e.fencedTx(ctx, l, func(tx pgx.Tx) error {
		if len(ids) > 0 {
			if l.RemoteDeleteApproval == "" {
				return nil
			}
			p, err := deleteBatch(ctx, tx, l, 0, ids)
			if errors.Is(err, ErrInvalidState) {
				return nil
			}
			if err != nil {
				return err
			}
			if p.Digest != l.RemoteDeleteApproval {
				return nil
			}
			for _, c := range p.Items {
				if err := r.applyTx(ctx, tx, obsDeleted(c.key), nil, synctypes.Classification{}, r.e.now()); err != nil {
					return err
				}
			}
		}
		applied = true
		_, err := tx.Exec(ctx, `UPDATE workspace.dav_sources SET pending_remote_deletes=NULL,remote_delete_approval=NULL,stats=stats-'remote_mass_delete_pending' WHERE id=$1`, l.ID)
		return err
	})
	return applied, err
}
