package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bushixiucai/urmail/internal/i18n"
	mailsync "github.com/bushixiucai/urmail/internal/services/mailbox/sync"
)

const (
	// i18nKeyNotesConflictCopySuffix is appended to conflict-copy note titles created
	// atomically under on_conflict="keep_both".
	i18nKeyNotesConflictCopySuffix = "notes.conflict_copy_suffix"

	// codeSyncConfirmRequired matches synctypes.CodeSyncConfirmRequired without
	// importing or minting X-Urmail-Sync-Confirm tokens (batch never carries tokens).
	codeSyncConfirmRequired = "SYNC_CONFIRM_REQUIRED"
)

var (
	batchI18nOnce  sync.Once
	batchI18nStore *i18n.Store
)

func notesConflictCopySuffix(locale string) string {
	batchI18nOnce.Do(func() {
		if st, err := i18n.NewStore(); err == nil {
			batchI18nStore = st
		}
	})
	if batchI18nStore != nil {
		if msg := strings.TrimSpace(batchI18nStore.Get(locale).Lookup(i18nKeyNotesConflictCopySuffix, nil)); msg != "" && msg != i18nKeyNotesConflictCopySuffix {
			return msg
		}
	}
	return "(Conflict Copy)"
}

// MailBatchExecutor executes individual mail-collection mutations against IMAP/external accounts.
type MailBatchExecutor interface {
	ExecuteMailBatchOp(ctx context.Context, tenantID, mailboxID int64, op SyncBatchOperation) SyncBatchOperationResult
}

// BatchWorkspaceStore executes single-operation workspace/collaboration mutations inside
// transaction-local RLS. Implemented by pgBatchWorkspaceStore for PostgreSQL and by fakes in tests.
type BatchWorkspaceStore interface {
	ApplyNoteOp(ctx context.Context, tenantID, mailboxID int64, locale string, op SyncBatchOperation) (SyncBatchOperationResult, error)
	ApplyTaskOp(ctx context.Context, tenantID, mailboxID int64, op SyncBatchOperation) (SyncBatchOperationResult, error)
	ApplyContactOp(ctx context.Context, tenantID, mailboxID int64, op SyncBatchOperation) (SyncBatchOperationResult, error)
	ApplyCalendarOp(ctx context.Context, tenantID, mailboxID int64, op SyncBatchOperation) (SyncBatchOperationResult, error)
	ApplyNotificationOp(ctx context.Context, tenantID, mailboxID int64, op SyncBatchOperation) (SyncBatchOperationResult, error)
}

func (b *PGClientSyncBackend) applyBatchMultiCollection(ctx context.Context, profileID int64, ops []SyncBatchOperation) (BatchResult, error) {
	now := time.Now().UTC()
	tenantID, mailboxID := b.resolveTenantAndMailbox(ctx, profileID)

	wsStore := b.batchStore
	if wsStore == nil && b.pool != nil {
		wsStore = &pgBatchWorkspaceStore{pool: b.pool}
	}

	results := make([]SyncBatchOperationResult, 0, len(ops))
	applied := 0

	for _, op := range ops {
		col := strings.ToLower(strings.TrimSpace(op.Collection))
		if col == "" {
			col = "mail"
		}
		var r SyncBatchOperationResult
		var err error

		switch col {
		case "mail":
			if b.mailBatch != nil {
				r = b.mailBatch.ExecuteMailBatchOp(ctx, tenantID, mailboxID, op)
			} else {
				r = SyncBatchOperationResult{
					OpID:       op.OpID,
					Collection: "mail",
					Status:     "rejected",
					Code:       "MAIL_BATCH_UNAVAILABLE",
					ErrorCode:  "MAIL_BATCH_UNAVAILABLE",
					Detail:     "mail batch executor unavailable",
				}
			}
		case "notes":
			if wsStore == nil {
				r = batchStoreUnavailableResult(op.OpID, col)
			} else {
				r, err = wsStore.ApplyNoteOp(ctx, tenantID, mailboxID, i18n.DefaultLocale, op)
			}
		case "tasks":
			if wsStore == nil {
				r = batchStoreUnavailableResult(op.OpID, col)
			} else {
				r, err = wsStore.ApplyTaskOp(ctx, tenantID, mailboxID, op)
			}
		case "contacts":
			if wsStore == nil {
				r = batchStoreUnavailableResult(op.OpID, col)
			} else {
				r, err = wsStore.ApplyContactOp(ctx, tenantID, mailboxID, op)
			}
		case "calendar":
			if wsStore == nil {
				r = batchStoreUnavailableResult(op.OpID, col)
			} else {
				r, err = wsStore.ApplyCalendarOp(ctx, tenantID, mailboxID, op)
			}
		case "notifications":
			if wsStore == nil {
				r = batchStoreUnavailableResult(op.OpID, col)
			} else {
				r, err = wsStore.ApplyNotificationOp(ctx, tenantID, mailboxID, op)
			}
		default:
			r = SyncBatchOperationResult{
				OpID:       op.OpID,
				Collection: col,
				Status:     "rejected",
				Code:       "UNSUPPORTED_COLLECTION",
				ErrorCode:  "UNSUPPORTED_COLLECTION",
			}
		}
		if err != nil {
			return BatchResult{}, err
		}
		if r.OpID == "" {
			r.OpID = op.OpID
		}
		if r.Collection == "" {
			r.Collection = col
		}
		if r.Status == "applied" {
			applied++
		}
		results = append(results, r)
	}

	return BatchResult{
		Applied:    applied,
		Results:    results,
		NextCursor: mailsync.NewCompositeCursorV2(profileID, 1, now),
	}, nil
}

func batchStoreUnavailableResult(opID, col string) SyncBatchOperationResult {
	return SyncBatchOperationResult{
		OpID:       opID,
		Collection: col,
		Status:     "rejected",
		Code:       "STORE_UNAVAILABLE",
		ErrorCode:  "STORE_UNAVAILABLE",
	}
}

