package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	appcollab "github.com/bushixiucai/urmail/internal/collab"
	"github.com/bushixiucai/urmail/internal/services/workspace/sync/synctypes"
)

// 本文件：链路的外部操作（暂停 / 恢复 / 挂起 / 解除可写 / 开启可写 / 撤销删除 / 确认批量删除）。
// 外部操作一律 generation+1 并清租约：正在运行的运行在下一次写入时被栅栏取代（撤权即停）。

// insertConflict 写入 sync_conflicts（败方规范化快照，不含原文；超 60 KiB 退化为占位）。
func insertConflict(ctx context.Context, tx pgx.Tx, l *Link, key string, localID int64, spec *ConflictSpec, snapshot any, info map[string]any) error {
	raw, err := json.Marshal(snapshot)
	if err != nil || len(raw) > 60000 {
		raw = []byte(`{"truncated":true}`)
	}
	infoRaw, _ := json.Marshal(info)
	var lid any
	if localID != 0 {
		lid = localID
	}
	kh := ""
	if key != "" {
		kh = keyHash(key)
	}
	_, err = tx.Exec(ctx, `INSERT INTO workspace.sync_conflicts(tenant_id,mailbox_id,source_id,kind,local_id,remote_key_hash,reason,loser,loser_snapshot,clock_info)
		VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb)`,
		l.TenantID, l.MailboxID, l.ID, string(l.Kind), lid, kh, spec.Reason, spec.Loser, string(raw), string(infoRaw))
	return err
}

