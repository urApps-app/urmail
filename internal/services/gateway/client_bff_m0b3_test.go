package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/resourcetoken"
	mailsync "github.com/bushixiucai/urmail/internal/services/mailbox/sync"
)

// fakeBatchIdempotencyStore models PGClientBatchIdempotencyStore in memory for DB-less tests,
// supporting both Idempotency-Key replay and per-op_id deduplication across keys.
type fakeBatchIdempotencyStore struct {
	mu      sync.Mutex
	byKey   map[string]cachedBatchEntry
	entries []cachedBatchEntry
}

type cachedBatchEntry struct {
	tenantID  int64
	profileID int64
	opIDs     []string
	status    int
	body      []byte
}

func newFakeBatchIdempotencyStore() *fakeBatchIdempotencyStore {
	return &fakeBatchIdempotencyStore{byKey: make(map[string]cachedBatchEntry)}
}

func (s *fakeBatchIdempotencyStore) Get(_ context.Context, key string) (int, []byte, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.byKey[key]
	return e.status, e.body, ok
}

func (s *fakeBatchIdempotencyStore) Put(_ context.Context, key string, tenantID int64, status int, body []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e := cachedBatchEntry{tenantID: tenantID, status: status, body: append([]byte(nil), body...)}
	s.byKey[key] = e
	s.entries = append(s.entries, e)
}

func (s *fakeBatchIdempotencyStore) GetBatch(_ context.Context, tenantID, profileID int64, rawKey string) (int, []byte, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := fmt.Sprintf("%d:%d:%s", tenantID, profileID, rawKey)
	e, ok := s.byKey[k]
	return e.status, e.body, ok
}

func (s *fakeBatchIdempotencyStore) PutBatch(_ context.Context, tenantID, profileID int64, rawKey string, opIDs []string, status int, body []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := fmt.Sprintf("%d:%d:%s", tenantID, profileID, rawKey)
	e := cachedBatchEntry{
		tenantID:  tenantID,
		profileID: profileID,
		opIDs:     append([]string(nil), opIDs...),
		status:    status,
		body:      append([]byte(nil), body...),
	}
	s.byKey[k] = e
	s.entries = append(s.entries, e)
}

func (s *fakeBatchIdempotencyStore) LookupBatchOpResults(_ context.Context, tenantID, profileID int64, opIDs []string) map[string]SyncBatchOperationResult {
	s.mu.Lock()
	defer s.mu.Unlock()
	wanted := make(map[string]struct{}, len(opIDs))
	for _, id := range opIDs {
		wanted[id] = struct{}{}
	}
	out := make(map[string]SyncBatchOperationResult)
	for i := len(s.entries) - 1; i >= 0; i-- {
		e := s.entries[i]
		if e.tenantID != tenantID || e.profileID != profileID {
			continue
		}
		var resp SyncBatchResponse
		if err := json.Unmarshal(e.body, &resp); err != nil {
			continue
		}
		for _, r := range resp.Results {
			if _, ok := wanted[r.OpID]; !ok {
				continue
			}
			if _, exists := out[r.OpID]; exists {
				continue
			}
			if isTerminalIdempotentOpStatus(r.Status) {
				out[r.OpID] = r
			}
		}
	}
	return out
}

type fakeNoteRecord struct {
	id                 int64
	spaceID            int64
	title              string
	contentMD          string
	version            int64
	updatedAt          time.Time
	updatedByMailboxID int64
	conflictSourceOpID string
}

type fakeEventRecord struct {
	id               int64
	calendarID       int64
	summary          string
	version          int64
	attendees        []string
	writableExternal bool
	readonlyExternal bool
	mutated          bool
}

type fakeBatchWorkspaceStore struct {
	mu         sync.Mutex
	nextNoteID int64
	notes      map[int64]*fakeNoteRecord
	events     map[int64]*fakeEventRecord
	noteCopies int
	tasks      map[int64]int64 // id -> version
	notifsRead map[int64]bool
}