// parseBatchResourceID parses opaque IDs such as "note:88", "task:12", "event:77", or raw "88".
func parseBatchResourceID(raw, expectedPrefix string) (int64, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, errors.New("empty resource_id")
	}
	if expectedPrefix != "" {
		if rest, ok := strings.CutPrefix(raw, expectedPrefix+":"); ok {
			raw = rest
		}
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return 0, fmt.Errorf("invalid resource_id %q", raw)
	}
	return id, nil
}

func payloadString(payload map[string]any, key string) (string, bool) {
	if payload == nil {
		return "", false
	}
	v, ok := payload[key]
	if !ok || v == nil {
		return "", false
	}
	s, ok := v.(string)
	return s, ok
}

func payloadInt64(payload map[string]any, key string) (int64, bool) {
	if payload == nil {
		return 0, false
	}
	v, ok := payload[key]
	if !ok || v == nil {
		return 0, false
	}
	switch n := v.(type) {
	case float64:
		return int64(n), true
	case int64:
		return n, true
	case int:
		return int64(n), true
	case json.Number:
		parsed, err := n.Int64()
		return parsed, err == nil
	case string:
		parsed, err := strconv.ParseInt(strings.TrimSpace(n), 10, 64)
		return parsed, err == nil
	default:
		return 0, false
	}
}

func payloadBool(payload map[string]any, key string) (bool, bool) {
	if payload == nil {
		return false, false
	}
	v, ok := payload[key]
	if !ok || v == nil {
		return false, false
	}
	b, ok := v.(bool)
	return b, ok
}

// countAttendeeEntries extracts normalized non-empty attendee count from a JSON array
// (either string emails ["a@x"] or objects [{"email":"a@x",...}]).
func countAttendeeEntries(raw any) int {
	if raw == nil {
		return 0
	}
	switch v := raw.(type) {
	case []any:
		n := 0
		for _, item := range v {
			switch elem := item.(type) {
			case string:
				if strings.TrimSpace(elem) != "" {
					n++
				}
			case map[string]any:
				if em, ok := elem["email"].(string); ok && strings.TrimSpace(em) != "" {
					n++
				} else if addr, ok := elem["address"].(string); ok && strings.TrimSpace(addr) != "" {
					n++
				}
			}
		}
		return n
	case []string:
		n := 0
		for _, s := range v {
			if strings.TrimSpace(s) != "" {
				n++
			}
		}
		return n
	case []byte:
		var parsed []any
		if err := json.Unmarshal(v, &parsed); err != nil {
			return 0
		}
		return countAttendeeEntries(parsed)
	default:
		return 0
	}
}

func calendarConfirmationRequiredResult(opID string, eventID int64, isCreate bool, totalRecipients int) SyncBatchOperationResult {
	previewEndpoint := "/api/v1/mailbox/calendars/events/sync-preview"
	if !isCreate && eventID > 0 {
		previewEndpoint = fmt.Sprintf("/api/v1/mailbox/calendars/events/%d/sync-preview", eventID)
	}
	return SyncBatchOperationResult{
		OpID:       opID,
		Collection: "calendar",
		Status:     "confirmation_required",
		Code:       codeSyncConfirmRequired,
		ErrorCode:  codeSyncConfirmRequired,
		Confirm: &BatchConfirmHint{
			PreviewEndpoint: previewEndpoint,
			TotalRecipients: totalRecipients,
		},
	}
}

type pgBatchWorkspaceStore struct {
	pool *pgxpool.Pool
}

func (s *pgBatchWorkspaceStore) beginTx(ctx context.Context, tenantID, mailboxID int64) (pgx.Tx, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.tenant_id', $1, true)`, strconv.FormatInt(tenantID, 10)); err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	if mailboxID > 0 {
		if _, err := tx.Exec(ctx, `SELECT set_config('urmail.mailbox_id', $1, true)`, strconv.FormatInt(mailboxID, 10)); err != nil {
			_ = tx.Rollback(ctx)
			return nil, err
		}
	}
	if _, err := tx.Exec(ctx, `SELECT set_config('urmail.trash_actor', 'device', true)`); err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	return tx, nil
}

