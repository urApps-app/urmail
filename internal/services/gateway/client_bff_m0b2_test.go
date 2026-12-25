package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/resourcetoken"
	mailsync "github.com/bushixiucai/urmail/internal/services/mailbox/sync"
)

type stubV11DeltaBackend struct {
	lastQuery DeltaQuery
	res       DeltaResult
}

func (s *stubV11DeltaBackend) Delta(_ context.Context, q DeltaQuery) (DeltaResult, error) {
	s.lastQuery = q
	return s.res, nil
}

func (s *stubV11DeltaBackend) ApplyBatch(_ context.Context, profileID int64, _ []SyncBatchOperation) (BatchResult, error) {
	return BatchResult{NextCursor: mailsync.NewCompositeCursorV2(profileID, 1, time.Now().UTC())}, nil
}

func TestCompositeCursorV2RoundTripAnd8KiBLimit(t *testing.T) {
	codec, err := mailsync.NewCodec([]byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatalf("NewCodec: %v", err)
	}
	now := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	cur := mailsync.NewCompositeCursorV2(123, 7, now)
	cur.Collab = 556677
	cur.WS = 8899
	cur.Dir = 42
	cur.Mail[1001] = mailsync.MailAccountCursor{
		Provider:  mailsync.ProviderLocalDovecot,
		FolderSet: "abcdef0123456789",
		Folders: map[string]mailsync.FolderCheckpoint{
			"SU5CT1g": {UV: 1700000000, MS: 98123},
		},
	}

	tok, err := codec.Encode(cur)
	if err != nil {
		t.Fatalf("Encode v2: %v", err)
	}
	got, err := codec.DecodeForProfile(tok, 123)
	if err != nil {
		t.Fatalf("DecodeForProfile v2: %v", err)
	}
	if got.Version != mailsync.CursorVersionV2 || got.Epoch != 7 || got.Collab != 556677 || got.WS != 8899 || got.Dir != 42 {
		t.Fatalf("unexpected decoded v2 cursor: %+v", got)
	}
	if got.Mail[1001].Folders["SU5CT1g"].MS != 98123 {
		t.Fatalf("missing folder checkpoint: %+v", got.Mail)
	}
	if id := mailsync.EncodeMailItemID(1001, "INBOX", 1700000000, 4711); id != "m:1001:SU5CT1g:1700000000:4711" {
		t.Fatalf("EncodeMailItemID = %q", id)
	}

	// Oversized cursor (> 8 KiB) must be rejected.
	huge := mailsync.NewCompositeCursorV2(123, 1, now)
	folders := make(map[string]mailsync.FolderCheckpoint, 300)
	for i := 0; i < 300; i++ {
		folders[strings.Repeat("a", 24)+string(rune('0'+(i%10)))+string(rune('A'+(i/10%26)))+string(rune('a'+(i/260)))] = mailsync.FolderCheckpoint{UV: 1, MS: uint64(i)}
	}
	huge.Mail[1] = mailsync.MailAccountCursor{Provider: mailsync.ProviderLocalDovecot, Folders: folders}
	if _, err := codec.Encode(huge); err == nil {
		t.Fatal("expected oversized (>8 KiB) v2 cursor to be rejected")
	}
}