func newFakeBatchWorkspaceStore() *fakeBatchWorkspaceStore {
	return &fakeBatchWorkspaceStore{
		nextNoteID: 300,
		notes: map[int64]*fakeNoteRecord{
			88: {
				id:                 88,
				spaceID:            1,
				title:              "Weekly Plan",
				contentMD:          "server content",
				version:            13,
				updatedAt:          time.Date(2026, 12, 16, 9, 0, 0, 0, time.UTC),
				updatedByMailboxID: 45,
			},
		},
		events: map[int64]*fakeEventRecord{
			77: {
				id:         77,
				calendarID: 10,
				summary:    "Team Sync",
				version:    3,
				attendees:  []string{"a@example.com", "b@example.com", "c@example.com", "d@example.com", "e@example.com"},
			},
			78: {
				id:               78,
				calendarID:       11,
				summary:          "External Cal",
				version:          2,
				writableExternal: true,
			},
			79: {
				id:         79,
				calendarID: 10,
				summary:    "Personal Focus",
				version:    1,
			},
		},
		tasks:      map[int64]int64{10: 2},
		notifsRead: map[int64]bool{},
	}
}

func (s *fakeBatchWorkspaceStore) ApplyNoteOp(_ context.Context, _, mailboxID int64, locale string, op SyncBatchOperation) (SyncBatchOperationResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	noteID, err := parseBatchResourceID(op.ResourceID, "note")
	if err != nil {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "rejected", Code: "INVALID_RESOURCE_ID"}, nil
	}
	n, ok := s.notes[noteID]
	if !ok {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "not_found"}, nil
	}
	if op.Action == "delete" {
		delete(s.notes, noteID)
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "notes", Status: "applied", ID: fmt.Sprintf("note:%d", noteID)}, nil
	}
	if op.ExpectedVersion > 0 && n.version != op.ExpectedVersion {
		snap := &BatchServerSnapshot{
			ID:                 fmt.Sprintf("note:%d", n.id),
			Version:            n.version,
			UpdatedAt:          n.updatedAt.Format(time.RFC3339),
			UpdatedByMailboxID: n.updatedByMailboxID,
		}
		onConflict := op.OnConflict
		if onConflict == "" {
			onConflict = "keep_both"
		}
		if onConflict == "server_wins" {
			return SyncBatchOperationResult{
				OpID:       op.OpID,
				Collection: "notes",
				Status:     "conflict",
				Server:     snap,
			}, nil
		}
		for _, existing := range s.notes {
			if existing.conflictSourceOpID == op.OpID {
				return SyncBatchOperationResult{
					OpID:         op.OpID,
					Collection:   "notes",
					Status:       "conflict",
					Server:       snap,
					ConflictCopy: &BatchConflictCopy{ID: fmt.Sprintf("note:%d", existing.id), Version: existing.version},
				}, nil
			}
		}
		s.nextNoteID++
		s.noteCopies++
		title, _ := payloadString(op.Payload, "title")
		if title == "" {
			title = n.title
		}
		content, _ := payloadString(op.Payload, "content_md")
		copyRec := &fakeNoteRecord{
			id:                 s.nextNoteID,
			spaceID:            n.spaceID,
			title:              title + " " + notesConflictCopySuffix(locale),
			contentMD:          content,
			version:            1,
			updatedAt:          time.Now().UTC(),
			updatedByMailboxID: mailboxID,
			conflictSourceOpID: op.OpID,
		}
		s.notes[copyRec.id] = copyRec
		return SyncBatchOperationResult{
			OpID:         op.OpID,
			Collection:   "notes",
			Status:       "conflict",
			Server:       snap,
			ConflictCopy: &BatchConflictCopy{ID: fmt.Sprintf("note:%d", copyRec.id), Version: 1},
		}, nil
	}

	n.version++
	n.updatedByMailboxID = mailboxID
	return SyncBatchOperationResult{
		OpID:       op.OpID,
		Collection: "notes",
		Status:     "applied",
		ID:         fmt.Sprintf("note:%d", n.id),
		Version:    n.version,
	}, nil
}