func (s *pgBatchWorkspaceStore) ApplyNoteOp(ctx context.Context, tenantID, mailboxID int64, locale string, op SyncBatchOperation) (SyncBatchOperationResult, error) {
	if mailboxID <= 0 {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "forbidden", Code: "MAILBOX_REQUIRED", ErrorCode: "MAILBOX_REQUIRED"}, nil
	}
	tx, err := s.beginTx(ctx, tenantID, mailboxID)
	if err != nil {
		return SyncBatchOperationResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	switch op.Action {
	case "create":
		title, _ := payloadString(op.Payload, "title")
		title = strings.TrimSpace(title)
		if title == "" {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "rejected", Code: "TITLE_REQUIRED", ErrorCode: "TITLE_REQUIRED"}, nil
		}
		contentMD, _ := payloadString(op.Payload, "content_md")
		spaceID, hasSpace := payloadInt64(op.Payload, "space_id")
		if !hasSpace || spaceID <= 0 {
			err = tx.QueryRow(ctx, `
				SELECT id FROM workspace.note_spaces
				WHERE tenant_id = $1 AND owner_mailbox_id = $2
				ORDER BY id ASC LIMIT 1
			`, tenantID, mailboxID).Scan(&spaceID)
			if errors.Is(err, pgx.ErrNoRows) {
				err = tx.QueryRow(ctx, `
					INSERT INTO workspace.note_spaces (tenant_id, name, visibility, owner_mailbox_id)
					VALUES ($1, 'Personal', 'personal', $2)
					RETURNING id
				`, tenantID, mailboxID).Scan(&spaceID)
			}
			if err != nil {
				return SyncBatchOperationResult{}, err
			}
		} else {
			var okSpace int64
			err = tx.QueryRow(ctx, `
				SELECT id FROM workspace.note_spaces
				WHERE tenant_id = $1 AND id = $2
				  AND (owner_mailbox_id = $3 OR visibility = 'team')
			`, tenantID, spaceID, mailboxID).Scan(&okSpace)
			if errors.Is(err, pgx.ErrNoRows) {
				return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "forbidden", Code: "SPACE_FORBIDDEN", ErrorCode: "SPACE_FORBIDDEN"}, nil
			}
			if err != nil {
				return SyncBatchOperationResult{}, err
			}
		}

		var noteID int64
		var version int64
		err = tx.QueryRow(ctx, `
			INSERT INTO workspace.notes (tenant_id, space_id, title, content_md, author_mailbox_id, updated_by_mailbox_id, version)
			VALUES ($1, $2, $3, $4, $5, $5, 1)
			RETURNING id, version
		`, tenantID, spaceID, title, contentMD, mailboxID).Scan(&noteID, &version)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "notes",
			Status:     "applied",
			ID:         fmt.Sprintf("note:%d", noteID),
			Version:    version,
		}, nil

	case "update":
		noteID, pErr := parseBatchResourceID(op.ResourceID, "note")
		if pErr != nil {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "rejected", Code: "INVALID_RESOURCE_ID", ErrorCode: "INVALID_RESOURCE_ID"}, nil
		}
		var (
			spaceID            int64
			curTitle           string
			curContent         string
			curVersion         int64
			curUpdatedAt       time.Time
			updatedByMailboxID int64
		)
		err = tx.QueryRow(ctx, `
			SELECT n.space_id, n.title, n.content_md, n.version, n.updated_at,
			       COALESCE(n.updated_by_mailbox_id, n.author_mailbox_id)
			FROM workspace.notes n
			JOIN workspace.note_spaces s ON s.id = n.space_id AND s.tenant_id = n.tenant_id
			WHERE n.tenant_id = $1 AND n.id = $2
			  AND (s.owner_mailbox_id = $3 OR s.visibility = 'team' OR n.author_mailbox_id = $3)
			FOR UPDATE OF n
		`, tenantID, noteID, mailboxID).Scan(&spaceID, &curTitle, &curContent, &curVersion, &curUpdatedAt, &updatedByMailboxID)
		if errors.Is(err, pgx.ErrNoRows) {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "not_found", Code: "NOTE_NOT_FOUND", ErrorCode: "NOTE_NOT_FOUND"}, nil
		}
		if err != nil {
			return SyncBatchOperationResult{}, err
		}

		newTitle := curTitle
		if t, ok := payloadString(op.Payload, "title"); ok && strings.TrimSpace(t) != "" {
			newTitle = strings.TrimSpace(t)
		}
		newContent := curContent
		if c, ok := payloadString(op.Payload, "content_md"); ok {
			newContent = c
		}

		if op.ExpectedVersion > 0 && curVersion != op.ExpectedVersion {
			serverSnap := &BatchServerSnapshot{
				ID:                 fmt.Sprintf("note:%d", noteID),
				Version:            curVersion,
				UpdatedAt:          curUpdatedAt.UTC().Format(time.RFC3339),
				UpdatedByMailboxID: updatedByMailboxID,
			}
			onConflict := strings.TrimSpace(op.OnConflict)
			if onConflict == "" {
				onConflict = "keep_both"
			}
			if onConflict == "server_wins" {
				if err := tx.Commit(ctx); err != nil {
					return SyncBatchOperationResult{}, err
				}
				return SyncBatchOperationResult{
					OpID:       op.OpID,
					Collection: "notes",
					Status:     "conflict",
					Server:     serverSnap,
				}, nil
			}

			// on_conflict == "keep_both": idempotent per op_id inside the same transaction.
			metaFilter, _ := json.Marshal([]map[string]any{{
				"type":    "conflict_source",
				"note_id": noteID,
				"op_id":   op.OpID,
			}})
			var copyID int64
			var copyVersion int64
			err = tx.QueryRow(ctx, `
				SELECT id, version
				FROM workspace.notes
				WHERE tenant_id = $1 AND space_id = $2
				  AND linked_message_refs @> $3::jsonb
				ORDER BY id ASC
				LIMIT 1
			`, tenantID, spaceID, metaFilter).Scan(&copyID, &copyVersion)
			if errors.Is(err, pgx.ErrNoRows) {
				copyTitle := newTitle + " " + notesConflictCopySuffix(locale)
				err = tx.QueryRow(ctx, `
					INSERT INTO workspace.notes (
						tenant_id, space_id, title, content_md,
						author_mailbox_id, updated_by_mailbox_id, version, linked_message_refs
					)
					VALUES ($1, $2, $3, $4, $5, $5, 1, $6::jsonb)
					RETURNING id, version
				`, tenantID, spaceID, copyTitle, newContent, mailboxID, metaFilter).Scan(&copyID, &copyVersion)
			}
			if err != nil {
				return SyncBatchOperationResult{}, err
			}
			if err := tx.Commit(ctx); err != nil {
				return SyncBatchOperationResult{}, err
			}
			return SyncBatchOperationResult{
				OpID:       op.OpID,
				Collection: "notes",
				Status:     "conflict",
				Server:     serverSnap,
				ConflictCopy: &BatchConflictCopy{
					ID:      fmt.Sprintf("note:%d", copyID),
					Version: copyVersion,
				},
			}, nil
		}

		// Record revision before applying update.
		_, _ = tx.Exec(ctx, `
			INSERT INTO workspace.note_revisions (note_id, version, title, content_md, editor_mailbox_id)
			VALUES ($1, $2, $3, $4, $5)
		`, noteID, curVersion, curTitle, curContent, updatedByMailboxID)

		var nextVersion int64
		err = tx.QueryRow(ctx, `
			UPDATE workspace.notes
			SET title = $3,
			    content_md = $4,
			    updated_by_mailbox_id = $5,
			    version = version + 1,
			    updated_at = now()
			WHERE tenant_id = $1 AND id = $2
			RETURNING version
		`, tenantID, noteID, newTitle, newContent, mailboxID).Scan(&nextVersion)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "notes",
			Status:     "applied",
			ID:         fmt.Sprintf("note:%d", noteID),
			Version:    nextVersion,
		}, nil

	case "delete":
		noteID, pErr := parseBatchResourceID(op.ResourceID, "note")
		if pErr != nil {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "rejected", Code: "INVALID_RESOURCE_ID", ErrorCode: "INVALID_RESOURCE_ID"}, nil
		}
		var curVersion int64
		var curUpdatedAt time.Time
		err = tx.QueryRow(ctx, `
			SELECT n.version, n.updated_at
			FROM workspace.notes n
			JOIN workspace.note_spaces s ON s.id = n.space_id AND s.tenant_id = n.tenant_id
			WHERE n.tenant_id = $1 AND n.id = $2
			  AND (s.owner_mailbox_id = $3 OR n.author_mailbox_id = $3)
			FOR UPDATE OF n
		`, tenantID, noteID, mailboxID).Scan(&curVersion, &curUpdatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "not_found", Code: "NOTE_NOT_FOUND", ErrorCode: "NOTE_NOT_FOUND"}, nil
		}
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		if op.ExpectedVersion > 0 && curVersion != op.ExpectedVersion {
			return SyncBatchOperationResult{
				OpID:       op.OpID,
				Collection: "notes",
				Status:     "conflict",
				Server: &BatchServerSnapshot{
					ID:        fmt.Sprintf("note:%d", noteID),
					Version:   curVersion,
					UpdatedAt: curUpdatedAt.UTC().Format(time.RFC3339),
				},
			}, nil
		}
		if _, err := tx.Exec(ctx, `DELETE FROM workspace.notes WHERE tenant_id = $1 AND id = $2`, tenantID, noteID); err != nil {
			return SyncBatchOperationResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "notes",
			Status:     "applied",
			ID:         fmt.Sprintf("note:%d", noteID),
		}, nil

	case "restore_revision":
		noteID, pErr := parseBatchResourceID(op.ResourceID, "note")
		if pErr != nil {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "rejected", Code: "INVALID_RESOURCE_ID", ErrorCode: "INVALID_RESOURCE_ID"}, nil
		}
		revVersion, ok := payloadInt64(op.Payload, "revision_version")
		if !ok || revVersion <= 0 {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "rejected", Code: "REVISION_VERSION_REQUIRED", ErrorCode: "REVISION_VERSION_REQUIRED"}, nil
		}
		var revTitle, revContent string
		err = tx.QueryRow(ctx, `
			SELECT r.title, r.content_md
			FROM workspace.note_revisions r
			JOIN workspace.notes n ON n.id = r.note_id
			JOIN workspace.note_spaces s ON s.id = n.space_id AND s.tenant_id = n.tenant_id
			WHERE n.tenant_id = $1 AND r.note_id = $2 AND r.version = $3
			  AND (s.owner_mailbox_id = $4 OR s.visibility = 'team' OR n.author_mailbox_id = $4)
			LIMIT 1
		`, tenantID, noteID, revVersion, mailboxID).Scan(&revTitle, &revContent)
		if errors.Is(err, pgx.ErrNoRows) {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "not_found", Code: "REVISION_NOT_FOUND", ErrorCode: "REVISION_NOT_FOUND"}, nil
		}
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		var nextVersion int64
		err = tx.QueryRow(ctx, `
			UPDATE workspace.notes
			SET title = $3, content_md = $4, updated_by_mailbox_id = $5, version = version + 1, updated_at = now()
			WHERE tenant_id = $1 AND id = $2
			RETURNING version
		`, tenantID, noteID, revTitle, revContent, mailboxID).Scan(&nextVersion)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "notes",
			Status:     "applied",
			ID:         fmt.Sprintf("note:%d", noteID),
			Version:    nextVersion,
		}, nil
	}

	return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "rejected", Code: "UNSUPPORTED_ACTION", ErrorCode: "UNSUPPORTED_ACTION"}, nil
}

