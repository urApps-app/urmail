package gateway

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	mailsync "github.com/bushixiucai/urmail/internal/services/mailbox/sync"
	"github.com/bushixiucai/urmail/internal/store"
)

var validSyncCollections = []string{
	"mail",
	"folders",
	"calendar",
	"contacts",
	"tasks",
	"notes",
	"notifications",
	"directory",
	"trash",
}

func normalizeClientProtocol(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == ClientProtocolVersion {
		return ClientProtocolVersion
	}
	return "1.0"
}

func parseSyncCollections(raw, protocolVer string) ([]string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		// Default 1.0 compatibility: mail only when collections is omitted.
		return []string{"mail"}, nil
	}
	if protocolVer != ClientProtocolVersion {
		// 1.0 clients only sync mail.
		return []string{"mail"}, nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		c := strings.ToLower(strings.TrimSpace(part))
		if c == "" {
			continue
		}
		if !slices.Contains(validSyncCollections, c) {
			return nil, fmt.Errorf("unsupported sync collection %q", c)
		}
		if !slices.Contains(out, c) {
			out = append(out, c)
		}
	}
	if len(out) == 0 {
		return []string{"mail"}, nil
	}
	return out, nil
}

// MailDeltaSource optionally supplies metadata-only IMAP/external mail deltas
// without mirroring local mail into PostgreSQL (O-16).
type MailDeltaSource interface {
	FetchMailDelta(ctx context.Context, tenantID, mailboxID int64, accounts []AccountSyncState, prev map[int64]mailsync.MailAccountCursor, limit int, folderFilter string) (changes []SyncChangeItem, resets []SyncResetItem, next map[int64]mailsync.MailAccountCursor, hasMore bool, err error)
}