func (s *fakeBatchWorkspaceStore) ApplyTaskOp(_ context.Context, _, _ int64, op SyncBatchOperation) (SyncBatchOperationResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id, err := parseBatchResourceID(op.ResourceID, "task")
	if err != nil {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "tasks", Status: "rejected"}, nil
	}
	v, ok := s.tasks[id]
	if !ok {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "tasks", Status: "not_found"}, nil
	}
	if op.ExpectedVersion > 0 && v != op.ExpectedVersion {
		return SyncBatchOperationResult{
			OpID:       op.OpID,
			Collection: "tasks",
			Status:     "conflict",
			Server:     &BatchServerSnapshot{ID: fmt.Sprintf("task:%d", id), Version: v},
		}, nil
	}
	s.tasks[id] = v + 1
	return SyncBatchOperationResult{OpID: op.OpID, Collection: "tasks", Status: "applied", ID: fmt.Sprintf("task:%d", id), Version: v + 1}, nil
}

func (s *fakeBatchWorkspaceStore) ApplyContactOp(_ context.Context, _, _ int64, op SyncBatchOperation) (SyncBatchOperationResult, error) {
	return SyncBatchOperationResult{OpID: op.OpID, Collection: "contacts", Status: "applied", ID: op.ResourceID, Version: 2}, nil
}

func (s *fakeBatchWorkspaceStore) ApplyCalendarOp(_ context.Context, _, _ int64, op SyncBatchOperation) (SyncBatchOperationResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	payloadRecipients := countAttendeeEntries(op.Payload["attendees"])
	if op.Action == "create" {
		if payloadRecipients > 0 {
			return calendarConfirmationRequiredResult(op.OpID, 0, true, payloadRecipients), nil
		}
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "applied", ID: "event:200", Version: 1}, nil
	}
	eventID, err := parseBatchResourceID(op.ResourceID, "event")
	if err != nil {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "rejected"}, nil
	}
	ev, ok := s.events[eventID]
	if !ok {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "not_found"}, nil
	}
	if ev.readonlyExternal {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "forbidden", Code: "DAV_SOURCE_READONLY"}, nil
	}
	totalRecipients := max(len(ev.attendees), payloadRecipients)
	if totalRecipients > 0 || op.Action == "rsvp" || ev.writableExternal {
		return calendarConfirmationRequiredResult(op.OpID, eventID, false, totalRecipients), nil
	}
	ev.mutated = true
	ev.version++
	return SyncBatchOperationResult{OpID: op.OpID, Collection: "calendar", Status: "applied", ID: fmt.Sprintf("event:%d", ev.id), Version: ev.version}, nil
}

func (s *fakeBatchWorkspaceStore) ApplyNotificationOp(_ context.Context, _, _ int64, op SyncBatchOperation) (SyncBatchOperationResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id, err := parseBatchResourceID(op.ResourceID, "notification")
	if err != nil {
		return SyncBatchOperationResult{OpID: op.OpID, Collection: "notifications", Status: "rejected"}, nil
	}
	s.notifsRead[id] = true
	return SyncBatchOperationResult{OpID: op.OpID, Collection: "notifications", Status: "applied", ID: fmt.Sprintf("notification:%d", id)}, nil
}

