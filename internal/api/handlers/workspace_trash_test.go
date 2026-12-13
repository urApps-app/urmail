package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/services/workspace/trash"
	"github.com/bushixiucai/urmail/internal/testdb"
)

type trashHTTPEnv struct {
	t        *testing.T
	pool     *db.Pool
	router   *gin.Engine
	tenant   int64
	boxA     int64
	boxB     int64
	calA     int64
	calB     int64
	bookA    int64
	backfill *trash.Backfill
}

func newTrashHTTPEnv(t *testing.T) *trashHTTPEnv {
	t.Helper()
	platform, _ := testdb.OpenMigrated(t)
	ctx := t.Context()
	e := &trashHTTPEnv{t: t, pool: platform}
	var brand, domain int64
	scan := func(dest any, sql string, args ...any) {
		t.Helper()
		if err := platform.QueryRow(ctx, sql, args...).Scan(dest); err != nil {
			t.Fatalf("%.70s: %v", sql, err)
		}
	}
	scan(&brand, `INSERT INTO brands(slug,name) VALUES('th','TH') RETURNING id`)
	scan(&e.tenant, `INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,'TH','th','active') RETURNING id`, brand)
	scan(&domain, `INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES($1,'th.test','active','p',now()) RETURNING id`, e.tenant)
	scan(&e.boxA, `INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,status) VALUES($1,$2,'a','a@th.test','x','active') RETURNING id`, e.tenant, domain)
	scan(&e.boxB, `INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,status) VALUES($1,$2,'b','b@th.test','x','active') RETURNING id`, e.tenant, domain)
	scan(&e.calA, `INSERT INTO mailbox_calendars(tenant_id,mailbox_id,name) VALUES($1,$2,'Work') RETURNING id`, e.tenant, e.boxA)
	scan(&e.calB, `INSERT INTO mailbox_calendars(tenant_id,mailbox_id,name) VALUES($1,$2,'Work') RETURNING id`, e.tenant, e.boxB)
	scan(&e.bookA, `INSERT INTO mailbox_addressbooks(tenant_id,mailbox_id,name) VALUES($1,$2,'Friends') RETURNING id`, e.tenant, e.boxA)

	e.backfill = trash.NewBackfill(platform, 4000)
	member := &WorkspaceTrashHandler{PlatformPool: platform}
	admin := &TrashBackfillAdminHandler{
		PlatformPool: platform,
		Backfill:     e.backfill,
		StepUpVerifier: func(_ context.Context, _ *http.Request, tok string) (string, error) {
			if tok != "good" {
				return "", errors.New("bad token")
			}
			return "password", nil
		},
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		// 模拟 RequireMailboxAuth：X-Test-Mailbox 选择会话邮箱（缺省即未登录）；X-Test-Role 选择管理员类型。
		switch c.GetHeader("X-Test-Mailbox") {
		case "a":
			c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: e.tenant, MailboxID: e.boxA})
		case "b":
			c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: e.tenant, MailboxID: e.boxB})
		}
		switch c.GetHeader("X-Test-Role") {
		case "super":
			c.Set(middleware.ContextAdminAccess, &middleware.AdminAccess{UserID: 1, IsSuperAdmin: true, DomainScope: rbac.DomainScopeAll})
		case "plain":
			c.Set(middleware.ContextAdminAccess, &middleware.AdminAccess{UserID: 2, Permissions: []string{rbac.PermPluginsWrite}, DomainScope: rbac.DomainScopeAll})
		}
		c.Next()
	})
	RegisterTrashRoutes(r, member)
	admin.RegisterConsoleRoutes(r.Group("/console"))
	e.router = r
	return e
}

func (e *trashHTTPEnv) exec(sql string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(e.t.Context(), sql, args...); err != nil {
		e.t.Fatalf("%.70s: %v", sql, err)
	}
}

func (e *trashHTTPEnv) count(sql string, args ...any) int64 {
	e.t.Helper()
	var n int64
	if err := e.pool.QueryRow(e.t.Context(), sql, args...).Scan(&n); err != nil {
		e.t.Fatalf("%.70s: %v", sql, err)
	}
	return n
}