func (s *pgBatchWorkspaceStore) ApplyTaskOp(ctx context.Context, tenantID, mailboxID int64, op SyncBatchOperation) (SyncBatchOperationResult, error) {
	if mailboxID <= 0 {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "tasks", Status: "forbidden", Code: "MAILBOX_REQUIRED", ErrorCode: "MAILBOX_REQUIRED"}, nil
	}
	tx, err := s.beginTx(ctx, tenantID, mailboxID)
	if err != nil {
		return SyncBatchOperationResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	switch op.Action {
	case "create":
		title, _ := payloadString(op.Payload, "title")
		title = strings.TrimSpace(title)
		if title == "" {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "tasks", Status: "rejected", Code: "TITLE_REQUIRED", ErrorCode: "TITLE_REQUIRED"}, nil
		}
		desc, _ := payloadString(op.Payload, "description")
		status, _ := payloadString(op.Payload, "status")
		if status == "" {
			status = "todo"
		}
		priority, _ := payloadString(op.Payload, "priority")
		if priority == "" {
			priority = "medium"
		}
		pos, _ := payloadInt64(op.Payload, "position")

		var taskID, version int64
		err = tx.QueryRow(ctx, `
			INSERT INTO workspace.tasks (tenant_id, creator_mailbox_id, title, description, status, priority, position, scope_type, version)
			VALUES ($1, $2, $3, $4, $5, $6, $7, 'personal', 1)
			RETURNING id, version
		`, tenantID, mailboxID, title, desc, status, priority, pos).Scan(&taskID, &version)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "tasks",
			Status:     "applied",
			ID:         fmt.Sprintf("task:%d", taskID),
			Version:    version,
		}, nil

	case "update", "move_board":
		taskID, pErr := parseBatchResourceID(op.ResourceID, "task")
		if pErr != nil {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "tasks", Status: "rejected", Code: "INVALID_RESOURCE_ID", ErrorCode: "INVALID_RESOURCE_ID"}, nil
		}
		var (
			curTitle, curDesc, curStatus, curPriority string
			curPos                                    int64
			curVersion                                int64
			curUpdatedAt                              time.Time
		)
		err = tx.QueryRow(ctx, `
			SELECT title, description, status, priority, position, version, updated_at
			FROM workspace.tasks
			WHERE tenant_id = $1 AND id = $2
			  AND (creator_mailbox_id = $3 OR assignee_mailbox_id = $3 OR scope_type = 'team')
			FOR UPDATE
		`, tenantID, taskID, mailboxID).Scan(&curTitle, &curDesc, &curStatus, &curPriority, &curPos, &curVersion, &curUpdatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "tasks", Status: "not_found", Code: "TASK_NOT_FOUND", ErrorCode: "TASK_NOT_FOUND"}, nil
		}
		if err != nil {
			return SyncBatchOperationResult{}, err
		}

		conflict := false
		if op.ExpectedVersion > 0 && curVersion != op.ExpectedVersion {
			conflict = true
		} else if ts := strings.TrimSpace(op.ExpectedUpdatedAt); ts != "" {
			if parsed, tErr := time.Parse(time.RFC3339, ts); tErr == nil && !curUpdatedAt.UTC().Truncate(time.Second).Equal(parsed.UTC().Truncate(time.Second)) {
				conflict = true
			}
		}
		if conflict {
			return SyncBatchOperationResult{
				OpID:       op.OpID,
				Collection: "tasks",
				Status:     "conflict",
				Server: &BatchServerSnapshot{
					ID:        fmt.Sprintf("task:%d", taskID),
					Version:   curVersion,
					UpdatedAt: curUpdatedAt.UTC().Format(time.RFC3339),
				},
			}, nil
		}

		if v, ok := payloadString(op.Payload, "title"); ok && strings.TrimSpace(v) != "" {
			curTitle = strings.TrimSpace(v)
		}
		if v, ok := payloadString(op.Payload, "description"); ok {
			curDesc = v
		}
		if v, ok := payloadString(op.Payload, "status"); ok && v != "" {
			curStatus = v
		}
		if v, ok := payloadString(op.Payload, "priority"); ok && v != "" {
			curPriority = v
		}
		if v, ok := payloadInt64(op.Payload, "position"); ok {
			curPos = v
		}

		var nextVersion int64
		err = tx.QueryRow(ctx, `
			UPDATE workspace.tasks
			SET title = $3, description = $4, status = $5, priority = $6, position = $7,
			    version = version + 1, updated_at = now()
			WHERE tenant_id = $1 AND id = $2
			RETURNING version
		`, tenantID, taskID, curTitle, curDesc, curStatus, curPriority, curPos).Scan(&nextVersion)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "tasks",
			Status:     "applied",
			ID:         fmt.Sprintf("task:%d", taskID),
			Version:    nextVersion,
		}, nil

	case "delete":
		taskID, pErr := parseBatchResourceID(op.ResourceID, "task")
		if pErr != nil {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "tasks", Status: "rejected", Code: "INVALID_RESOURCE_ID", ErrorCode: "INVALID_RESOURCE_ID"}, nil
		}
		var curVersion int64
		var curUpdatedAt time.Time
		err = tx.QueryRow(ctx, `
			SELECT version, updated_at
			FROM workspace.tasks
			WHERE tenant_id = $1 AND id = $2
			  AND (creator_mailbox_id = $3 OR assignee_mailbox_id = $3)
			FOR UPDATE
		`, tenantID, taskID, mailboxID).Scan(&curVersion, &curUpdatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "tasks", Status: "not_found", Code: "TASK_NOT_FOUND", ErrorCode: "TASK_NOT_FOUND"}, nil
		}
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		if op.ExpectedVersion > 0 && curVersion != op.ExpectedVersion {
			return SyncBatchOperationResult{
				OpID:       op.OpID,
				Collection: "tasks",
				Status:     "conflict",
				Server: &BatchServerSnapshot{
					ID:        fmt.Sprintf("task:%d", taskID),
					Version:   curVersion,
					UpdatedAt: curUpdatedAt.UTC().Format(time.RFC3339),
				},
			}, nil
		}
		if _, err := tx.Exec(ctx, `DELETE FROM workspace.tasks WHERE tenant_id = $1 AND id = $2`, tenantID, taskID); err != nil {
			return SyncBatchOperationResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "tasks",
			Status:     "applied",
			ID:         fmt.Sprintf("task:%d", taskID),
		}, nil
	}
	return SyncBatchOperationResult{OpID: op.OpID, Collection: "tasks", Status: "rejected", Code: "UNSUPPORTED_ACTION", ErrorCode: "UNSUPPORTED_ACTION"}, nil
}

