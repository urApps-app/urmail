package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/secrets"
)

func testDraftSecrets(t *testing.T) SecretsBox {
	t.Helper()
	box, err := secrets.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	return box
}

func (f *draftJournalIMAP) ListFolders(ctx context.Context) ([]mailbox.Folder, error) {
	if f.folders != nil {
		return f.fakeIMAPClient.ListFolders(ctx)
	}
	return []mailbox.Folder{{Name: "Drafts"}}, nil
}

type draftJournalIMAP struct {
	*fakeIMAPClient
	mu        sync.Mutex
	raw       map[uint32][]byte
	next      uint32
	appends   int
	loseReply bool
}

func (*draftJournalIMAP) EnsureDraftsFolder(context.Context) (string, error) { return "Drafts", nil }
func (*draftJournalIMAP) Close() error                                       { return nil }
func (*draftJournalIMAP) GetThreadMembers(context.Context, string, uint32, mailbox.ThreadMembersOpts) (mailbox.ThreadMembersResult, error) {
	return mailbox.ThreadMembersResult{}, nil
}

type draftJournalDialer struct{ client mailbox.Client }

func (d draftJournalDialer) Dial(context.Context, string, string) (mailbox.Client, error) {
	return d.client, nil
}

func (f *draftJournalIMAP) AppendPreparedDraft(_ context.Context, folder string, raw []byte) (mailbox.DraftSaveResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.next++
	f.appends++
	f.raw[f.next] = append([]byte(nil), raw...)
	if f.loseReply {
		return mailbox.DraftSaveResult{}, mailbox.ErrDraftUncertain
	}
	return mailbox.DraftSaveResult{Folder: folder, NameEnc: mailbox.EncodeFolderName(folder), UID: f.next, UIDValidity: 9}, nil
}
func (f *draftJournalIMAP) FindDraftCopy(_ context.Context, folder, id, digest string) (mailbox.DraftSaveResult, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for uid, raw := range f.raw {
		sum := sha256.Sum256(raw)
		if strings.Contains(string(raw), "Message-ID: "+id) && hex.EncodeToString(sum[:]) == digest {
			return mailbox.DraftSaveResult{Folder: folder, NameEnc: mailbox.EncodeFolderName(folder), UID: uid, UIDValidity: 9}, true, nil
		}
	}
	return mailbox.DraftSaveResult{}, false, nil
}
func (f *draftJournalIMAP) GetRawMessage(_ context.Context, _ string, uid uint32) ([]byte, uint32, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.raw[uid] == nil {
		return nil, 0, mailbox.ErrMessageNotFound
	}
	return f.raw[uid], 9, nil
}
func (f *draftJournalIMAP) DeleteMessages(_ context.Context, _ string, uids []uint32, _ bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, uid := range uids {
		delete(f.raw, uid)
	}
	return nil
}

func TestDraftSaveJournalReplayReconcileAndConflictPG(t *testing.T) {
	fixture := newNativeAIHTTPFixture(t)
	imap := &draftJournalIMAP{fakeIMAPClient: &fakeIMAPClient{}, raw: map[uint32][]byte{}, next: 100}
	vault := mailbox.NewMemoryVault()
	vault.Put( //nolint:staticcheck // test adapter: Put is the interface under test
		"token", "password")
	h := &MailboxNativeHandler{Enabled: true, Secrets: testDraftSecrets(t), Pool: fixture.pool, Auth: fakeMailboxAuth{}, Sessions: &fakeMailboxSessions{}, Vault: vault, Dialer: &fakeDialer{wantAddress: fixture.principal.Address, client: imap}}
	var version string
	request := func(key string, body string, status int) mailbox.DraftSaveResult {
		t.Helper()
		router := gin.New()
		router.Use(func(c *gin.Context) {
			c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: fixture.principal.TenantID, MailboxID: fixture.principal.MailboxID, Address: fixture.principal.Address})
			c.Set(middleware.ContextMailboxTokenHash, "token")
		})
		router.PUT("/drafts", h.SaveDraft)
		req := httptest.NewRequestWithContext(t.Context(), "PUT", "/drafts", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
		req.Header.Set(draftVersionHeader, version)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s: %d %s", key, w.Code, w.Body.String())
		}
		if status == 200 && version == "" {
			version = w.Header().Get(draftVersionHeader)
			if version == "" {
				t.Fatal("missing draft version")
			}
		}
		var result mailbox.DraftSaveResult
		_ = json.Unmarshal(w.Body.Bytes(), &result)
		return result
	}
	original := request("draft-first-revision-0001", `{"text":"first"}`, 200)
	repeated := request("draft-first-revision-0001", `{"text":"first"}`, 200)
	if original.UID != repeated.UID || imap.appends != 1 {
		t.Fatal("lost HTTP response repeated APPEND")
	}
	request("draft-first-revision-0001", `{"text":"changed"}`, 409)
	replacement := `{"uid":101,"uid_validity":9,"text":"second"}`
	first := version
	version = ""
	request("draft-no-version-0001", replacement, 409)
	version, _ = h.Secrets.EncryptString(draftVersionValue(mailbox.Session{TenantID: fixture.principal.TenantID, MailboxID: fixture.principal.MailboxID}, "INBOX", 101, 9))
	request("draft-wrong-folder-0001", replacement, 409)
	version, _ = h.Secrets.EncryptString(draftVersionValue(mailbox.Session{TenantID: fixture.principal.TenantID, MailboxID: fixture.principal.MailboxID + 1}, "Drafts", 101, 9))
	request("draft-wrong-account-0001", replacement, 409)
	version = first
	imap.folders = []mailbox.Folder{{Name: "New", Flags: []string{`\Drafts`}}, {Name: "Drafts"}}
	request("draft-role-change-0001", replacement, 409)
	imap.folders = nil
	if imap.appends != 1 || imap.raw[101] == nil {
		t.Fatal("invalid versions mutated IMAP")
	}
	imap.loseReply = true
	request("draft-second-revision-0002", replacement, 409)
	imap.loseReply = false
	recovered := request("draft-second-revision-0002", replacement, 200)
	if recovered.UID != 102 || imap.appends != 2 || imap.raw[101] != nil {
		t.Fatal("unknown APPEND was not reconciled before cleanup")
	}
	// Even a stale copy left behind by unsuccessful IMAP cleanup is superseded.
	imap.raw[101] = []byte("old copy")
	request("draft-stale-client-0003", `{"uid":101,"uid_validity":9,"text":"stale"}`, 409)
	if imap.appends != 2 {
		t.Fatal("stale tab overwrote replaced draft")
	}
	// Explicitly loading a successor is the only read that may advance the
	// requested UID. An ordinary draft read cannot silently switch versions.
	imap.message = &mailbox.Message{MessageSummary: mailbox.MessageSummary{UID: 102, Subject: "second"}, UIDValidity: 9}
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: fixture.principal.TenantID, MailboxID: fixture.principal.MailboxID, Address: fixture.principal.Address})
		c.Set(middleware.ContextMailboxTokenHash, "token")
	})
	router.GET("/:name/:uid", h.GetMessage)
	for _, tt := range []struct {
		path string
		want int
	}{
		{"/Drafts/101?uid_validity=9&verify=draft", 409},
		{"/Drafts/101?uid_validity=9&verify=presence", 409},
		{"/INBOX/102?uid_validity=9&verify=draft", 409},
		{"/Drafts/102?verify=draft", 400},
		{"/Drafts/101?uid_validity=9&verify=draft&latest=1", 200},
	} {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), "GET", tt.path, nil))
		if w.Code != tt.want {
			t.Fatalf("%s: %d %s", tt.path, w.Code, w.Body)
		}
		if tt.want == 200 && (w.Header().Get(draftVersionHeader) == "" || !strings.Contains(w.Body.String(), `"uid":102`)) {
			t.Fatalf("missing verified successor: %s", w.Body)
		}
		if tt.want != 200 && w.Header().Get(draftVersionHeader) != "" {
			t.Fatal("issued draft proof for invalid source")
		}
	}
	// A missing or mismatched stored candidate must retain uncertainty, never append again.
	imap.loseReply = true
	request("draft-third-revision-0004", `{"text":"third"}`, 409)
	imap.loseReply = false
	imap.raw[103] = []byte("different bytes")
	request("draft-third-revision-0004", `{"text":"third"}`, 409)
	if imap.appends != 3 {
		t.Fatal(errors.New("unconfirmed save blindly repeated APPEND"))
	}
}