func newM0B3TestRouter(t *testing.T, scopes []string) (*gin.Engine, *fakeBatchWorkspaceStore) {
	t.Helper()
	gin.SetMode(gin.TestMode)

	wsStore := newFakeBatchWorkspaceStore()
	backend := &PGClientSyncBackend{batchStore: wsStore}
	codec, err := mailsync.NewCodec(bytes.Repeat([]byte{0x44}, 32))
	if err != nil {
		t.Fatalf("NewCodec: %v", err)
	}
	signer, err := resourcetoken.NewSigner(bytes.Repeat([]byte{0x55}, 32))
	if err != nil {
		t.Fatalf("NewSigner: %v", err)
	}
	idem := newFakeBatchIdempotencyStore()
	h, err := NewClientBFFHandler(ClientBFFDeps{
		CursorCodec:      codec,
		TicketSigner:     signer,
		SyncBackend:      backend,
		DeviceStore:      &defaultClientDeviceStore{devices: make(map[int64]map[string]DeviceRegistration)},
		IdempotencyStore: idem,
	})
	if err != nil {
		t.Fatalf("NewClientBFFHandler: %v", err)
	}

	r := gin.New()
	rg := r.Group("/api/client/v1")
	rg.Use(func(c *gin.Context) {
		ctx := principal.WithContext(c.Request.Context(), principal.Principal{
			TenantID:         1,
			MailboxID:        501,
			AccountProfileID: 123,
			SubType:          principal.SubTypeMailbox,
			AuthType:         principal.AuthTypeOAuth,
			Scopes:           scopes,
		})
		c.Request = c.Request.WithContext(ctx)
		c.Next()
	})
	h.RegisterRoutes(rg)
	return r, wsStore
}

func TestClientBFFM0B3NotesConflictKeepBothIdempotentAndServerWins(t *testing.T) {
	r, wsStore := newM0B3TestRouter(t, []string{"notes:write", "notes:delete"})

	// Verify i18n lookup works for both zh-CN and en.
	if got := notesConflictCopySuffix("en"); !strings.Contains(strings.ToLower(got), "conflict") {
		t.Fatalf("en conflict suffix = %q", got)
	}
	if got := notesConflictCopySuffix("zh-CN"); !strings.Contains(got, "冲突副本") {
		t.Fatalf("zh-CN conflict suffix = %q", got)
	}

	payload := map[string]any{
		"operations": []map[string]any{
			{
				"op_id":            "o7",
				"collection":       "notes",
				"action":           "update",
				"resource_id":      "note:88",
				"expected_version": 12,
				"on_conflict":      "keep_both",
				"payload": map[string]any{
					"title":      "Weekly Plan",
					"content_md": "offline client draft",
				},
			},
		},
	}
	rawBody, _ := json.Marshal(payload)

	// Retry 3 times: 1st with key-1, 2nd replay with key-1, 3rd retry with brand new key-2!
	keys := []string{"idem-note-1", "idem-note-1", "idem-note-2"}
	var firstCopyID string
	for idx, key := range keys {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/client/v1/sync/batch", bytes.NewReader(rawBody))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(HeaderIdempotencyKey, key)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("attempt %d: status = %d body = %s", idx+1, rec.Code, rec.Body.String())
		}
		if idx == 1 && rec.Header().Get(HeaderIdempotencyReplayed) != "true" {
			t.Fatalf("attempt 2: expected X-Idempotency-Replayed=true, got %q", rec.Header().Get(HeaderIdempotencyReplayed))
		}
		var resp SyncBatchResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if len(resp.Results) != 1 || resp.Results[0].Status != "conflict" {
			t.Fatalf("attempt %d: unexpected result %+v", idx+1, resp.Results)
		}
		res0 := resp.Results[0]
		if res0.Server == nil || res0.Server.ID != "note:88" || res0.Server.Version != 13 || res0.Server.UpdatedByMailboxID != 45 {
			t.Fatalf("attempt %d: unexpected server snapshot %+v", idx+1, res0.Server)
		}
		if res0.ConflictCopy == nil || res0.ConflictCopy.ID == "" || res0.ConflictCopy.Version != 1 {
			t.Fatalf("attempt %d: expected conflict_copy, got %+v", idx+1, res0.ConflictCopy)
		}
		if firstCopyID == "" {
			firstCopyID = res0.ConflictCopy.ID
		} else if res0.ConflictCopy.ID != firstCopyID {
			t.Fatalf("attempt %d: conflict copy ID drifted: got %q want %q", idx+1, res0.ConflictCopy.ID, firstCopyID)
		}
	}
	if wsStore.noteCopies != 1 {
		t.Fatalf("expected exactly 1 conflict copy after 3 retries, got %d", wsStore.noteCopies)
	}

	// Verify on_conflict="server_wins" returns server snapshot without creating a conflict copy.
	swBody, _ := json.Marshal(map[string]any{
		"operations": []map[string]any{{
			"op_id":            "o8",
			"collection":       "notes",
			"action":           "update",
			"resource_id":      "note:88",
			"expected_version": 12,
			"on_conflict":      "server_wins",
			"payload":          map[string]any{"content_md": "discard me"},
		}},
	})
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/client/v1/sync/batch", bytes.NewReader(swBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(HeaderIdempotencyKey, "idem-note-sw")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("server_wins status = %d body = %s", rec.Code, rec.Body.String())
	}
	var swResp SyncBatchResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &swResp)
	if swResp.Results[0].Status != "conflict" || swResp.Results[0].ConflictCopy != nil || swResp.Results[0].Server == nil {
		t.Fatalf("server_wins unexpected result: %+v", swResp.Results[0])
	}
	if wsStore.noteCopies != 1 {
		t.Fatalf("server_wins must not create a conflict copy, got %d", wsStore.noteCopies)
	}
}