func (b *PGClientSyncBackend) deltaMultiCollection(ctx context.Context, query DeltaQuery) (DeltaResult, error) {
	now := time.Now().UTC()
	isV11 := query.ProtocolVersion == ClientProtocolVersion

	var nextCur mailsync.CompositeCursor
	if isV11 {
		if query.Cursor != nil && query.Cursor.Version == mailsync.CursorVersionV2 {
			nextCur = query.Cursor.Clone()
			nextCur.TS = now.Unix()
		} else {
			nextCur = mailsync.NewCompositeCursorV2(query.ProfileID, 1, now)
		}
	} else {
		if query.Cursor != nil {
			nextCur = query.Cursor.Clone()
			nextCur.IssuedAt = now.Unix()
		} else {
			nextCur = mailsync.NewCompositeCursor(query.ProfileID, now)
		}
	}

	accounts, err := b.listLinkedAccounts(ctx, query.ProfileID)
	if err != nil {
		return DeltaResult{}, err
	}

	tenantID, mailboxID := b.resolveTenantAndMailbox(ctx, query.ProfileID)
	limit := query.Limit
	if limit <= 0 || limit > maxDeltaLimit {
		limit = defaultDeltaLimit
	}

	var (
		changes       []SyncChangeItem
		resets        []SyncResetItem
		resetRequired bool
		hasMore       bool
	)

	wants := func(col string) bool {
		return slices.Contains(query.Collections, col)
	}

	// 1. Mail / folders (metadata-only via MailDeltaSource; never mirrored in PG).
	if (wants("mail") || wants("folders")) && b.mailDelta != nil && mailboxID > 0 {
		mailChanges, mailResets, nextMail, mailMore, mErr := b.mailDelta.FetchMailDelta(
			ctx, tenantID, mailboxID, accounts, nextCur.Mail, limit, query.Folder,
		)
		if mErr != nil {
			return DeltaResult{}, mErr
		}
		changes = append(changes, mailChanges...)
		resets = append(resets, mailResets...)
		if isV11 && nextMail != nil {
			nextCur.Mail = nextMail
		}
		if mailMore {
			hasMore = true
		}
	}

	if !isV11 || b.pool == nil || mailboxID <= 0 {
		if changes == nil {
			changes = []SyncChangeItem{}
		}
		return DeltaResult{
			ResetRequired: resetRequired,
			Resets:        resets,
			Accounts:      accounts,
			Changes:       changes,
			HasMore:       hasMore,
			NextCursor:    nextCur,
			ServerTime:    now,
		}, nil
	}

	// The limit spans all streams. Keep each deferred stream's original
	// checkpoint until a later page actually reads it.
	remaining := func() int { return max(0, limit-len(changes)) }
	// 2. Calendar / Contacts / Trash from public.mailbox_changes (0084 + 0300).
	if wants("calendar") || wants("contacts") || wants("trash") {
		if remaining() == 0 {
			hasMore = true
		} else {
			colChanges, colResets, nextCollab, colMore, cErr := b.fetchCollabDelta(ctx, tenantID, mailboxID, nextCur.Collab, remaining(), wants("calendar"), wants("contacts"), wants("trash"))
			if cErr != nil {
				return DeltaResult{}, cErr
			}
			changes = append(changes, colChanges...)
			resets = append(resets, colResets...)
			if len(colResets) > 0 {
				resetRequired = true
			}
			nextCur.Collab = nextCollab
			if colMore {
				hasMore = true
			}
		}
	}

	// 3. Tasks / Notes / Notifications / Trash from workspace.change_log (0298).
	if wants("tasks") || wants("notes") || wants("notifications") || wants("trash") {
		if remaining() == 0 {
			hasMore = true
		} else {
			wsChanges, nextWS, wsMore, wErr := b.fetchWorkspaceDelta(ctx, tenantID, mailboxID, nextCur.WS, remaining(), wants("tasks"), wants("notes"), wants("notifications"), wants("trash"))
			if wErr != nil {
				return DeltaResult{}, wErr
			}
			changes = append(changes, wsChanges...)
			nextCur.WS = nextWS
			if wsMore {
				hasMore = true
			}
		}
	}

	// 4. Organization directory version from identity.directory_state (0299).
	if wants("directory") {
		dirVer, dErr := b.fetchDirectoryVersion(ctx, tenantID)
		if dErr != nil {
			return DeltaResult{}, dErr
		}
		if dirVer > nextCur.Dir && remaining() == 0 {
			hasMore = true
		} else if dirVer > nextCur.Dir {
			changes = append(changes, SyncChangeItem{
				Collection: "directory",
				Op:         "invalidate",
				ID:         "directory:tree",
				Version:    dirVer,
			})
			nextCur.Dir = dirVer
		}
	}

	if changes == nil {
		changes = []SyncChangeItem{}
	}
	return DeltaResult{
		ResetRequired: resetRequired,
		Resets:        resets,
		Accounts:      accounts,
		Changes:       changes,
		HasMore:       hasMore,
		NextCursor:    nextCur,
		ServerTime:    now,
	}, nil
}

func (b *PGClientSyncBackend) resolveTenantAndMailbox(ctx context.Context, profileID int64) (tenantID, mailboxID int64) {
	tenantID = 1
	if p, ok := principal.FromContext(ctx); ok {
		if p.TenantID > 0 {
			tenantID = p.TenantID
		}
		mailboxID = p.MailboxID
	}
	if mailboxID <= 0 && profileID > 0 && b.pool != nil {
		if tx, txErr := b.pool.Begin(ctx); txErr == nil {
			defer func() { _ = tx.Rollback(ctx) }()
			_, _ = tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10))
			_, _ = tx.Exec(ctx, `SELECT set_config('urmail.profile_id', $1, true)`, strconv.FormatInt(profileID, 10))
			_ = tx.QueryRow(ctx,
				`SELECT tenant_id, COALESCE(primary_mailbox_id, 0) FROM mailbox.account_profiles WHERE id = $1`,
				profileID,
			).Scan(&tenantID, &mailboxID)
		}
	}
	return tenantID, mailboxID
}

