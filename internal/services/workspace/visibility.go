package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/store"
	"github.com/bushixiucai/urmail/internal/timeutil"
)

func (s *PGStore) taskMutation(ctx context.Context, tenantID int64, fn func(*Service) (*Task, error)) (*Task, error) {
	var task *Task
	err := s.withTx(ctx, tenantID, func(tx pgx.Tx) error {
		var err error
		task, err = fn(NewService(&PGStore{pool: s.pool, tx: tx}))
		return err
	})
	if err != nil {
		return nil, err
	}
	return task, nil
}

func (s *PGStore) taskLock() string {
	if s.tx != nil {
		return " FOR UPDATE"
	}
	return ""
}
func sameScopeID(a, b *int64) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }

func (s *Service) validateAssignee(ctx context.Context, t Task) error {
	if t.AssigneeMailboxID == nil {
		return nil
	}
	assignee := *t.AssigneeMailboxID
	if assignee <= 0 {
		return ErrInvalidInput
	}
	active, err := s.store.IsActiveMailbox(ctx, t.TenantID, assignee)
	if err != nil {
		return err
	}
	if !active {
		return ErrInvalidInput
	}
	err = s.authorizeScope(ctx, t.TenantID, assignee, t.ScopeType, t.ScopeID, t.CreatorMailboxID)
	if errors.Is(err, ErrForbidden) {
		return ErrInvalidInput
	}
	return err
}