func TestClientBFFM0B3CalendarM5ConfirmationPassthrough(t *testing.T) {
	r, wsStore := newM0B3TestRouter(t, []string{"calendar:write", "calendar:delete"})

	body, _ := json.Marshal(map[string]any{
		"operations": []map[string]any{
			{
				"op_id":       "o9",
				"collection":  "calendar",
				"action":      "update",
				"resource_id": "event:77",
				"payload":     map[string]any{"summary": "Rescheduled"},
			},
			{
				"op_id":       "o10",
				"collection":  "calendar",
				"action":      "delete",
				"resource_id": "event:78",
			},
			{
				"op_id":       "o11",
				"collection":  "calendar",
				"action":      "update",
				"resource_id": "event:79",
				"payload":     map[string]any{"summary": "Local Personal"},
			},
			{
				"op_id":      "o12",
				"collection": "calendar",
				"action":     "create",
				"payload": map[string]any{
					"summary":   "External Invite",
					"attendees": []string{"bob@example.com"},
				},
			},
		},
	})
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/client/v1/sync/batch", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(HeaderIdempotencyKey, "idem-cal-m5")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", rec.Code, rec.Body.String())
	}
	// Batch must NEVER mint or return X-Urmail-Sync-Confirm header.
	if rec.Header().Get("X-Urmail-Sync-Confirm") != "" {
		t.Fatalf("batch must never emit X-Urmail-Sync-Confirm")
	}

	var resp SyncBatchResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if resp.Applied != 1 {
		t.Fatalf("expected 1 applied (local event:79), got %d", resp.Applied)
	}

	// o9: event:77 with 5 attendees -> confirmation_required, NOT mutated.
	r0 := resp.Results[0]
	if r0.Status != "confirmation_required" || r0.Code != "SYNC_CONFIRM_REQUIRED" || r0.Confirm == nil {
		t.Fatalf("o9 expected confirmation_required, got %+v", r0)
	}
	if r0.Confirm.PreviewEndpoint != "/api/v1/mailbox/calendars/events/77/sync-preview" || r0.Confirm.TotalRecipients != 5 {
		t.Fatalf("o9 unexpected confirm hint: %+v", r0.Confirm)
	}
	if wsStore.events[77].mutated {
		t.Fatalf("event:77 must NOT be mutated without online sync-preview confirmation")
	}

	// o10: event:78 on writable external DAV source -> confirmation_required, NOT mutated.
	r1 := resp.Results[1]
	if r1.Status != "confirmation_required" || r1.Code != "SYNC_CONFIRM_REQUIRED" || r1.Confirm == nil {
		t.Fatalf("o10 expected confirmation_required, got %+v", r1)
	}
	if wsStore.events[78].mutated {
		t.Fatalf("event:78 must NOT be mutated in batch")
	}

	// o11: local personal event:79 (0 attendees, local cal) -> applied!
	if resp.Results[2].Status != "applied" || !wsStore.events[79].mutated {
		t.Fatalf("o11 expected applied, got %+v", resp.Results[2])
	}

	// o12: create with attendees -> confirmation_required with create preview endpoint.
	r3 := resp.Results[3]
	if r3.Status != "confirmation_required" || r3.Confirm == nil || r3.Confirm.PreviewEndpoint != "/api/v1/mailbox/calendars/events/sync-preview" || r3.Confirm.TotalRecipients != 1 {
		t.Fatalf("o12 unexpected result: %+v", r3)
	}
}