func (b *PGClientSyncBackend) fetchCollabDelta(
	ctx context.Context,
	tenantID, mailboxID, sinceID int64,
	limit int,
	wantCal, wantContacts, wantTrash bool,
) ([]SyncChangeItem, []SyncResetItem, int64, bool, error) {
	tx, err := b.pool.Begin(ctx)
	if err != nil {
		return nil, nil, sinceID, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return nil, nil, sinceID, false, err
	}
	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.mailbox_id', $1, true)`, strconv.FormatInt(mailboxID, 10)); err != nil {
		return nil, nil, sinceID, false, err
	}
	q := store.New(tx)

	var resets []SyncResetItem
	if sinceID > 0 {
		minID, mErr := q.GetMinMailboxChangeID(ctx, store.GetMinMailboxChangeIDParams{
			TenantID:  tenantID,
			MailboxID: mailboxID,
		})
		if mErr == nil && minID > 0 && sinceID < minID-1 {
			if wantCal {
				resets = append(resets, SyncResetItem{Collection: "calendar", Reason: "RETENTION_EXCEEDED"})
			}
			if wantContacts {
				resets = append(resets, SyncResetItem{Collection: "contacts", Reason: "RETENTION_EXCEEDED"})
			}
		}
	}

	fetchLimit := int32(limit + 1) //nolint:gosec // limit <= 500.
	rows, err := q.ListMailboxChangesAfter(ctx, store.ListMailboxChangesAfterParams{
		TenantID:  tenantID,
		MailboxID: mailboxID,
		ID:        sinceID,
		Limit:     fetchLimit,
	})
	if err != nil {
		return nil, nil, sinceID, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, nil, sinceID, false, err
	}

	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}
	nextID := sinceID
	out := make([]SyncChangeItem, 0, len(rows))
	for _, r := range rows {
		if r.ID > nextID {
			nextID = r.ID
		}
		col := "contacts"
		if r.ResourceType == "calendar" || r.ResourceType == "event" {
			col = "calendar"
		}
		op := "upsert"
		switch {
		case r.Deleted:
			op = "delete"
		case r.Trashed:
			op = "trash"
		}
		isWantedTrash := wantTrash && op == "trash"
		if (col == "calendar" && !wantCal && !isWantedTrash) ||
			(col == "contacts" && !wantContacts && !isWantedTrash) {
			continue
		}
		out = append(out, SyncChangeItem{
			Collection: col,
			Op:         op,
			ID:         fmt.Sprintf("%s:%d", r.ResourceType, r.ResourceID),
			Version:    r.Version,
			Deleted:    r.Deleted,
		})
	}
	return out, resets, nextID, hasMore, nil
}