func (e *trashHTTPEnv) trashedEvent(box, cal int64, uid string) int64 {
	e.t.Helper()
	var id int64
	if err := e.pool.QueryRow(e.t.Context(), `INSERT INTO mailbox_events(tenant_id,mailbox_id,calendar_id,uid,summary,starts_at,ends_at,status)
		VALUES($1,$2,$3,$4,$5,now(),now()+interval '1 hour','tentative') RETURNING id`, e.tenant, box, cal, uid, "S "+uid).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	e.exec(`UPDATE mailbox_events SET deleted_at=now(), status='cancelled', version=version+1 WHERE id=$1`, id)
	return id
}

func (e *trashHTTPEnv) do(mailbox, method, path string, headers map[string]string) *httptest.ResponseRecorder {
	e.t.Helper()
	req := httptest.NewRequestWithContext(e.t.Context(), method, path, nil)
	if mailbox != "" {
		req.Header.Set("X-Test-Mailbox", mailbox)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	e.router.ServeHTTP(w, req)
	return w
}

func trashErrCode(w *httptest.ResponseRecorder) string {
	var body struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	return body.Error.Code
}

func TestWorkspaceTrashHTTPListRestorePurgeAndPermissions(t *testing.T) {
	e := newTrashHTTPEnv(t)
	mine := e.trashedEvent(e.boxA, e.calA, "mine")
	theirs := e.trashedEvent(e.boxB, e.calB, "theirs")

	// 没有邮箱会话：一律 401，不泄露任何内容。
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/workspace/trash?kind=event"},
		{http.MethodPost, "/workspace/trash/event/" + strconv.FormatInt(mine, 10) + "/restore"},
		{http.MethodDelete, "/workspace/trash/event/" + strconv.FormatInt(mine, 10)},
		{http.MethodDelete, "/workspace/trash?kind=event"},
	} {
		if w := e.do("", c.method, c.path, nil); w.Code != http.StatusUnauthorized || trashErrCode(w) != "MAILBOX_AUTHORIZATION_DENIED" {
			t.Fatalf("%s %s without a session = %d %s", c.method, c.path, w.Code, w.Body)
		}
	}

	w := e.do("a", http.MethodGet, "/workspace/trash?kind=event", nil)
	var page struct {
		Items []struct {
			ID             int64  `json:"id"`
			Kind           string `json:"kind"`
			Title          string `json:"title"`
			CollectionName string `json:"collection_name"`
			DaysLeft       int    `json:"days_left"`
			TrashedBy      string `json:"trashed_by"`
		} `json:"items"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || w.Code != http.StatusOK || len(page.Items) != 1 {
		t.Fatalf("list = %d %s", w.Code, w.Body)
	}
	if it := page.Items[0]; it.ID != mine || it.Kind != "event" || it.Title != "S mine" || it.CollectionName != "Work" || it.DaysLeft < 29 || it.TrashedBy != "member" {
		t.Fatalf("item = %+v", it)
	}
	if bytes.Contains(w.Body.Bytes(), []byte("theirs")) {
		t.Fatal("another mailbox's trash leaked")
	}
	for _, bad := range []string{"/workspace/trash", "/workspace/trash?kind=note", "/workspace/trash?kind=event&limit=0", "/workspace/trash?kind=event&cursor=%21%21"} {
		if w = e.do("a", http.MethodGet, bad, nil); w.Code != http.StatusBadRequest {
			t.Fatalf("GET %s = %d", bad, w.Code)
		}
	}

	// 跨邮箱：恢复 / 永久删除 / 清空都碰不到别人的条目（404，且条目原封不动）。
	other := strconv.FormatInt(theirs, 10)
	if w = e.do("a", http.MethodPost, "/workspace/trash/event/"+other+"/restore", nil); w.Code != http.StatusNotFound {
		t.Fatalf("cross-mailbox restore = %d %s", w.Code, w.Body)
	}
	if w = e.do("a", http.MethodDelete, "/workspace/trash/event/"+other, nil); w.Code != http.StatusNotFound {
		t.Fatalf("cross-mailbox purge = %d", w.Code)
	}
	if w = e.do("a", http.MethodDelete, "/workspace/trash?kind=event", nil); w.Code != http.StatusNoContent {
		t.Fatalf("empty = %d", w.Code)
	}
	if e.count(`SELECT count(*) FROM mailbox_events WHERE id=$1 AND deleted_at IS NOT NULL`, theirs) != 1 {
		t.Fatal("B's tombstone must survive A's actions")
	}
	if e.count(`SELECT count(*) FROM mailbox_events WHERE id=$1`, mine) != 0 {
		t.Fatal("A's empty must delete A's tombstone")
	}
	if e.count(`SELECT count(*) FROM audit_logs WHERE action='sync.trash.purged' AND tenant_id=$1`, e.tenant) != 1 {
		t.Fatal("purge must be audited")
	}

	// 恢复：200 与冻结的响应字段；UID 冲突 409；作为副本恢复；过期 410。
	restoreMe := e.trashedEvent(e.boxA, e.calA, "restore-me")
	w = e.do("a", http.MethodPost, "/workspace/trash/event/"+strconv.FormatInt(restoreMe, 10)+"/restore", nil)
	var res struct {
		Restored          bool  `json:"restored"`
		ID                int64 `json:"id"`
		RecreatedUpstream bool  `json:"recreated_upstream"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil || w.Code != http.StatusOK || !res.Restored || res.ID != restoreMe || res.RecreatedUpstream {
		t.Fatalf("restore = %d %s", w.Code, w.Body)
	}
	conflict := e.trashedEvent(e.boxA, e.calA, "dup")
	var live int64
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO mailbox_events(tenant_id,mailbox_id,calendar_id,uid,summary,starts_at,ends_at) VALUES($1,$2,$3,'dup','live',now(),now()+interval '1 hour') RETURNING id`, e.tenant, e.boxA, e.calA).Scan(&live); err != nil {
		t.Fatal(err)
	}
	cid := strconv.FormatInt(conflict, 10)
	if w = e.do("a", http.MethodPost, "/workspace/trash/event/"+cid+"/restore", nil); w.Code != http.StatusConflict || trashErrCode(w) != "TRASH_RESTORE_CONFLICT" {
		t.Fatalf("conflicting restore = %d %s", w.Code, w.Body)
	}
	if w = e.do("a", http.MethodPost, "/workspace/trash/event/"+cid+"/restore?as_copy=1", nil); w.Code != http.StatusOK {
		t.Fatalf("copy restore = %d %s", w.Code, w.Body)
	}
	if w = e.do("a", http.MethodPost, "/workspace/trash/event/"+cid+"/restore?as_copy=maybe", nil); w.Code != http.StatusBadRequest {
		t.Fatalf("bad as_copy = %d", w.Code)
	}
	expired := e.trashedEvent(e.boxA, e.calA, "expired")
	e.exec(`UPDATE mailbox_events SET purge_after = now() - interval '1 hour' WHERE id=$1`, expired)
	if w = e.do("a", http.MethodPost, "/workspace/trash/event/"+strconv.FormatInt(expired, 10)+"/restore", nil); w.Code != http.StatusGone || trashErrCode(w) != "TRASH_EXPIRED" {
		t.Fatalf("expired restore = %d %s", w.Code, w.Body)
	}
	if w = e.do("a", http.MethodPost, "/workspace/trash/event/abc/restore", nil); w.Code != http.StatusBadRequest {
		t.Fatalf("bad id = %d", w.Code)
	}
	if e.count(`SELECT count(*) FROM audit_logs WHERE action='sync.trash.restored' AND tenant_id=$1`, e.tenant) != 2 {
		t.Fatal("both restores must be audited")
	}

	// 联系人与单条永久删除。
	var ct int64
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO mailbox_contacts(tenant_id,mailbox_id,addressbook_id,display_name) VALUES($1,$2,$3,'Ada') RETURNING id`, e.tenant, e.boxA, e.bookA).Scan(&ct); err != nil {
		t.Fatal(err)
	}
	e.exec(`UPDATE mailbox_contacts SET deleted_at=now(), version=version+1 WHERE id=$1`, ct)
	if w = e.do("a", http.MethodDelete, "/workspace/trash/contact/"+strconv.FormatInt(ct, 10), nil); w.Code != http.StatusNoContent {
		t.Fatalf("purge contact = %d %s", w.Code, w.Body)
	}
	if w = e.do("a", http.MethodDelete, "/workspace/trash/contact/"+strconv.FormatInt(ct, 10), nil); w.Code != http.StatusNotFound {
		t.Fatalf("second purge = %d", w.Code)
	}
}

