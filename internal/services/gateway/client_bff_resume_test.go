package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	mailsync "github.com/bushixiucai/urmail/internal/services/mailbox/sync"
)

func resumeTestRouter(t *testing.T, backend ClientSyncBackend) *gin.Engine {
	t.Helper()
	h, err := newTestStubClientBFFHandler("resume-test")
	if err != nil {
		t.Fatal(err)
	}
	h.syncBackend = backend
	h.idempotency = newFakeBatchIdempotencyStore()
	r := gin.New()
	group := r.Group("/api/client/v1", func(c *gin.Context) {
		p := principal.Principal{
			TenantID:         1,
			MailboxID:        501,
			AccountProfileID: 123,
			SubType:          principal.SubTypeMailbox,
			AuthType:         principal.AuthTypeOAuth,
			Scopes:           []string{"mail:read", "mail:write", "notes:write"},
		}
		c.Request = c.Request.WithContext(principal.WithContext(c.Request.Context(), p))
		c.Next()
	})
	h.RegisterRoutes(group)
	return r
}

type resumeDelta struct {
	stubV11DeltaBackend
	size int
}

func (b *resumeDelta) Delta(_ context.Context, q DeltaQuery) (DeltaResult, error) {
	next := mailsync.NewCompositeCursorV2(q.ProfileID, 1, time.Now())
	if q.Cursor != nil {
		next = q.Cursor.Clone()
	}
	var page []SyncChangeItem
	for i := 1; i <= 6; i++ {
		id := int64(1 + (i-1)%2)
		pos := uint64((i + 1) / 2)
		if next.Mail[id].Folders["SU5CT1g"].MS >= pos {
			continue
		}
		if len(page) >= q.Limit {
			return DeltaResult{NextCursor: next, Changes: page, HasMore: true}, nil
		}
		next.Mail[id] = mailsync.MailAccountCursor{Provider: mailsync.ProviderLocalDovecot, Folders: map[string]mailsync.FolderCheckpoint{"SU5CT1g": {UV: 7, MS: pos}}}
		page = append(page, SyncChangeItem{Collection: "mail", ID: fmt.Sprint(i), Op: "upsert", LinkedAccountID: id, Subject: strings.Repeat("a", b.size)})
	}
	return DeltaResult{NextCursor: next, Changes: page}, nil
}
func TestClientBFFBoundedDeltaRetainsEveryAccountPosition(t *testing.T) {
	b := &resumeDelta{size: 1 << 20}
	r := resumeTestRouter(t, b)
	get := func(cursor string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/client/v1/sync/delta?collections=mail&limit=6&cursor="+url.QueryEscape(cursor), nil)
		req.Header.Set(HeaderClientProtocol, ClientProtocolVersion)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	cursor := ""
	for i := 1; i <= 6; i++ {
		w := get(cursor)
		if w.Code != 200 || w.Body.Len() > 2<<20 {
			t.Fatalf("status=%d bytes=%d", w.Code, w.Body.Len())
		}
		var page SyncDeltaResponse
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
			t.Fatal(err)
		}
		if len(page.Changes) != 1 || page.Changes[0].ID != fmt.Sprint(i) || page.HasMore != (i < 6) || cursor == page.NextCursor {
			t.Fatalf("invalid page %d, count=%d more=%v", i, len(page.Changes), page.HasMore)
		}
		cursor = page.NextCursor
	}
	b.size = 2 << 20
	if w := get(""); w.Code != 413 || !strings.Contains(w.Body.String(), "SYNC_DELTA_TOO_LARGE") || strings.Contains(w.Body.String(), "next_cursor") {
		t.Fatalf("oversized status=%d", w.Code)
	}
}

type resumeMailExecutor struct{ calls int }

func (e *resumeMailExecutor) ExecuteMailBatchOp(_ context.Context, _, _ int64, op SyncBatchOperation) SyncBatchOperationResult {
	if op.LinkedAccountID != 1001 || op.MessageID != "m:1001:SU5CT1g:7:42" || op.ExpectedModSeq != 45 {
		return SyncBatchOperationResult{Status: "rejected"}
	}
	e.calls++
	return SyncBatchOperationResult{Status: "applied", Collection: "mail", OpID: op.OpID}
}
func TestClientBFFRustWireBatchReplayAndConflict(t *testing.T) {
	payload, err := os.ReadFile("testdata/sync-v11-batch.json")
	if err != nil {
		t.Fatal(err)
	}
	ws := newFakeBatchWorkspaceStore()
	mail := &resumeMailExecutor{}
	r := resumeTestRouter(t, &PGClientSyncBackend{batchStore: ws, mailBatch: mail})
	for _, key := range []string{"wire-1", "wire-1", "wire-2"} {
		req := httptest.NewRequestWithContext(t.Context(), "POST", "/api/client/v1/sync/batch", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(HeaderClientProtocol, ClientProtocolVersion)
		req.Header.Set(HeaderIdempotencyKey, key)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var res SyncBatchResponse
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &res) != nil || len(res.Results) != 2 || res.Results[0].Status != "conflict" || res.Results[0].ConflictCopy == nil || res.Results[1].Status != "applied" || mail.calls != 1 || ws.noteCopies != 1 {
			t.Fatalf("status %d: %s", w.Code, w.Body.String())
		}
	}
}