func TestDraftSaveJournalSingleConnectionConcurrentPG(t *testing.T) {
	fixture := newNativeAIHTTPFixture(t)
	config := fixture.pool.Config()
	config.MaxConns = 1
	config.MinConns = 0
	rawPool, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatal(err)
	}
	pool := &db.Pool{Pool: rawPool}
	defer pool.Close()
	imap := &draftJournalIMAP{fakeIMAPClient: &fakeIMAPClient{}, raw: map[uint32][]byte{}, next: 100}
	for uid := uint32(1); uid <= 8; uid++ {
		imap.raw[uid] = []byte("Original persisted draft")
	}
	vault := mailbox.NewMemoryVault()
	vault.Put( //nolint:staticcheck // test adapter: Put is the interface under test
		"token", "password")
	h := &MailboxNativeHandler{Enabled: true, Secrets: testDraftSecrets(t), Pool: pool, Auth: fakeMailboxAuth{}, Sessions: &fakeMailboxSessions{}, Vault: vault, Dialer: draftJournalDialer{client: imap}}
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: fixture.principal.TenantID, MailboxID: fixture.principal.MailboxID, Address: fixture.principal.Address})
		c.Set(middleware.ContextMailboxTokenHash, "token")
	})
	router.PUT("/drafts", h.SaveDraft)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	finished := make(chan error, 8)
	for uid := 1; uid <= 8; uid++ {
		go func() {
			body := fmt.Sprintf(`{"uid":%d,"uid_validity":9,"text":"Concurrent revision"}`, uid)
			req := httptest.NewRequestWithContext(ctx, "PUT", "/drafts", strings.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			proof, _ := h.Secrets.EncryptString(draftVersionValue(mailbox.Session{TenantID: fixture.principal.TenantID, MailboxID: fixture.principal.MailboxID}, "Drafts", uint32(uid), 9))
			req.Header.Set(draftVersionHeader, proof)
			req.Header.Set("Idempotency-Key", fmt.Sprintf("single-connection-draft-%04d", uid))
			response := httptest.NewRecorder()
			router.ServeHTTP(response, req)
			if response.Code != 200 {
				finished <- fmt.Errorf("request %d status %d: %s", uid, response.Code, response.Body.String())
				return
			}
			finished <- nil
		}()
	}
	for range 8 {
		if err := <-finished; err != nil {
			t.Fatal(err)
		}
	}
	if imap.appends != 8 {
		t.Fatal("concurrent append count", imap.appends)
	}
	var setting string
	var locks int
	if err = pool.QueryRow(t.Context(), "SELECT coalesce(current_setting('urmail.tenant_id',true),''), (SELECT count(*) FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory')").Scan(&setting, &locks); err != nil {
		t.Fatal(err)
	}
	if setting != "" || locks != 0 {
		t.Fatalf("pooled connection retained tenant or advisory scope: setting=%q locks=%d", setting, locks)
	}
}