func TestTrashBackfillAdminHTTP(t *testing.T) {
	e := newTrashHTTPEnv(t)
	stepUp := map[string]string{"X-Test-Role": "super", "X-UrMail-Step-Up": "good"}
	const status = "/console/workspace-sync/trash-backfill"

	// 状态：仅超管；未启动时是空聚合。
	if w := e.do("", http.MethodGet, status, nil); w.Code != http.StatusForbidden {
		t.Fatalf("anonymous status = %d", w.Code)
	}
	if w := e.do("", http.MethodGet, status, map[string]string{"X-Test-Role": "plain"}); w.Code != http.StatusForbidden {
		t.Fatalf("non-super status = %d", w.Code)
	}
	if w := e.do("", http.MethodGet, status, map[string]string{"X-Test-Role": "super"}); w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte(`"started":false`)) {
		t.Fatalf("status before start = %d %s", w.Code, w.Body)
	}
	// 控制：非超管 / 缺 Step-Up / 令牌无效都拒绝；未启动时 409。
	if w := e.do("", http.MethodPost, status+"/pause", map[string]string{"X-Test-Role": "plain", "X-UrMail-Step-Up": "good"}); w.Code != http.StatusForbidden {
		t.Fatalf("non-super pause = %d", w.Code)
	}
	if w := e.do("", http.MethodPost, status+"/pause", map[string]string{"X-Test-Role": "super"}); w.Code != http.StatusForbidden || trashErrCode(w) != "STEP_UP_REQUIRED" {
		t.Fatalf("pause without step-up = %d %s", w.Code, w.Body)
	}
	if w := e.do("", http.MethodPost, status+"/pause", map[string]string{"X-Test-Role": "super", "X-UrMail-Step-Up": "stale"}); w.Code != http.StatusForbidden || trashErrCode(w) != "STEP_UP_INVALID" {
		t.Fatalf("pause with a bad token = %d %s", w.Code, w.Body)
	}
	if w := e.do("", http.MethodPost, status+"/pause", stepUp); w.Code != http.StatusConflict {
		t.Fatalf("pause before the backfill started = %d %s", w.Code, w.Body)
	}

	// 造一条存量墓碑并让清理器启动。
	id := e.trashedEvent(e.boxA, e.calA, "legacy")
	e.exec(`UPDATE mailbox_events SET deleted_at = now() - interval '90 days', trashed_by='', purge_after=NULL WHERE id=$1`, id)
	if _, err := e.backfill.Tick(t.Context()); err != nil {
		t.Fatal(err)
	}
	w := e.do("", http.MethodPost, status+"/pause", stepUp)
	var st struct {
		Stage       string `json:"stage"`
		PauseReason string `json:"pause_reason"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &st); err != nil || w.Code != http.StatusOK || st.Stage != "paused" || st.PauseReason != "OPERATOR" {
		t.Fatalf("pause = %d %s", w.Code, w.Body)
	}
	if w = e.do("", http.MethodPost, status+"/resume", stepUp); w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte(`"stage":"`)) || bytes.Contains(w.Body.Bytes(), []byte(`"stage":"paused"`)) {
		t.Fatalf("resume = %d %s", w.Code, w.Body)
	}
	if w = e.do("", http.MethodPost, status+"/resume", stepUp); w.Code != http.StatusConflict {
		t.Fatalf("resume while running = %d", w.Code)
	}
	if w = e.do("", http.MethodPost, status+"/frobnicate", stepUp); w.Code != http.StatusNotFound {
		t.Fatalf("unknown action = %d", w.Code)
	}
	if w = e.do("", http.MethodPost, status+"/abort", stepUp); w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte(`"stage":"aborted"`)) {
		t.Fatalf("abort = %d %s", w.Code, w.Body)
	}
	var by string
	if err := e.pool.QueryRow(t.Context(), `SELECT detail->>'by' FROM audit_logs WHERE action='trash.backfill.aborted'`).Scan(&by); err != nil || by != "admin:1" {
		t.Fatalf("abort audit actor = %q err=%v", by, err)
	}
	// 响应只含聚合，不含条目内容。
	w = e.do("", http.MethodGet, status, map[string]string{"X-Test-Role": "super"})
	if bytes.Contains(w.Body.Bytes(), []byte("legacy")) && bytes.Contains(w.Body.Bytes(), []byte("S legacy")) {
		t.Fatalf("status leaked item content: %s", w.Body)
	}
}