func (s *pgBatchWorkspaceStore) lookupDAVSourceDirection(ctx context.Context, tx pgx.Tx, tenantID, mailboxID int64, kind string, collectionID int64) (string, bool, error) {
	if tenantID <= 0 || mailboxID <= 0 || collectionID <= 0 {
		return "", false, nil
	}
	var dir string
	err := tx.QueryRow(ctx, `
		SELECT direction
		FROM workspace.dav_sources
		WHERE tenant_id = $1 AND mailbox_id = $2 AND kind = $3 AND collection_id = $4 AND revoked_at IS NULL
		LIMIT 1
	`, tenantID, mailboxID, kind, collectionID).Scan(&dir)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return dir, true, nil
}

func (s *pgBatchWorkspaceStore) ApplyContactOp(ctx context.Context, tenantID, mailboxID int64, op SyncBatchOperation) (SyncBatchOperationResult, error) {
	if mailboxID <= 0 {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "forbidden", Code: "MAILBOX_REQUIRED", ErrorCode: "MAILBOX_REQUIRED"}, nil
	}
	tx, err := s.beginTx(ctx, tenantID, mailboxID)
	if err != nil {
		return SyncBatchOperationResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	switch op.Action {
	case "create":
		abID, ok := payloadInt64(op.Payload, "addressbook_id")
		if !ok || abID <= 0 {
			err = tx.QueryRow(ctx, `
				SELECT id FROM public.mailbox_addressbooks
				WHERE tenant_id = $1 AND mailbox_id = $2 AND deleted_at IS NULL
				ORDER BY id ASC LIMIT 1
			`, tenantID, mailboxID).Scan(&abID)
			if errors.Is(err, pgx.ErrNoRows) {
				return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "not_found", Code: "ADDRESSBOOK_NOT_FOUND", ErrorCode: "ADDRESSBOOK_NOT_FOUND"}, nil
			}
			if err != nil {
				return SyncBatchOperationResult{}, err
			}
		}
		if dir, linked, dErr := s.lookupDAVSourceDirection(ctx, tx, tenantID, mailboxID, "contacts", abID); dErr == nil && linked && dir == "pull" {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "forbidden", Code: "DAV_SOURCE_READONLY", ErrorCode: "DAV_SOURCE_READONLY"}, nil
		}
		displayName, _ := payloadString(op.Payload, "display_name")
		givenName, _ := payloadString(op.Payload, "given_name")
		familyName, _ := payloadString(op.Payload, "family_name")
		note, _ := payloadString(op.Payload, "note")
		emailsJSON := []byte("[]")
		if raw, ok := op.Payload["emails"]; ok {
			if enc, mErr := json.Marshal(raw); mErr == nil {
				emailsJSON = enc
			}
		}
		phonesJSON := []byte("[]")
		if raw, ok := op.Payload["phones"]; ok {
			if enc, mErr := json.Marshal(raw); mErr == nil {
				phonesJSON = enc
			}
		}

		var contactID, version int64
		err = tx.QueryRow(ctx, `
			INSERT INTO public.mailbox_contacts (tenant_id, mailbox_id, addressbook_id, display_name, given_name, family_name, emails, phones, note)
			VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)
			RETURNING id, version
		`, tenantID, mailboxID, abID, displayName, givenName, familyName, emailsJSON, phonesJSON, note).Scan(&contactID, &version)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		_, _ = tx.Exec(ctx, `
			INSERT INTO public.mailbox_changes (tenant_id, mailbox_id, resource_type, resource_id, version, deleted)
			VALUES ($1, $2, 'contact', $3, $4, false)
		`, tenantID, mailboxID, contactID, version)
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "contacts",
			Status:     "applied",
			ID:         fmt.Sprintf("contact:%d", contactID),
			Version:    version,
		}, nil

	case "update":
		contactID, pErr := parseBatchResourceID(op.ResourceID, "contact")
		if pErr != nil {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "rejected", Code: "INVALID_RESOURCE_ID", ErrorCode: "INVALID_RESOURCE_ID"}, nil
		}
		var (
			abID         int64
			curVersion   int64
			displayName  string
			givenName    string
			familyName   string
			note         string
			curUpdatedAt time.Time
		)
		err = tx.QueryRow(ctx, `
			SELECT addressbook_id, version, display_name, given_name, family_name, note, updated_at
			FROM public.mailbox_contacts
			WHERE tenant_id = $1 AND mailbox_id = $2 AND id = $3 AND deleted_at IS NULL
			FOR UPDATE
		`, tenantID, mailboxID, contactID).Scan(&abID, &curVersion, &displayName, &givenName, &familyName, &note, &curUpdatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "not_found", Code: "CONTACT_NOT_FOUND", ErrorCode: "CONTACT_NOT_FOUND"}, nil
		}
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		if dir, linked, dErr := s.lookupDAVSourceDirection(ctx, tx, tenantID, mailboxID, "contacts", abID); dErr == nil && linked && dir == "pull" {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "forbidden", Code: "DAV_SOURCE_READONLY", ErrorCode: "DAV_SOURCE_READONLY"}, nil
		}
		if op.ExpectedVersion > 0 && curVersion != op.ExpectedVersion {
			return SyncBatchOperationResult{
				OpID:       op.OpID,
				Collection: "contacts",
				Status:     "conflict",
				Server: &BatchServerSnapshot{
					ID:        fmt.Sprintf("contact:%d", contactID),
					Version:   curVersion,
					UpdatedAt: curUpdatedAt.UTC().Format(time.RFC3339),
				},
			}, nil
		}
		if v, ok := payloadString(op.Payload, "display_name"); ok {
			displayName = v
		}
		if v, ok := payloadString(op.Payload, "given_name"); ok {
			givenName = v
		}
		if v, ok := payloadString(op.Payload, "family_name"); ok {
			familyName = v
		}
		if v, ok := payloadString(op.Payload, "note"); ok {
			note = v
		}
		var nextVersion int64
		err = tx.QueryRow(ctx, `
			UPDATE public.mailbox_contacts
			SET display_name = $4, given_name = $5, family_name = $6, note = $7,
			    version = version + 1, updated_at = now()
			WHERE tenant_id = $1 AND mailbox_id = $2 AND id = $3
			RETURNING version
		`, tenantID, mailboxID, contactID, displayName, givenName, familyName, note).Scan(&nextVersion)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		_, _ = tx.Exec(ctx, `
			INSERT INTO public.mailbox_changes (tenant_id, mailbox_id, resource_type, resource_id, version, deleted)
			VALUES ($1, $2, 'contact', $3, $4, false)
		`, tenantID, mailboxID, contactID, nextVersion)
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "contacts",
			Status:     "applied",
			ID:         fmt.Sprintf("contact:%d", contactID),
			Version:    nextVersion,
		}, nil

	case "delete":
		contactID, pErr := parseBatchResourceID(op.ResourceID, "contact")
		if pErr != nil {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "rejected", Code: "INVALID_RESOURCE_ID", ErrorCode: "INVALID_RESOURCE_ID"}, nil
		}
		var abID, curVersion int64
		var curUpdatedAt time.Time
		err = tx.QueryRow(ctx, `
			SELECT addressbook_id, version, updated_at
			FROM public.mailbox_contacts
			WHERE tenant_id = $1 AND mailbox_id = $2 AND id = $3 AND deleted_at IS NULL
			FOR UPDATE
		`, tenantID, mailboxID, contactID).Scan(&abID, &curVersion, &curUpdatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "not_found", Code: "CONTACT_NOT_FOUND", ErrorCode: "CONTACT_NOT_FOUND"}, nil
		}
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		if dir, linked, dErr := s.lookupDAVSourceDirection(ctx, tx, tenantID, mailboxID, "contacts", abID); dErr == nil && linked && dir == "pull" {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "forbidden", Code: "DAV_SOURCE_READONLY", ErrorCode: "DAV_SOURCE_READONLY"}, nil
		}
		if op.ExpectedVersion > 0 && curVersion != op.ExpectedVersion {
			return SyncBatchOperationResult{
				OpID:       op.OpID,
				Collection: "contacts",
				Status:     "conflict",
				Server: &BatchServerSnapshot{
					ID:        fmt.Sprintf("contact:%d", contactID),
					Version:   curVersion,
					UpdatedAt: curUpdatedAt.UTC().Format(time.RFC3339),
				},
			}, nil
		}
		// Soft trash (workspace.trash_stamp trigger sets purge_after = deleted_at + 30d and trashed_by = 'device').
		var nextVersion int64
		err = tx.QueryRow(ctx, `
			UPDATE public.mailbox_contacts
			SET deleted_at = now(), version = version + 1, updated_at = now()
			WHERE tenant_id = $1 AND mailbox_id = $2 AND id = $3
			RETURNING version
		`, tenantID, mailboxID, contactID).Scan(&nextVersion)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		_, _ = tx.Exec(ctx, `
			INSERT INTO public.mailbox_changes (tenant_id, mailbox_id, resource_type, resource_id, version, deleted, trashed)
			VALUES ($1, $2, 'contact', $3, $4, true, true)
		`, tenantID, mailboxID, contactID, nextVersion)
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "contacts",
			Status:     "applied",
			ID:         fmt.Sprintf("contact:%d", contactID),
			Version:    nextVersion,
		}, nil
	}
	return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "rejected", Code: "UNSUPPORTED_ACTION", ErrorCode: "UNSUPPORTED_ACTION"}, nil
}