// ScopeOption describes an organization scope the caller belongs to.
type ScopeOption struct {
	Kind string `json:"kind"`
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// ScopeOptions lists the viewer’s departments and groups in one query.
func (s *Service) ScopeOptions(ctx context.Context, tenantID, viewer int64) ([]ScopeOption, error) {
	out := []ScopeOption{}
	pg, ok := s.store.(*PGStore)
	if !ok {
		return out, nil
	}
	err := pg.withTx(ctx, tenantID, func(tx pgx.Tx) error {
		rows, err := db.Queries(tx).PlatformWorkspaceScopeOptions(ctx, store.PlatformWorkspaceScopeOptionsParams{TenantID: tenantID, MailboxID: viewer})
		if err != nil {
			return err
		}
		for _, row := range rows {
			out = append(out, ScopeOption{Kind: row.Kind, ID: row.ID, Name: row.Name})
		}
		return nil
	})
	return out, err
}

func idValue(value pgtype.Int8) *int64 {
	if value.Valid {
		return &value.Int64
	}
	return nil
}

func optionalID(value *int64) pgtype.Int8 {
	if value == nil {
		return pgtype.Int8{}
	}
	return pgtype.Int8{Int64: *value, Valid: true}
}

func visibleTask(row store.WorkspaceTasks, viewer int64) Task {
	task := Task{
		ID: row.ID, TenantID: row.TenantID, CreatorMailboxID: row.CreatorMailboxID,
		AssigneeMailboxID: idValue(row.AssigneeMailboxID), Title: row.Title, Description: row.Description, Status: row.Status, Priority: row.Priority, Position: int(row.Position),
		ScopeType: row.ScopeType, ScopeID: idValue(row.ScopeID), CanChangeScope: row.CreatorMailboxID == viewer,
		SourceMessageUID: idValue(row.SourceMessageUid),
		CreatedAt:        timeutil.FromMicro(row.CreatedAt).UTC(), UpdatedAt: timeutil.FromMicro(row.UpdatedAt).UTC(),
	}
	if row.SourceSubject.Valid {
		task.SourceSubject = &row.SourceSubject.String
	}
	if row.SourceFolder.Valid {
		task.SourceFolder = &row.SourceFolder.String
	}
	if row.DueDate.Valid && row.DueTimezone.Valid {
		task.DueDate = row.DueDate.Time.Format(time.DateOnly)
		task.DueTimezone = row.DueTimezone.String
	}
	if row.DueAt != 0 {
		due := timeutil.FromMicro(row.DueAt).UTC()
		task.DueAt = &due
	}
	return task
}
func (s *PGStore) visibleTasks(ctx context.Context, tenantID, viewer int64, filter TaskFilter) ([]Task, error) {
	var out []Task
	err := s.withTx(ctx, tenantID, func(tx pgx.Tx) error {
		rows, err := db.Queries(tx).PlatformWorkspaceVisibleTasks(ctx, store.PlatformWorkspaceVisibleTasksParams{
			TenantID: tenantID, Viewer: viewer, TaskStatus: filter.Status, ScopeKind: filter.ScopeType, ScopeID: optionalID(filter.ScopeID), Assignee: optionalID(filter.AssigneeMailboxID)})
		if err != nil {
			return err
		}
		out = make([]Task, len(rows))
		for i, row := range rows {
			out[i] = visibleTask(row, viewer)
		}
		return nil
	})
	return out, err
}

func (s *PGStore) visibleSpaces(ctx context.Context, tenantID, viewer int64) ([]NoteSpace, error) {
	out := []NoteSpace{}
	err := s.withTx(ctx, tenantID, func(tx pgx.Tx) error {
		rows, err := db.Queries(tx).PlatformWorkspaceVisibleSpaces(ctx, store.PlatformWorkspaceVisibleSpacesParams{TenantID: tenantID, Viewer: viewer})
		if err != nil {
			return err
		}
		for _, row := range rows {
			out = append(out, NoteSpace{ID: row.ID, TenantID: row.TenantID, Name: row.Name, Visibility: row.Visibility, ScopeID: idValue(row.ScopeID), OwnerMailboxID: row.OwnerMailboxID, CreatedAt: timeutil.FromMicro(row.CreatedAt).UTC(), UpdatedAt: timeutil.FromMicro(row.UpdatedAt).UTC()})
		}
		return nil
	})
	return out, err
}

// RecentNote includes the display name of the visible note space.
type RecentNote struct {
	Note
	SpaceName string `json:"space_name"`
}

// RecentNotes returns a bounded projection and whether this store supports it.
func (s *Service) RecentNotes(ctx context.Context, tenantID, viewer int64, limit int) ([]RecentNote, bool, error) {
	pg, ok := s.store.(*PGStore)
	if !ok {
		return nil, false, nil
	}
	if limit < 1 || limit > 20 {
		return nil, true, ErrInvalidInput
	}
	maxRows := int32(limit)
	out := []RecentNote{}
	err := pg.withTx(ctx, tenantID, func(tx pgx.Tx) error {
		rows, err := db.Queries(tx).PlatformWorkspaceRecentNotes(ctx, store.PlatformWorkspaceRecentNotesParams{TenantID: tenantID, Viewer: viewer, MaxRows: maxRows})
		if err != nil {
			return err
		}
		for _, r := range rows {
			n := r.WorkspaceNotes
			note := Note{ID: n.ID, TenantID: n.TenantID, SpaceID: n.SpaceID, Title: n.Title, ContentMD: n.ContentMd, AuthorMailboxID: n.AuthorMailboxID, UpdatedByMailboxID: idValue(n.UpdatedByMailboxID), Version: int(n.Version), LinkedTaskIDs: n.LinkedTaskIds, CreatedAt: timeutil.FromMicro(n.CreatedAt).UTC(), UpdatedAt: timeutil.FromMicro(n.UpdatedAt).UTC()}
			if err = json.Unmarshal(n.LinkedMessageRefs, &note.LinkedMessageRefs); err != nil {
				return err
			}
			out = append(out, RecentNote{note, r.SpaceName})
		}
		return nil
	})
	return out, true, err
}

// TaskSummary combines visible open task counts with the highest ranked tasks.
type TaskSummary struct {
	Tasks   []Task `json:"tasks"`
	Open    int    `json:"open_count"`
	Overdue int    `json:"overdue_count"`
	PastDue bool   `json:"has_overdue"`
}

// TaskSummary ranks tasks relative to the member’s local day boundaries.
func (s *Service) TaskSummary(ctx context.Context, tenantID, viewer int64, today, tomorrow time.Time) (TaskSummary, error) {
	out := TaskSummary{Tasks: []Task{}}
	pg, ok := s.store.(*PGStore)
	if !ok {
		return out, ErrInvalidInput
	}
	err := pg.withTx(ctx, tenantID, func(tx pgx.Tx) error {
		rows, err := db.Queries(tx).PlatformWorkspaceTaskSummary(ctx, store.PlatformWorkspaceTaskSummaryParams{TenantID: tenantID, Viewer: viewer, DayStart: today.Format(time.RFC3339Nano), DayEnd: tomorrow.Format(time.RFC3339Nano)})
		if err != nil {
			return err
		}
		for _, row := range rows {
			out.Tasks = append(out.Tasks, visibleTask(row.WorkspaceTasks, viewer))
			out.Open, out.Overdue, out.PastDue = int(row.Total), int(row.Overdue), row.Past
		}
		return nil
	})
	return out, err
}