// TestWorkspaceTrashHTTPListSearch 覆盖 F12 的 API 契约：GET /workspace/trash 接受 q，
// 在标题 / 集合名上做 trim + 大小写不敏感匹配、按 128 rune 截断、% 与 _ 不注入通配符，
// 且 q 与 cursor 组合分页。
func TestWorkspaceTrashHTTPListSearch(t *testing.T) {
	e := newTrashHTTPEnv(t)

	// 标题命中与噪声。
	dentist := e.trashedEvent(e.boxA, e.calA, "dentist")
	noise := e.trashedEvent(e.boxA, e.calA, "lunch")
	// 集合名命中：集合叫 Offsite Planning，标题不含搜索词。
	var offsiteCal int64
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO mailbox_calendars(tenant_id,mailbox_id,name) VALUES($1,$2,$3) RETURNING id`, e.tenant, e.boxA, "Offsite Planning").Scan(&offsiteCal); err != nil {
		t.Fatal(err)
	}
	review := e.trashedEvent(e.boxA, offsiteCal, "review")
	// 另一个邮箱里的同名条目绝不能被搜索出来。
	e.trashedEvent(e.boxB, e.calB, "bob-dentist")
	// % 作为字面量：只有这一条标题含 %。
	var percent int64
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO mailbox_events(tenant_id,mailbox_id,calendar_id,uid,summary,starts_at,ends_at,status)
		VALUES($1,$2,$3,'percent','50% off',now(),now()+interval '1 hour','tentative') RETURNING id`, e.tenant, e.boxA, e.calA).Scan(&percent); err != nil {
		t.Fatal(err)
	}
	e.exec(`UPDATE mailbox_events SET deleted_at=now(), status='cancelled', version=version+1 WHERE id=$1`, percent)
	// 超长 q：标题前 128 个 rune 命中，第 129 个之后故意不匹配，用来说明输入被截断到 128。
	longPrefix := strings.Repeat("a", 128)
	var longID int64
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO mailbox_events(tenant_id,mailbox_id,calendar_id,uid,summary,starts_at,ends_at,status)
		VALUES($1,$2,$3,'long',$4,now(),now()+interval '1 hour','tentative') RETURNING id`, e.tenant, e.boxA, e.calA, longPrefix+"needle").Scan(&longID); err != nil {
		t.Fatal(err)
	}
	e.exec(`UPDATE mailbox_events SET deleted_at=now(), status='cancelled', version=version+1 WHERE id=$1`, longID)

	type listItem struct {
		ID    int64  `json:"id"`
		Title string `json:"title"`
	}
	type listPage struct {
		Items      []listItem `json:"items"`
		NextCursor string     `json:"next_cursor"`
	}
	list := func(kind string, params url.Values) (int, listPage) {
		t.Helper()
		params.Set("kind", kind)
		w := e.do("a", http.MethodGet, "/workspace/trash?"+params.Encode(), nil)
		var page listPage
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
			t.Fatalf("decode %.200s: %v", w.Body, err)
		}
		return w.Code, page
	}
	ids := func(page listPage) []int64 {
		out := make([]int64, len(page.Items))
		for i, it := range page.Items {
			out[i] = it.ID
		}
		return out
	}
	assertQ := func(label, kind, q string, want ...int64) {
		t.Helper()
		code, page := list(kind, url.Values{"q": {q}})
		if code != http.StatusOK {
			t.Fatalf("%s status = %d", label, code)
		}
		got := ids(page)
		if len(got) != len(want) {
			t.Fatalf("%s ids = %v, want %v", label, got, want)
		}
		for i, id := range want {
			if got[i] != id {
				t.Fatalf("%s ids = %v, want %v", label, got, want)
			}
		}
	}

	// 标题命中 + trim + 大小写不敏感。
	assertQ("title", "event", "  DENTIST  ", dentist)
	// 另一个邮箱的条目不出现在响应里。
	if w := e.do("a", http.MethodGet, "/workspace/trash?kind=event&q=dentist", nil); bytes.Contains(w.Body.Bytes(), []byte("bob-dentist")) {
		t.Fatalf("cross-mailbox title leaked: %s", w.Body)
	}
	// 集合名命中。
	assertQ("collection", "event", "offsite planning", review)
	// 空 q 不过滤。
	code, page := list("event", url.Values{"q": {"   "}})
	if code != http.StatusOK || len(page.Items) != 5 {
		t.Fatalf("blank q = %d %v", code, ids(page))
	}
	for _, id := range []int64{dentist, noise, review, percent, longID} {
		found := false
		for _, got := range ids(page) {
			if got == id {
				found = true
			}
		}
		if !found {
			t.Fatalf("blank q missing id %d in %v", id, ids(page))
		}
	}
	// 不命中。
	assertQ("no match", "event", "quarterly review")
	// % 是字面量（LIKE 语义会命中全部）。
	assertQ("percent literal", "event", "%", percent)
	// _ 也是字面量：没有标题含下划线。
	assertQ("underscore literal", "event", "_")
	// 超长 q 不报错，按前 128 rune 匹配（第 129 rune 起被截断）。
	assertQ("clamped", "event", longPrefix+"ZNEEDLE", longID)
	// 正好 128 个 a 也能命中同一条。
	assertQ("clamped exact", "event", longPrefix, longID)

	// 联系人标题命中（同一 API 的另一 kind）。
	var contact int64
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO mailbox_contacts(tenant_id,mailbox_id,addressbook_id,display_name) VALUES($1,$2,$3,'Grace Hopper') RETURNING id`, e.tenant, e.boxA, e.bookA).Scan(&contact); err != nil {
		t.Fatal(err)
	}
	e.exec(`UPDATE mailbox_contacts SET deleted_at=now(), version=version+1 WHERE id=$1`, contact)
	assertQ("contact", "contact", "grace", contact)

	// q + cursor 组合：只翻匹配项、不重不漏。
	want := map[int64]bool{}
	makeContact := func(name string) int64 {
		t.Helper()
		var id int64
		if err := e.pool.QueryRow(t.Context(), `INSERT INTO mailbox_contacts(tenant_id,mailbox_id,addressbook_id,display_name) VALUES($1,$2,$3,$4) RETURNING id`,
			e.tenant, e.boxA, e.bookA, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		e.exec(`UPDATE mailbox_contacts SET deleted_at=now(), version=version+1 WHERE id=$1`, id)
		return id
	}
	for i := 0; i < 5; i++ {
		want[makeContact("Cursor Target "+strconv.Itoa(i))] = true
	}
	for i := 0; i < 2; i++ {
		makeContact("Unrelated " + strconv.Itoa(i))
	}
	seen := map[int64]bool{}
	cursor := ""
	for pages := 0; ; pages++ {
		params := url.Values{"q": {"cursor target"}, "limit": {"2"}}
		if cursor != "" {
			params.Set("cursor", cursor)
		}
		code, page := list("contact", params)
		if code != http.StatusOK {
			t.Fatalf("page %d status = %d", pages, code)
		}
		for _, it := range page.Items {
			if !want[it.ID] {
				t.Fatalf("page %d returned non-matching contact %d (%q)", pages, it.ID, it.Title)
			}
			if seen[it.ID] {
				t.Fatalf("duplicate contact %d across pages", it.ID)
			}
			seen[it.ID] = true
		}
		if page.NextCursor == "" {
			break
		}
		if pages > 10 {
			t.Fatal("cursor did not terminate")
		}
		cursor = page.NextCursor
	}
	if len(seen) != len(want) {
		t.Fatalf("searched %d of %d matching contacts", len(seen), len(want))
	}
	for id := range want {
		if !seen[id] {
			t.Fatalf("contact %d missing from paginated search", id)
		}
	}
}