func (b *PGClientSyncBackend) fetchWorkspaceDelta(
	ctx context.Context,
	tenantID, mailboxID, sinceID int64,
	limit int,
	wantTasks, wantNotes, wantNotifications, wantTrash bool,
) ([]SyncChangeItem, int64, bool, error) {
	tx, err := b.pool.Begin(ctx)
	if err != nil {
		return nil, sinceID, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return nil, sinceID, false, err
	}

	// Load caller's active department & group memberships for scope visibility filtering.
	deptIDs := make(map[int64]struct{})
	dRows, dErr := tx.Query(ctx, `SELECT department_id FROM identity.department_members WHERE mailbox_id = $1`, mailboxID)
	if dErr != nil {
		return nil, sinceID, false, dErr
	}
	for dRows.Next() {
		var id int64
		if scanErr := dRows.Scan(&id); scanErr != nil {
			dRows.Close()
			return nil, sinceID, false, scanErr
		}
		deptIDs[id] = struct{}{}
	}
	if err := dRows.Err(); err != nil {
		dRows.Close()
		return nil, sinceID, false, err
	}
	dRows.Close()

	groupIDs := make(map[int64]struct{})
	gRows, gErr := tx.Query(ctx, `SELECT group_id FROM identity.group_members WHERE mailbox_id = $1`, mailboxID)
	if gErr != nil {
		return nil, sinceID, false, gErr
	}
	for gRows.Next() {
		var id int64
		if scanErr := gRows.Scan(&id); scanErr != nil {
			gRows.Close()
			return nil, sinceID, false, scanErr
		}
		groupIDs[id] = struct{}{}
	}
	if err := gRows.Err(); err != nil {
		gRows.Close()
		return nil, sinceID, false, err
	}
	gRows.Close()

	fetchLimit := int32(limit + 1) //nolint:gosec // limit <= 500.
	rows, err := store.New(tx).ListWorkspaceChangeLogAfter(ctx, store.ListWorkspaceChangeLogAfterParams{
		TenantID: tenantID,
		ID:       sinceID,
		Limit:    fetchLimit,
	})
	if err != nil {
		return nil, sinceID, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, sinceID, false, err
	}

	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}
	nextID := sinceID
	out := make([]SyncChangeItem, 0, len(rows))
	for _, r := range rows {
		if r.ID > nextID {
			nextID = r.ID
		}
		col := workspaceCollectionForType(r.ResourceType)
		isTrashOp := r.Op == "trash" || r.Op == "restore" || r.Op == "purge"
		if !collectionRequested(col, wantTasks, wantNotes, wantNotifications, wantTrash && isTrashOp) {
			continue
		}
		if !workspaceChangeVisible(r, mailboxID, deptIDs, groupIDs) {
			if r.Op == "resync" {
				out = append(out, SyncChangeItem{
					Collection: col,
					Op:         "resync",
					ID:         fmt.Sprintf("%s:%d", r.ResourceType, r.ResourceID),
					Reason:     "VISIBILITY_CHANGED",
				})
			}
			continue
		}
		item := SyncChangeItem{
			Collection: col,
			Op:         r.Op,
			ID:         fmt.Sprintf("%s:%d", r.ResourceType, r.ResourceID),
			Version:    int64(r.Version),
			Deleted:    r.Op == "delete" || r.Op == "purge",
		}
		if r.Op == "resync" {
			item.Reason = "VISIBILITY_CHANGED"
		}
		out = append(out, item)
	}
	return out, nextID, hasMore, nil
}

func workspaceCollectionForType(resourceType string) string {
	switch resourceType {
	case "task":
		return "tasks"
	case "note_space", "note", "note_comment":
		return "notes"
	case "notification":
		return "notifications"
	default:
		return resourceType
	}
}

func collectionRequested(col string, wantTasks, wantNotes, wantNotifications, wantTrashOp bool) bool {
	if wantTrashOp {
		return true
	}
	switch col {
	case "tasks":
		return wantTasks
	case "notes":
		return wantNotes
	case "notifications":
		return wantNotifications
	default:
		return false
	}
}

func workspaceChangeVisible(r store.WorkspaceChangeLog, mailboxID int64, deptIDs, groupIDs map[int64]struct{}) bool {
	if r.OwnerMailboxID.Valid && r.OwnerMailboxID.Int64 == mailboxID {
		return true
	}
	switch r.ScopeType {
	case "team":
		return true
	case "department":
		if r.ScopeID.Valid {
			_, ok := deptIDs[r.ScopeID.Int64]
			return ok
		}
	case "group":
		if r.ScopeID.Valid {
			_, ok := groupIDs[r.ScopeID.Int64]
			return ok
		}
	}
	return false
}

func (b *PGClientSyncBackend) fetchDirectoryVersion(ctx context.Context, tenantID int64) (int64, error) {
	tx, err := b.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		return 0, err
	}
	ver, err := store.New(tx).GetDirectoryStateVersion(ctx, tenantID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			_ = tx.Commit(ctx)
			return 1, nil
		}
		return 0, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	return ver, nil
}