// orphanEdits 把链路上尚未同步的本地修改存入冲突区（orphaned_local_edit），并清空出站队列。返回保存的条数。
func orphanEdits(ctx context.Context, tx pgx.Tx, l *Link) (int, error) {
	rows, err := tx.Query(ctx, `SELECT local_id, kind FROM workspace.sync_outbox WHERE source_id=$1 ORDER BY first_enqueued_at LIMIT 500`, l.ID)
	if err != nil {
		return 0, err
	}
	type ref struct {
		id   int64
		kind string
	}
	var refs []ref
	for rows.Next() {
		var x ref
		if err := rows.Scan(&x.id, &x.kind); err != nil {
			rows.Close()
			return 0, err
		}
		refs = append(refs, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	saved := 0
	for _, x := range refs {
		local, err := loadLocal(ctx, tx, synctypes.Kind(x.kind), l.TenantID, l.MailboxID, x.id, false)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return saved, err
		}
		if local.Deleted {
			continue
		}
		if err := insertConflict(ctx, tx, l, "", x.id, &ConflictSpec{Reason: "orphaned_local_edit", Loser: "local"}, snapshotOf(local), map[string]any{}); err != nil {
			return saved, err
		}
		saved++
	}
	if _, err := tx.Exec(ctx, `DELETE FROM workspace.sync_outbox WHERE source_id=$1`, l.ID); err != nil {
		return saved, err
	}
	return saved, nil
}

// suspend 把链路转入 suspended（任一授权层失效）：未同步的本地修改存入冲突区、清出站队列、状态 + 审计 + 通知。
// 在运行内部调用（沿用本次运行的 generation 栅栏）。
func (e *Engine) suspend(ctx context.Context, l *Link, reason string) error {
	if l.State == StateSuspended && l.StateReason == reason {
		return nil
	}
	saved := 0
	err := e.plainTx(ctx, l, func(tx pgx.Tx) error {
		n, err := orphanEdits(ctx, tx, l)
		if err != nil {
			return err
		}
		saved = n
		_, err = tx.Exec(ctx, `UPDATE workspace.dav_sources SET sync_state='suspended', state_reason=$2, remote_delete_approval=NULL,remote_delete_observation=remote_delete_observation+1,
			stats = stats || jsonb_build_object('suspended_at', extract(epoch from now())::bigint) WHERE id=$1 AND generation=$3`, l.ID, reason, l.Generation)
		return err
	})
	if err != nil {
		return err
	}
	old := l.State
	l.State, l.StateReason = StateSuspended, reason
	e.audit.Record(ctx, AuditEvent{TenantID: l.TenantID, MailboxID: l.MailboxID, Action: "sync.link.suspended", TargetType: "sync_link", TargetID: itoa(l.ID),
		Detail: map[string]any{"reason": reason, "layer": layerOf(reason), "from": old, "orphaned_edits": saved}})
	e.audit.Record(ctx, AuditEvent{TenantID: l.TenantID, MailboxID: l.MailboxID, Action: "sync.link.state_changed", TargetType: "sync_link", TargetID: itoa(l.ID),
		Detail: map[string]any{"from": old, "to": StateSuspended, "reason": reason}})
	e.notifier.Notify(ctx, Notification{TenantID: l.TenantID, MailboxID: l.MailboxID, Type: "sync.attention", SourceID: l.ID, Kind: string(l.Kind), Reason: reason, Count: saved})
	return nil
}

// external 对链路做一次外部变更：锁行、generation+1、清租约，fn 内完成其余更新。返回变更前的链路快照。
func (e *Engine) external(ctx context.Context, owner synctypes.Owner, id int64, fn func(tx pgx.Tx, l *Link) error) (*Link, error) {
	tx, err := e.pool.MailboxTx(ctx, owner.TenantID, owner.MailboxID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	l, err := scanLink(tx.QueryRow(ctx, `SELECT `+linkCols+` FROM workspace.dav_sources
		WHERE id=$1 AND tenant_id=$2 AND mailbox_id=$3 AND revoked_at IS NULL FOR NO KEY UPDATE`, id, owner.TenantID, owner.MailboxID))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE workspace.dav_sources SET generation=generation+1, lease_owner=NULL, lease_until=NULL WHERE id=$1`, id); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `SELECT set_config($1,$2,true), set_config($3,'source',true)`, synctypes.GUCDAVSourceID, itoa(id), synctypes.GUCTrashActor); err != nil {
		return nil, err
	}
	if err := fn(tx, l); err != nil {
		return nil, err
	}
	return l, tx.Commit(ctx)
}

func (e *Engine) auditState(ctx context.Context, l *Link, to, reason string) {
	e.audit.Record(ctx, AuditEvent{TenantID: l.TenantID, MailboxID: l.MailboxID, Action: "sync.link.state_changed", TargetType: "sync_link", TargetID: itoa(l.ID),
		Detail: map[string]any{"from": l.State, "to": to, "reason": reason}})
}

// Pause 暂停链路（成员 / 管理员）：不再运行；本地编辑照常入队，恢复后推送。
func (e *Engine) Pause(ctx context.Context, owner synctypes.Owner, id int64, byAdmin bool) error {
	return e.pauseSelected(ctx, owner, id, byAdmin, 0)
}

// A bulk operator action must still target the selected writable generation.
// A direct pause may also apply to a pull-only mirror.
func (e *Engine) pauseSelected(ctx context.Context, owner synctypes.Owner, id int64, byAdmin bool, selected int64) error {
	reason := ReasonUserPause
	if byAdmin {
		reason = ReasonAdminPause
	}
	l, err := e.external(ctx, owner, id, func(tx pgx.Tx, l *Link) error {
		if selected != 0 && (!l.Writable() || l.Generation != selected) {
			return ErrInvalidState
		}
		if l.State == StateSuspended || l.State == StateNeedsAttention || byAdmin && l.State == StatePaused {
			return ErrInvalidState
		}
		if l.State == StatePaused {
			return nil
		}
		// 成员暂停不得覆盖管理员暂停/挂起（ADMIN_PAUSE），否则管理员停用会被静默清除。
		if !byAdmin && l.StateReason == ReasonAdminPause {
			return ErrInvalidState
		}
		_, err := tx.Exec(ctx, `UPDATE workspace.dav_sources SET sync_state='paused', state_reason=$2 WHERE id=$1`, id, reason)
		return err
	})
	if err != nil {
		return err
	}
	if l.State != StatePaused {
		e.auditState(ctx, l, StatePaused, reason)
	}
	return nil
}

// Resume 恢复链路。暂停的直接转 active；挂起（suspended）的需要授权重新通过，转 active 并带 hold_deletes（首次对账不传播删除）；
// 挂起超过 7 天转 needs_attention(RESTORE_RECONCILE) 并清游标，待用户「立即同步」确认。
func (e *Engine) Resume(ctx context.Context, owner synctypes.Owner, id int64) error {
	return e.resume(ctx, owner, id, resumeMember)
}

type resumeActor int

const (
	resumeMember resumeActor = iota
	resumeOperator
	resumeAutomatic
)

func canResume(l *Link, actor resumeActor) bool {
	switch actor {
	case resumeOperator:
		return l.State == StatePaused && l.StateReason == ReasonAdminPause
	case resumeAutomatic:
		return l.Writable() && l.State == StateSuspended && slices.Contains(resumableReasons, l.StateReason)
	case resumeMember:
		return l.StateReason != ReasonAdminPause && (l.State == StatePaused || l.State == StateSuspended || l.State == StateNeedsAttention)
	default:
		return false
	}
}

func (e *Engine) resume(ctx context.Context, owner synctypes.Owner, id int64, actor resumeActor) error {
	return e.resumeSelected(ctx, owner, id, actor, 0)
}

func (e *Engine) resumeSelected(ctx context.Context, owner synctypes.Owner, id int64, actor resumeActor, selected int64) error {
	cur, err := e.getLink(ctx, owner, id)
	if err != nil {
		return err
	}
	if !canResume(cur, actor) {
		return ErrInvalidState
	}
	long := false
	if at, ok := cur.Stats["suspended_at"].(float64); ok && cur.State == StateSuspended {
		long = e.now().Sub(time.Unix(int64(at), 0)) >= 7*24*time.Hour
	}
	l, err := e.external(ctx, owner, id, func(tx pgx.Tx, l *Link) error {
		// The preflight used a separate snapshot. Never clear a newer pause,
		// restoration fence or revocation, including a change of pause owner.
		if l.Direction != cur.Direction || l.Endpoint != cur.Endpoint || l.CursorEpoch != cur.CursorEpoch || l.Generation != cur.Generation || l.State != cur.State || l.StateReason != cur.StateReason || !canResume(l, actor) {
			return ErrInvalidState
		}
		if selected != 0 && (!l.Writable() || l.Generation != selected) {
			return ErrInvalidState
		}
		if l.Writable() {
			pol, err := e.policy.Get(ctx, owner.TenantID)
			if err != nil {
				return err
			}
			dec, err := e.auth.Authorize(ctx, l, pol, e.switches())
			if err != nil {
				return err
			}
			if !dec.OK {
				return fmt.Errorf("%w: %s", ErrNotWritable, dec.Reason)
			}
		}
		switch {
		case l.State == StateSuspended && long:
			_, err := tx.Exec(ctx, `UPDATE workspace.dav_sources SET sync_state='needs_attention', state_reason=$2, remote_cursor='', cursor_epoch=cursor_epoch+1,
				hold_deletes=true, stats=stats-'suspended_at', next_sync_at=now() WHERE id=$1`, id, ReasonRestoreReconcile)
			return err
		case l.State == StateSuspended:
			_, err := tx.Exec(ctx, `UPDATE workspace.dav_sources SET sync_state='active', state_reason='', hold_deletes=true, remote_cursor='',
				cursor_epoch=cursor_epoch+1, failure_count=0, backoff_until=NULL, stats=stats-'suspended_at', next_sync_at=now() WHERE id=$1`, id)
			return err
		default:
			_, err := tx.Exec(ctx, `UPDATE workspace.dav_sources SET sync_state='active', state_reason='', failure_count=0, backoff_until=NULL, next_sync_at=now() WHERE id=$1`, id)
			return err
		}
	})
	if err != nil {
		return err
	}
	to := StateActive
	reason := ""
	if l.State == StateSuspended && long {
		to, reason = StateNeedsAttention, ReasonRestoreReconcile
	}
	e.auditState(ctx, l, to, reason)
	if actor == resumeAutomatic {
		e.audit.Record(ctx, AuditEvent{TenantID: l.TenantID, MailboxID: l.MailboxID, Action: "sync.link.auto_resumed", TargetType: "sync_link", TargetID: itoa(l.ID),
			Detail: map[string]any{"from_reason": l.StateReason}})
	}
	return nil
}

// resumableReasons 是「授权层失效」类挂起原因：授权重新通过后自动恢复。
var resumableReasons = []string{ReasonInstanceDisabled, ReasonPolicyDisabled, ReasonHostNotAllowed, ReasonWriteScopeRevoked,
	ReasonGrantRevoked, ReasonConsentMissing, ReasonContactsDisabled}

// resumeSuspended 扫描因授权层失效而挂起的链路，授权重新通过则自动恢复（hold_deletes）。
func (e *Engine) resumeSuspended(ctx context.Context) {
	rows, err := e.pool.Query(ctx, `SELECT id,tenant_id,mailbox_id FROM workspace.dav_sources WHERE revoked_at IS NULL AND sync_state='suspended'
		AND state_reason = ANY($1) ORDER BY id LIMIT 32`, resumableReasons)
	if err != nil {
		return
	}
	type ref struct {
		id    int64
		owner synctypes.Owner
	}
	var refs []ref
	for rows.Next() {
		var x ref
		if err := rows.Scan(&x.id, &x.owner.TenantID, &x.owner.MailboxID); err == nil {
			refs = append(refs, x)
		}
	}
	rows.Close()
	for _, x := range refs {
		l, err := e.getLink(ctx, x.owner, x.id)
		if err != nil {
			continue
		}
		pol, err := e.policy.Get(ctx, x.owner.TenantID)
		if err != nil {
			continue
		}
		if dec, err := e.auth.Authorize(ctx, l, pol, e.switches()); err != nil || !dec.OK {
			continue
		}
		if err := e.resume(ctx, x.owner, x.id, resumeAutomatic); err != nil {
			e.log.Debug("sync: auto resume failed", "source_id", x.id)
		}
	}
}

// DisableWritable 解除回写：链路回到只读镜像。未同步的本地修改存入冲突区；撤销该链路全部出站项。
func (e *Engine) DisableWritable(ctx context.Context, owner synctypes.Owner, id int64) error {
	l, err := e.external(ctx, owner, id, func(tx pgx.Tx, l *Link) error {
		// 事务内复核锁定行状态：paused/suspended（含管理员 ADMIN_PAUSE）时拒绝
		// 改写 sync_state，避免成员 PATCH direction 清掉管理员停用。
		if l.State == StatePaused || l.State == StateSuspended {
			return ErrInvalidState
		}
		if _, err := orphanEdits(ctx, tx, l); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE workspace.dav_source_items SET item_state='synced', last_error_code='' WHERE source_id=$1
			AND item_state IN ('pending_create','pending_update','pending_delete','held_delete','held_sched','blocked')`, id); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE workspace.dav_sources SET direction='pull', remote_delete_approval=NULL,remote_delete_observation=remote_delete_observation+1, writable_consent='', writable_enabled_at=NULL, sync_state='active',
			state_reason='', hold_deletes=false, failure_count=0, backoff_until=NULL, next_sync_at=now() WHERE id=$1`, id)
		return err
	})
	if err != nil {
		return err
	}
	e.audit.Record(ctx, AuditEvent{TenantID: l.TenantID, MailboxID: l.MailboxID, Action: "sync.writable.disabled", TargetType: "sync_link", TargetID: itoa(l.ID),
		Detail: map[string]any{"from_direction": l.Direction}})
	return nil
}

// EnableParams 是开启回写的参数（成员同意已由调用方校验并给出文本版本 + 摘要）。
type EnableParams struct {
	Direction      string // both | push
	ConflictPolicy string // lww | remote_wins | local_wins（空 = lww）
	DeletePolicy   string // propagate | local_only（空 = propagate）
	Consent        string // 同意文本版本与 sha256（writable_consent 原样保存）
}

// AuthError 携带被拒绝的授权层原因码。
type AuthError struct{ Reason string }

func (a *AuthError) Error() string { return "sync authorization denied: " + a.Reason }

// ErrSourceReadOnly 表示来源探测为只读（SYNC_SOURCE_READ_ONLY）。
var ErrSourceReadOnly = errors.New("source is read-only")

// ErrTooLarge 表示映射条目数超过 max_items_per_link（SYNC_TOO_LARGE）。
var ErrTooLarge = errors.New("link exceeds max items")

// EnableWritable 对一条只读镜像开启回写：复核四层授权 → 探测 can_write → 进入 initial_sync（只拉基线，不推送）。
func (e *Engine) EnableWritable(ctx context.Context, owner synctypes.Owner, id int64, p EnableParams) error {
	l, err := e.getLink(ctx, owner, id)
	if err != nil {
		return err
	}
	if p.Direction == "push" {
		return ErrInvalidArgument
	}
	if p.Direction != "both" {
		p.Direction = "both"
	}
	if p.ConflictPolicy == "" {
		p.ConflictPolicy = "lww"
	}
	if p.DeletePolicy == "" {
		p.DeletePolicy = "propagate"
	}
	pol, err := e.policy.Get(ctx, owner.TenantID)
	if err != nil {
		return err
	}
	probe := *l
	now := e.now()
	probe.Direction, probe.WritableConsent, probe.WritableEnabledAt = p.Direction, p.Consent, &now
	if probe.WritableConsent == "" {
		return &AuthError{Reason: ReasonConsentMissing}
	}
	dec, err := e.auth.Authorize(ctx, &probe, pol, e.switches())
	if err != nil {
		return err
	}
	if !dec.OK {
		return &AuthError{Reason: dec.Reason}
	}
	var mapped int
	if err := e.pool.QueryRow(ctx, `SELECT count(*) FROM workspace.dav_source_items WHERE source_id=$1 AND item_state<>'deleted'`, id).Scan(&mapped); err != nil {
		return err
	}
	if mapped > pol.MaxItemsPerLink {
		return ErrTooLarge
	}
	ad, err := e.factory.Open(ctx, probe.Ref())
	if err != nil {
		return err
	}
	c, err := ad.Describe(ctx)
	if err != nil {
		return err // 认证失败等原样返回（调用方按 AdapterError 映射），不改变链路状态
	}
	if !c.CanWrite {
		return ErrSourceReadOnly
	}
	caps := LinkCaps{CanWrite: c.CanWrite, Features: c.Features, MaxItemBytes: c.MaxItemBytes, MaxBatch: c.MaxBatch, MaxOpsPerMinute: c.MaxOpsPerMinute,
		CursorKind: c.CursorKind, AccountHint: c.AccountHint, VCardVersion: c.VCardVersion, DescribedAt: now.Unix()}
	caps.Scheduling.Upstream, caps.Scheduling.SelfAddresses = c.Scheduling.Upstream, c.Scheduling.SelfAddresses
	caps.Scheduling.ScheduleStatusInContent, caps.Scheduling.SuppressNotifications = c.Scheduling.ScheduleStatusInContent, c.Scheduling.SuppressNotifications
	raw, _ := json.Marshal(caps)
	cursorKind := c.CursorKind
	switch cursorKind {
	case "none", "ctag", "sync_token", "provider":
	default:
		cursorKind = l.CursorKind
	}
	nl, err := e.external(ctx, owner, id, func(tx pgx.Tx, locked *Link) error {
		// 事务内复核：锁定行处于 paused/suspended（含 ADMIN_PAUSE）时拒绝开启回写，
		// 防止绕过或覆盖管理员停用，也消除与并发 AdminSuspend 的竞态。
		if locked.State == StatePaused || locked.State == StateSuspended {
			return ErrInvalidState
		}
		_, err := tx.Exec(ctx, `UPDATE workspace.dav_sources SET direction=$2, conflict_policy=$3, delete_policy=$4, writable_consent=$5, writable_enabled_at=now(),
			sync_state='initial_sync', state_reason='', capabilities=$6::jsonb, cursor_kind=$7, remote_cursor='', cursor_epoch=cursor_epoch+1,
			hold_deletes=false, failure_count=0, backoff_until=NULL, next_sync_at=now(),
			vcard_version=CASE WHEN $8 IN ('','3.0','4.0') THEN $8 ELSE vcard_version END WHERE id=$1`,
			id, p.Direction, p.ConflictPolicy, p.DeletePolicy, p.Consent, string(raw), cursorKind, c.VCardVersion)
		return err
	})
	if err != nil {
		return err
	}
	e.audit.Record(ctx, AuditEvent{TenantID: nl.TenantID, MailboxID: nl.MailboxID, Action: "sync.writable.enabled", TargetType: "sync_link", TargetID: itoa(nl.ID),
		Detail: map[string]any{"direction": p.Direction, "conflict_policy": p.ConflictPolicy, "delete_policy": p.DeletePolicy}})
	return nil
}

// Undo retains the unversioned interface for ordinary deletes.
func (e *Engine) Undo(ctx context.Context, owner synctypes.Owner, outboxID int64) error {
	return e.UndoVersion(ctx, owner, outboxID, 0)
}

// UndoVersion compares the client receipt to the queue under a source lock.
func (e *Engine) UndoVersion(ctx context.Context, owner synctypes.Owner, outboxID, version int64) error {
	var linkID int64
	err := e.pool.QueryRow(ctx, `SELECT source_id FROM workspace.sync_outbox WHERE id=$1 AND tenant_id=$2 AND mailbox_id=$3`,
		outboxID, owner.TenantID, owner.MailboxID).Scan(&linkID)
	if errors.Is(err, pgx.ErrNoRows) {
		return synctypes.ErrUndoExpired
	}
	if err != nil {
		return err
	}
	expired := false
	_, err = e.undoExternal(ctx, owner, linkID, func(tx pgx.Tx, l *Link) error {
		o, err := scanOutbox(tx.QueryRow(ctx, `SELECT `+outboxCols+` FROM workspace.sync_outbox WHERE id=$1 AND source_id=$2 FOR UPDATE`, outboxID, l.ID))
		if errors.Is(err, pgx.ErrNoRows) {
			expired = true
			return nil
		}
		if err != nil {
			return err
		}
		if version != 0 && version != o.DirtyGen || version == 0 && len(o.ConfirmIDs) > 0 {
			return synctypes.ErrUndoExpired
		}
		if o.OpHint == "upsert" {
			if version <= 0 {
				return synctypes.ErrUndoExpired
			}
			return e.undoSchedule(ctx, tx, l, o)
		}
		var inWindow bool
		if err := tx.QueryRow(ctx, `SELECT $1::timestamptz > clock_timestamp()`, o.NotBefore).Scan(&inWindow); err != nil {
			return err
		}
		held := o.Status == OutboxHeld
		if o.OpHint != "delete" || o.Status != OutboxPending && !held || len(o.Intent) > 0 || o.Attempts != 0 || (!inWindow && !held) {
			expired = true
			return nil
		}
		local, err := loadLocal(ctx, tx, o.Kind, l.TenantID, l.MailboxID, o.LocalID, true)
		if errors.Is(err, pgx.ErrNoRows) {
			expired = true
			return nil
		}
		if err != nil {
			return err
		}
		if local.Version != o.LocalVersion {
			return synctypes.ErrUndoExpired
		}
		p := appcollab.Principal{TenantID: l.TenantID, MailboxID: l.MailboxID}
		ver := local.Version
		if local.Deleted {
			if ver, err = writeLocalRestore(ctx, tx, p, local); err != nil {
				return err
			}
		}
		if err := e.cancelQueued(ctx, tx, l, o); err != nil {
			return err
		}
		// A merged change is not the upstream baseline. Preserve the member's
		// pre-delete content, but require a new confirmation before sending.
		if local.Deleted && o.DirtyGen > 1 && o.Kind == synctypes.KindCalendar && len(o.ConfirmIDs) > 0 {
			return retainMergedSchedule(ctx, tx, l, o, local, ver)
		}
		if err := deleteOutbox(ctx, tx, l.ID, o.Kind, o.LocalID); err != nil {
			return err
		}
		restored, err := loadLocal(ctx, tx, o.Kind, l.TenantID, l.MailboxID, o.LocalID, false)
		if err != nil {
			return err
		}
		if it, _, err := getItemByResource(ctx, tx, l.ID, o.LocalID, true); err != nil {
			return err
		} else if it != nil {
			it.State, it.BaseVersion = ItemSynced, ver
			if it.BaseModelDigest != "" {
				// 内容未变：基线摘要沿用；若恢复后摘要不同（不应发生），以当前为准以免误报本地改动。
				it.BaseModelDigest = restored.Digest
			}
			return updateItem(ctx, tx, it)
		}
		return nil
	})
	if err != nil {
		return err
	}
	if expired {
		return synctypes.ErrUndoExpired
	}
	return nil
}

var _ synctypes.UndoService = (*Engine)(nil)

// undoExternal 与 external 类似，但不 bump generation（撤销不应打断正在进行的运行；撤销只动单条删除）。
func (e *Engine) undoExternal(ctx context.Context, owner synctypes.Owner, id int64, fn func(tx pgx.Tx, l *Link) error) (*Link, error) {
	tx, err := e.pool.MailboxTx(ctx, owner.TenantID, owner.MailboxID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	l, err := scanLink(tx.QueryRow(ctx, `SELECT `+linkCols+` FROM workspace.dav_sources
		WHERE id=$1 AND tenant_id=$2 AND mailbox_id=$3 AND revoked_at IS NULL FOR NO KEY UPDATE`, id, owner.TenantID, owner.MailboxID))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `SELECT set_config($1,$2,true), set_config($3,'source',true)`, synctypes.GUCDAVSourceID, itoa(id), synctypes.GUCTrashActor); err != nil {
		return nil, err
	}
	if err := fn(tx, l); err != nil {
		return nil, err
	}
	return l, tx.Commit(ctx)
}