func TestClientBFFDeltaV11MultiCollectionAndV10Compatibility(t *testing.T) {
	gin.SetMode(gin.TestMode)

	codec, _ := mailsync.NewCodec([]byte("0123456789abcdef0123456789abcdef"))
	signer, _ := resourcetoken.NewSigner([]byte("fedcba9876543210fedcba9876543210"))
	backend := &stubV11DeltaBackend{}

	h, err := NewClientBFFHandler(ClientBFFDeps{
		CursorCodec:  codec,
		TicketSigner: signer,
		SyncBackend:  backend,
		DeviceStore:  newStubFullDeviceStore(),
	})
	if err != nil {
		t.Fatalf("NewClientBFFHandler: %v", err)
	}

	r := gin.New()
	rg := r.Group("/api/client/v1", func(c *gin.Context) {
		p := principal.Principal{
			TenantID:         1,
			MailboxID:        42,
			AccountProfileID: 123,
			SubType:          principal.SubTypeMailbox,
			AuthType:         principal.AuthTypeOAuth,
			Scopes: []string{
				"mail:read", "calendar:read", "contacts:read",
				"tasks:read", "notes:read", "workspace:read", "directory:read",
			},
		}
		c.Request = c.Request.WithContext(principal.WithContext(c.Request.Context(), p))
		c.Next()
	})
	h.RegisterRoutes(rg)

	// 1. v1.0 client (no X-Client-Protocol header) defaults to mail-only and emits v1 cursor.
	backend.res = DeltaResult{
		NextCursor: mailsync.NewCompositeCursor(123, time.Now().UTC()),
		Changes:    []SyncChangeItem{},
	}
	req10 := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/client/v1/sync/delta?collections=mail,notes,tasks", nil)
	rec10 := httptest.NewRecorder()
	r.ServeHTTP(rec10, req10)
	if rec10.Code != http.StatusOK {
		t.Fatalf("v1.0 delta = %d (%s), want 200", rec10.Code, rec10.Body.String())
	}
	if backend.lastQuery.ProtocolVersion != "1.0" || len(backend.lastQuery.Collections) != 1 || backend.lastQuery.Collections[0] != "mail" {
		t.Fatalf("v1.0 compatibility broken: query=%+v", backend.lastQuery)
	}

	// 2. v1.1 client requests multiple collections and receives v2 cursor + resets[] + typed changes[].
	nextV2 := mailsync.NewCompositeCursorV2(123, 7, time.Now().UTC())
	nextV2.Collab = 12
	nextV2.WS = 34
	nextV2.Dir = 5
	backend.res = DeltaResult{
		ResetRequired: true,
		Resets:        []SyncResetItem{{Collection: "mail", LinkedAccountID: 1001, Folder: "SU5CT1g", Reason: "UIDVALIDITY_CHANGED"}},
		NextCursor:    nextV2,
		Changes: []SyncChangeItem{
			{Collection: "mail", Op: "upsert", ID: mailsync.EncodeMailItemID(1001, "INBOX", 10, 42), LinkedAccountID: 1001, Folder: "INBOX", UID: 42, ModSeq: 99},
			{Collection: "notes", Op: "upsert", ID: "note:88", Version: 12},
			{Collection: "tasks", Op: "resync", ID: "task:7", Reason: "VISIBILITY_CHANGED"},
			{Collection: "directory", Op: "invalidate", ID: "directory:tree", Version: 5},
		},
	}
	req11 := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/client/v1/sync/delta?collections=mail,calendar,contacts,tasks,notes,notifications,directory,trash", nil)
	req11.Header.Set(HeaderClientProtocol, "1.1")
	rec11 := httptest.NewRecorder()
	r.ServeHTTP(rec11, req11)
	if rec11.Code != http.StatusOK {
		t.Fatalf("v1.1 delta = %d (%s), want 200", rec11.Code, rec11.Body.String())
	}
	if len(backend.lastQuery.Collections) != 8 {
		t.Fatalf("expected 8 collections, got %v", backend.lastQuery.Collections)
	}
	var resp SyncDeltaResponse
	if err := json.Unmarshal(rec11.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode v1.1 delta: %v", err)
	}
	if len(resp.Resets) != 1 || resp.Resets[0].Reason != "UIDVALIDITY_CHANGED" || len(resp.Changes) != 4 {
		t.Fatalf("unexpected v1.1 delta response: %+v", resp)
	}
	decodedNext, err := codec.DecodeForProfile(resp.NextCursor, 123)
	if err != nil || decodedNext.Version != mailsync.CursorVersionV2 || decodedNext.Dir != 5 {
		t.Fatalf("expected v2 next_cursor with Dir=5, got %+v err=%v", decodedNext, err)
	}

	// 3. Unknown collection rejected with 400.
	reqBad := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/client/v1/sync/delta?collections=mail,bogus", nil)
	reqBad.Header.Set(HeaderClientProtocol, "1.1")
	recBad := httptest.NewRecorder()
	r.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("unknown collection = %d, want 400", recBad.Code)
	}
}
