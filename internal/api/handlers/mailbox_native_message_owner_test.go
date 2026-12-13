package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/domain/mail"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/rendercache"
)

// TestGetMessageRejectsAnotherMailboxUID proves a folder/UID is read only
// through the session mailbox's own IMAP store. Another mailbox's copy is
// not found and its subject is not returned.
func TestGetMessageRejectsAnotherMailboxUID(t *testing.T) {
	loginAttempts = newLoginLimiter()
	password := "correct-horse-battery"
	hash, err := mail.HashPassword(password)
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	const secret = "alice-only-secret"
	aliceIMAP := &fakeIMAPClient{message: &mailbox.Message{
		MessageSummary: mailbox.MessageSummary{UID: 7, Subject: secret},
		UIDValidity:    11,
		Text:           secret,
	}}
	bobIMAP := &fakeIMAPClient{}
	dialer := &ownerDialer{clients: map[string]mailbox.Client{
		"alice@example.test": aliceIMAP,
		"bob@example.test":   bobIMAP,
	}}
	sessions := &ownerSessions{ids: map[string]int64{
		"alice@example.test": 11,
		"bob@example.test":   22,
	}}
	h := &MailboxNativeHandler{
		Enabled: true,
		Auth: ownerAuth{users: map[string]ownerUser{
			"alice@example.test": {tenantID: 7, mailboxID: 11, hash: hash},
			"bob@example.test":   {tenantID: 7, mailboxID: 22, hash: hash},
		}},
		Sessions: sessions,
		Vault:    mailbox.NewMemoryVault(),
		Dialer:   dialer,
	}
	r := newNativeTestRouter(t, h, sessions)
	aliceToken := loginNative(t, r, "alice@example.test", password)
	bobToken := loginNative(t, r, "bob@example.test", password)
	folder := mailbox.EncodeFolderName("INBOX")
	path := "/api/v1/mailbox/folders/" + folder + "/messages/7"

	alice := ownerAuthGet(r, aliceToken, path)
	if alice.Code != http.StatusOK || !strings.Contains(alice.Body.String(), secret) {
		t.Fatalf("owner read = %d %s", alice.Code, alice.Body.String())
	}
	if sessions.byAddress["alice@example.test"].MailboxID != 11 {
		t.Fatal("alice session was not bound to her mailbox")
	}

	bob := ownerAuthGet(r, bobToken, path)
	if bob.Code != http.StatusNotFound {
		t.Fatalf("cross-mailbox read = %d %s", bob.Code, bob.Body.String())
	}
	var denied struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(bob.Body.Bytes(), &denied); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if denied.Error.Code != "MESSAGE_NOT_FOUND" {
		t.Fatalf("code = %s", denied.Error.Code)
	}
	if strings.Contains(bob.Body.String(), secret) {
		t.Fatalf("cross-mailbox response leaked content: %s", bob.Body.String())
	}
	if dialer.last != "bob@example.test" {
		t.Fatalf("bob request dialed %q", dialer.last)
	}
	if sessions.byAddress["bob@example.test"].MailboxID != 22 {
		t.Fatal("bob session was not bound to his mailbox")
	}
}

func ownerAuthGet(r *gin.Engine, token, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, path, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	r.ServeHTTP(w, req)
	return w
}