// ApplyCalendarOp enforces the M5 hard redline: any create/update/delete/rsvp with
// attendees > 0 OR targeting a writable external DAV source MUST NOT execute in batch
// and MUST return status="confirmation_required", code="SYNC_CONFIRM_REQUIRED" with
// preview_endpoint and total_recipients. Batch NEVER mints or carries X-Urmail-Sync-Confirm.
func (s *pgBatchWorkspaceStore) ApplyCalendarOp(ctx context.Context, tenantID, mailboxID int64, op SyncBatchOperation) (SyncBatchOperationResult, error) {
	if mailboxID <= 0 {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "forbidden", Code: "MAILBOX_REQUIRED", ErrorCode: "MAILBOX_REQUIRED"}, nil
	}
	tx, err := s.beginTx(ctx, tenantID, mailboxID)
	if err != nil {
		return SyncBatchOperationResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	payloadRecipients := countAttendeeEntries(op.Payload["attendees"])

	if op.Action == "create" {
		calID, ok := payloadInt64(op.Payload, "calendar_id")
		if !ok || calID <= 0 {
			err = tx.QueryRow(ctx, `
				SELECT id FROM public.mailbox_calendars
				WHERE tenant_id = $1 AND mailbox_id = $2 AND deleted_at IS NULL
				ORDER BY id ASC LIMIT 1
			`, tenantID, mailboxID).Scan(&calID)
			if errors.Is(err, pgx.ErrNoRows) {
				return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "not_found", Code: "CALENDAR_NOT_FOUND", ErrorCode: "CALENDAR_NOT_FOUND"}, nil
			}
			if err != nil {
				return SyncBatchOperationResult{}, err
			}
		}
		dir, linked, dErr := s.lookupDAVSourceDirection(ctx, tx, tenantID, mailboxID, "calendar", calID)
		if dErr != nil {
			return SyncBatchOperationResult{}, dErr
		}
		if linked && dir == "pull" {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "forbidden", Code: "DAV_SOURCE_READONLY", ErrorCode: "DAV_SOURCE_READONLY"}, nil
		}
		if payloadRecipients > 0 || (linked && (dir == "push" || dir == "both")) {
			return calendarConfirmationRequiredResult(op.OpID, 0, true, payloadRecipients), nil
		}

		summary, _ := payloadString(op.Payload, "summary")
		description, _ := payloadString(op.Payload, "description")
		location, _ := payloadString(op.Payload, "location")
		startsStr, _ := payloadString(op.Payload, "starts_at")
		endsStr, _ := payloadString(op.Payload, "ends_at")
		startsAt, sErr := time.Parse(time.RFC3339, startsStr)
		endsAt, eErr := time.Parse(time.RFC3339, endsStr)
		if sErr != nil || eErr != nil || !endsAt.After(startsAt) {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "rejected", Code: "INVALID_TIME_RANGE", ErrorCode: "INVALID_TIME_RANGE"}, nil
		}
		allDay, _ := payloadBool(op.Payload, "all_day")
		tz, _ := payloadString(op.Payload, "timezone")
		if tz == "" {
			tz = "UTC"
		}
		uid, _ := payloadString(op.Payload, "uid")
		if strings.TrimSpace(uid) == "" {
			uid = fmt.Sprintf("urmail-%d-%s", mailboxID, op.OpID)
		}

		var eventID, version int64
		err = tx.QueryRow(ctx, `
			INSERT INTO public.mailbox_events (
				tenant_id, mailbox_id, calendar_id, uid, summary, description, location,
				starts_at, ends_at, all_day, timezone, attendees
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, '[]'::jsonb)
			RETURNING id, version
		`, tenantID, mailboxID, calID, uid, summary, description, location, startsAt, endsAt, allDay, tz).Scan(&eventID, &version)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		_, _ = tx.Exec(ctx, `
			INSERT INTO public.mailbox_changes (tenant_id, mailbox_id, resource_type, resource_id, version, deleted)
			VALUES ($1, $2, 'event', $3, $4, false)
		`, tenantID, mailboxID, eventID, version)
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "calendar",
			Status:     "applied",
			ID:         fmt.Sprintf("event:%d", eventID),
			Version:    version,
		}, nil
	}

	// update / delete / rsvp: load existing event first.
	eventID, pErr := parseBatchResourceID(op.ResourceID, "event")
	if pErr != nil {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "rejected", Code: "INVALID_RESOURCE_ID", ErrorCode: "INVALID_RESOURCE_ID"}, nil
	}
	var (
		calID            int64
		curVersion       int64
		curSummary       string
		curDesc          string
		curLocation      string
		curStarts        time.Time
		curEnds          time.Time
		curUpdatedAt     time.Time
		existingAttBytes []byte
	)
	err = tx.QueryRow(ctx, `
		SELECT calendar_id, version, summary, description, location, starts_at, ends_at, updated_at, attendees
		FROM public.mailbox_events
		WHERE tenant_id = $1 AND mailbox_id = $2 AND id = $3 AND deleted_at IS NULL
		FOR UPDATE
	`, tenantID, mailboxID, eventID).Scan(&calID, &curVersion, &curSummary, &curDesc, &curLocation, &curStarts, &curEnds, &curUpdatedAt, &existingAttBytes)
	if errors.Is(err, pgx.ErrNoRows) {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "not_found", Code: "EVENT_NOT_FOUND", ErrorCode: "EVENT_NOT_FOUND"}, nil
	}
	if err != nil {
		return SyncBatchOperationResult{}, err
	}

	dir, linked, dErr := s.lookupDAVSourceDirection(ctx, tx, tenantID, mailboxID, "calendar", calID)
	if dErr != nil {
		return SyncBatchOperationResult{}, dErr
	}
	if linked && dir == "pull" {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "forbidden", Code: "DAV_SOURCE_READONLY", ErrorCode: "DAV_SOURCE_READONLY"}, nil
	}

	existingRecipients := countAttendeeEntries(existingAttBytes)
	totalRecipients := max(existingRecipients, payloadRecipients)
	if totalRecipients > 0 || op.Action == "rsvp" || (linked && (dir == "push" || dir == "both")) {
		return calendarConfirmationRequiredResult(op.OpID, eventID, false, totalRecipients), nil
	}

	if op.ExpectedVersion > 0 && curVersion != op.ExpectedVersion {
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "calendar",
			Status:     "conflict",
			Server: &BatchServerSnapshot{
				ID:        fmt.Sprintf("event:%d", eventID),
				Version:   curVersion,
				UpdatedAt: curUpdatedAt.UTC().Format(time.RFC3339),
			},
		}, nil
	}

	switch op.Action {
	case "update":
		if v, ok := payloadString(op.Payload, "summary"); ok {
			curSummary = v
		}
		if v, ok := payloadString(op.Payload, "description"); ok {
			curDesc = v
		}
		if v, ok := payloadString(op.Payload, "location"); ok {
			curLocation = v
		}
		if v, ok := payloadString(op.Payload, "starts_at"); ok {
			if parsed, tErr := time.Parse(time.RFC3339, v); tErr == nil {
				curStarts = parsed
			}
		}
		if v, ok := payloadString(op.Payload, "ends_at"); ok {
			if parsed, tErr := time.Parse(time.RFC3339, v); tErr == nil {
				curEnds = parsed
			}
		}
		if !curEnds.After(curStarts) {
			return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "rejected", Code: "INVALID_TIME_RANGE", ErrorCode: "INVALID_TIME_RANGE"}, nil
		}
		var nextVersion int64
		err = tx.QueryRow(ctx, `
			UPDATE public.mailbox_events
			SET summary = $4, description = $5, location = $6, starts_at = $7, ends_at = $8,
			    version = version + 1, updated_at = now()
			WHERE tenant_id = $1 AND mailbox_id = $2 AND id = $3
			RETURNING version
		`, tenantID, mailboxID, eventID, curSummary, curDesc, curLocation, curStarts, curEnds).Scan(&nextVersion)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		_, _ = tx.Exec(ctx, `
			INSERT INTO public.mailbox_changes (tenant_id, mailbox_id, resource_type, resource_id, version, deleted)
			VALUES ($1, $2, 'event', $3, $4, false)
		`, tenantID, mailboxID, eventID, nextVersion)
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "calendar",
			Status:     "applied",
			ID:         fmt.Sprintf("event:%d", eventID),
			Version:    nextVersion,
		}, nil

	case "delete":
		// Soft trash only; workspace.trash_stamp trigger stamps purge_after (+30d) and trashed_by='device'.
		var nextVersion int64
		err = tx.QueryRow(ctx, `
			UPDATE public.mailbox_events
			SET deleted_at = now(), status = 'cancelled', version = version + 1, updated_at = now()
			WHERE tenant_id = $1 AND mailbox_id = $2 AND id = $3
			RETURNING version
		`, tenantID, mailboxID, eventID).Scan(&nextVersion)
		if err != nil {
			return SyncBatchOperationResult{}, err
		}
		_, _ = tx.Exec(ctx, `
			INSERT INTO public.mailbox_changes (tenant_id, mailbox_id, resource_type, resource_id, version, deleted, trashed)
			VALUES ($1, $2, 'event', $3, $4, true, true)
		`, tenantID, mailboxID, eventID, nextVersion)
		if err := tx.Commit(ctx); err != nil {
			return SyncBatchOperationResult{}, err
		}
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "calendar",
			Status:     "applied",
			ID:         fmt.Sprintf("event:%d", eventID),
			Version:    nextVersion,
		}, nil
	}

	return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "rejected", Code: "UNSUPPORTED_ACTION", ErrorCode: "UNSUPPORTED_ACTION"}, nil
}