func TestClientBFFM0B3PurgeRejectedAndDeleteScopeEnforced(t *testing.T) {
	// Token has tasks:write and workspace:write, but NOT notes:delete.
	r, _ := newM0B3TestRouter(t, []string{"tasks:write", "workspace:write"})

	// 1. Purge action MUST be rejected at batch validation time with 400.
	purgeBody, _ := json.Marshal(map[string]any{
		"operations": []map[string]any{{
			"op_id":       "p1",
			"collection":  "calendar",
			"action":      "purge",
			"resource_id": "event:79",
		}},
	})
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/client/v1/sync/batch", bytes.NewReader(purgeBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(HeaderIdempotencyKey, "idem-purge")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "PURGE_NOT_ALLOWED_IN_BATCH") {
		t.Fatalf("expected 400 PURGE_NOT_ALLOWED_IN_BATCH, got %d %s", rec.Code, rec.Body.String())
	}

	// 2. Mixed batch: notes delete (missing notes:delete scope -> forbidden) + task update (tasks:write -> applied) + notification mark_read (workspace:write -> applied).
	mixedBody, _ := json.Marshal(map[string]any{
		"operations": []map[string]any{
			{
				"op_id":       "s1",
				"collection":  "notes",
				"action":      "delete",
				"resource_id": "note:88",
			},
			{
				"op_id":            "s2",
				"collection":       "tasks",
				"action":           "update",
				"resource_id":      "task:10",
				"expected_version": 2,
				"payload":          map[string]any{"status": "done"},
			},
			{
				"op_id":       "s3",
				"collection":  "notifications",
				"action":      "mark_read",
				"resource_id": "notification:5",
			},
		},
	})
	req2 := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/client/v1/sync/batch", bytes.NewReader(mixedBody))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set(HeaderIdempotencyKey, "idem-scopes")
	rec2 := httptest.NewRecorder()
	r.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", rec2.Code, rec2.Body.String())
	}
	var resp SyncBatchResponse
	_ = json.Unmarshal(rec2.Body.Bytes(), &resp)
	if resp.Applied != 2 || len(resp.Results) != 3 {
		t.Fatalf("expected 2 applied of 3, got %+v", resp)
	}
	if resp.Results[0].Status != "forbidden" || resp.Results[0].Code != "INSUFFICIENT_SCOPE" {
		t.Fatalf("s1 expected forbidden INSUFFICIENT_SCOPE, got %+v", resp.Results[0])
	}
	if resp.Results[1].Status != "applied" || resp.Results[1].Version != 3 {
		t.Fatalf("s2 expected applied v3, got %+v", resp.Results[1])
	}
	if resp.Results[2].Status != "applied" {
		t.Fatalf("s3 expected applied, got %+v", resp.Results[2])
	}
}