// TestGetMessageRenderCacheIsMailboxAndTenantScoped 覆盖 owner 校验的缓存路径：
// RenderCache 命中时必须继续只服务本邮箱的渲染结果，另一个邮箱（同租户或不同租户）
// 既不能命中别人的缓存，也不能拿到别人邮件的内容。
func TestGetMessageRenderCacheIsMailboxAndTenantScoped(t *testing.T) {
	loginAttempts = newLoginLimiter()
	password := "correct-horse-battery"
	hash, err := mail.HashPassword(password)
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	const secret = "alice-cached-secret"
	aliceIMAP := &fakeIMAPClient{message: &mailbox.Message{
		MessageSummary: mailbox.MessageSummary{UID: 7, Subject: secret},
		UIDValidity:    11,
		HTML:           "<p>cached body</p>",
	}}
	dialer := &ownerDialer{clients: map[string]mailbox.Client{
		"alice@example.test": aliceIMAP,
		"bob@example.test":   &fakeIMAPClient{},
		"carol@other.test":   &fakeIMAPClient{},
	}}
	sessions := &ownerSessions{
		ids: map[string]int64{"alice@example.test": 11, "bob@example.test": 22, "carol@other.test": 33},
		tenantByAddress: map[string]int64{
			"alice@example.test": 7,
			"bob@example.test":   7,
			"carol@other.test":   8,
		},
	}
	h := &MailboxNativeHandler{
		Enabled: true,
		Auth: ownerAuth{users: map[string]ownerUser{
			"alice@example.test": {tenantID: 7, mailboxID: 11, hash: hash},
			"bob@example.test":   {tenantID: 7, mailboxID: 22, hash: hash},
			"carol@other.test":   {tenantID: 8, mailboxID: 33, hash: hash},
		}},
		Sessions:    sessions,
		Vault:       mailbox.NewMemoryVault(),
		Dialer:      dialer,
		RenderCache: rendercache.New(),
	}
	r := newNativeTestRouter(t, h, sessions)
	aliceToken := loginNative(t, r, "alice@example.test", password)
	bobToken := loginNative(t, r, "bob@example.test", password)
	carolToken := loginNative(t, r, "carol@other.test", password)
	if got := sessions.byAddress["carol@other.test"].TenantID; got != 8 {
		t.Fatalf("carol session tenant = %d", got)
	}
	path := "/api/v1/mailbox/folders/" + mailbox.EncodeFolderName("INBOX") + "/messages/7"

	// 第一次是渲染并写缓存。
	first := ownerAuthGet(r, aliceToken, path)
	if first.Code != http.StatusOK || !strings.Contains(first.Body.String(), secret) {
		t.Fatalf("first read = %d %s", first.Code, first.Body.String())
	}
	if got := first.Header().Get("X-Render-Cache"); got != "miss" {
		t.Fatalf("first read cache header = %q", got)
	}

	// IMAP 侧换成不同内容甚至消失：命中缓存必须仍然服务原来那一份，且不再回源。
	aliceIMAP.message = nil
	hit := ownerAuthGet(r, aliceToken, path)
	if hit.Code != http.StatusOK || !strings.Contains(hit.Body.String(), secret) {
		t.Fatalf("cache hit = %d %s", hit.Code, hit.Body.String())
	}
	if got := hit.Header().Get("X-Render-Cache"); got != "hit" {
		t.Fatalf("cache hit header = %q", got)
	}

	// 同租户的另一个邮箱：缓存键按 mailbox 区分，既不能命中也不能看到内容。
	bob := ownerAuthGet(r, bobToken, path)
	if bob.Code != http.StatusNotFound {
		t.Fatalf("cross-mailbox read = %d %s", bob.Code, bob.Body.String())
	}
	if strings.Contains(bob.Body.String(), secret) {
		t.Fatalf("cross-mailbox response leaked content: %s", bob.Body.String())
	}
	if got := bob.Header().Get("X-Render-Cache"); got == "hit" {
		t.Fatal("cross-mailbox read hit a foreign render cache entry")
	}

	// 不同租户的邮箱：同样 404，且没有命中 Alice 的渲染缓存。
	carol := ownerAuthGet(r, carolToken, path)
	if carol.Code != http.StatusNotFound {
		t.Fatalf("cross-tenant read = %d %s", carol.Code, carol.Body.String())
	}
	if strings.Contains(carol.Body.String(), secret) {
		t.Fatalf("cross-tenant response leaked content: %s", carol.Body.String())
	}
	if got := carol.Header().Get("X-Render-Cache"); got == "hit" {
		t.Fatal("cross-tenant read hit a foreign render cache entry")
	}

	// Alice 自己的会话仍然命中缓存（其他请求没有污染她的缓存条目）。
	again := ownerAuthGet(r, aliceToken, path)
	if again.Code != http.StatusOK || again.Header().Get("X-Render-Cache") != "hit" {
		t.Fatalf("owner cache after foreign reads = %d %q", again.Code, again.Header().Get("X-Render-Cache"))
	}
}

type ownerUser struct {
	tenantID, mailboxID int64
	hash                string
}

type ownerAuth struct {
	users map[string]ownerUser
}

func (a ownerAuth) Lookup(_ context.Context, address string) (int64, int64, string, string, error) {
	user, ok := a.users[address]
	if !ok {
		return 0, 0, "", "", pgx.ErrNoRows
	}
	return user.tenantID, user.mailboxID, address, user.hash, nil
}

type ownerSessions struct {
	byHash    map[string]mailbox.Session
	byAddress map[string]mailbox.Session
	ids       map[string]int64
	// tenantByAddress 让用例把会话绑定到不同租户；缺省 7。
	tenantByAddress map[string]int64
}

func (f *ownerSessions) Create(_ context.Context, tokenHash, address, _ string, _ bool) (mailbox.Session, error) {
	if f.byHash == nil {
		f.byHash = map[string]mailbox.Session{}
	}
	if f.byAddress == nil {
		f.byAddress = map[string]mailbox.Session{}
	}
	tenantID := int64(7)
	if tenant, ok := f.tenantByAddress[address]; ok {
		tenantID = tenant
	}
	session := mailbox.Session{
		TokenHash: tokenHash,
		TenantID:  tenantID,
		MailboxID: f.ids[address],
		Address:   address,
		ExpiresAt: time.Now().Add(time.Hour),
	}
	f.byHash[tokenHash] = session
	f.byAddress[address] = session
	return session, nil
}

func (f *ownerSessions) Get(_ context.Context, tokenHash string) (mailbox.Session, error) {
	session, ok := f.byHash[tokenHash]
	if !ok {
		return mailbox.Session{}, pgx.ErrNoRows
	}
	return session, nil
}

func (f *ownerSessions) GetMailboxSession(ctx context.Context, tokenHash string) (mailbox.Session, error) {
	return f.Get(ctx, tokenHash)
}

func (f *ownerSessions) Revoke(_ context.Context, tokenHash string) error {
	delete(f.byHash, tokenHash)
	return nil
}

type ownerDialer struct {
	clients map[string]mailbox.Client
	last    string
}

func (d *ownerDialer) Dial(_ context.Context, address, password string) (mailbox.Client, error) {
	d.last = address
	if password == "" {
		return nil, errOwnerDial
	}
	client, ok := d.clients[address]
	if !ok {
		return nil, errOwnerDial
	}
	return client, nil
}

var errOwnerDial = errString("bad credentials")

type errString string

func (e errString) Error() string { return string(e) }