func (s *pgBatchWorkspaceStore) ApplyNotificationOp(ctx context.Context, tenantID, mailboxID int64, op SyncBatchOperation) (SyncBatchOperationResult, error) {
	if mailboxID <= 0 {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "notifications", Status: "forbidden", Code: "MAILBOX_REQUIRED", ErrorCode: "MAILBOX_REQUIRED"}, nil
	}
	notifID, pErr := parseBatchResourceID(op.ResourceID, "notification")
	if pErr != nil {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "notifications", Status: "rejected", Code: "INVALID_RESOURCE_ID", ErrorCode: "INVALID_RESOURCE_ID"}, nil
	}
	tx, err := s.beginTx(ctx, tenantID, mailboxID)
	if err != nil {
		return SyncBatchOperationResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var readAt pgtype.Timestamptz
	err = tx.QueryRow(ctx, `
		UPDATE workspace.notifications
		SET read_at = COALESCE(read_at, now())
		WHERE tenant_id = $1 AND mailbox_id = $2 AND id = $3
		RETURNING read_at
	`, tenantID, mailboxID, notifID).Scan(&readAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "notifications", Status: "not_found", Code: "NOTIFICATION_NOT_FOUND", ErrorCode: "NOTIFICATION_NOT_FOUND"}, nil
	}
	if err != nil {
		return SyncBatchOperationResult{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return SyncBatchOperationResult{}, err
	}
	return SyncBatchOperationResult{
		OpID:       op.OpID,
		Collection: "notifications",
		Status:     "applied",
		ID:         fmt.Sprintf("notification:%d", notifID),
	}, nil
}
