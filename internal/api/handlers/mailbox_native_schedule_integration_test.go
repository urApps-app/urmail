package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxprincipal"
	"github.com/bushixiucai/urmail/internal/secrets"
	"github.com/bushixiucai/urmail/internal/store"
	"github.com/bushixiucai/urmail/internal/testdb"
)

const canceledScheduleStatus = "cancelled" //nolint:misspell // Keep the existing API status.

type scheduleHTTPDialer struct{}

func (scheduleHTTPDialer) Dial(context.Context, string, string) (mailbox.Client, error) {
	return &fakeIMAPClient{folders: []mailbox.Folder{{Name: "Drafts", Flags: []string{`\Drafts`}}}, message: &mailbox.Message{MessageSummary: mailbox.MessageSummary{UID: 42, Subject: "scheduled"}, To: []mailbox.Address{{Email: "recipient@example.test"}}, Text: "body"}}, nil
}

func TestScheduleHTTPIdempotencyCancellationAndIsolation(t *testing.T) {
	p, _ := testdb.OpenMigrated(t)
	ctx := context.Background()
	q := store.New(p.Pool)
	var tenant, mailboxID int64
	if err := p.QueryRow(ctx, `WITH b AS(INSERT INTO brands(slug,name)VALUES('schedule-http','Schedule')RETURNING id),t AS(INSERT INTO tenants(brand_id,name,slug,status)SELECT id,'Schedule','schedule-http','active' FROM b RETURNING id)SELECT id FROM t`).Scan(&tenant); err != nil {
		t.Fatal(err)
	}
	var domain int64
	if err := p.QueryRow(ctx, `INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at)VALUES($1,'schedule.example.test','active','fixture',now())RETURNING id`, tenant).Scan(&domain); err != nil {
		t.Fatal(err)
	}
	if err := p.QueryRow(ctx, `INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,quota_bytes)VALUES($1,$2,'alice','alice@schedule.example.test','fixture',1024)RETURNING id`, tenant, domain).Scan(&mailboxID); err != nil {
		t.Fatal(err)
	}
	token := "schedule-http-token"
	hash := mailboxprincipal.HashToken(token)
	sessions := &fakeMailboxSessions{byHash: map[string]mailbox.Session{hash: {TokenHash: hash, TenantID: tenant, MailboxID: mailboxID, Address: "alice@schedule.example.test", ExpiresAt: time.Now().Add(time.Hour)}}}
	vault := mailbox.NewMemoryVault()
	vault.Put(hash, "fixture-password") //nolint:staticcheck // test adapter seeding, Put exists for this
	box, err := secrets.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := &MailboxNativeHandler{Enabled: true, Pool: p, Vault: vault, Secrets: box, Dialer: scheduleHTTPDialer{}, Auth: fakeMailboxAuth{}, Sessions: sessions}
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	a := r.Group("/api/v1/mailbox")
	a.Use(middleware.RequireMailboxAuth(sessions))
	a.POST("/scheduled-sends", h.CreateScheduledSend)
	a.GET("/scheduled-sends", h.ListScheduledSends)
	a.POST("/scheduled-sends/:id/review", h.ReviewScheduledSend)
	a.DELETE("/scheduled-sends/:id", h.CancelScheduledSend)
	a.POST("/scheduled-sends/:id/repair-sent-copy", h.RepairScheduledSentCopy)
	proof, _ := h.Secrets.EncryptString(draftVersionValue(mailbox.Session{TenantID: tenant, MailboxID: mailboxID}, "Drafts", 42, 9))
	request := func(method, path, key string, body []byte) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(ctx, method, path, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		if key != "missing-version-0001" {
			req.Header.Set(draftVersionHeader, proof)
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	sendAt := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	body := []byte(fmt.Sprintf(`{"draft_uid":42,"draft_uidvalidity":9,"send_at":%q}`, sendAt))
	if w := request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", "", body); w.Code != http.StatusBadRequest {
		t.Fatalf("missing key %d", w.Code)
	}
	if w := request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", "missing-version-0001", body); w.Code != 409 {
		t.Fatalf("missing draft proof: %d", w.Code)
	}
	key := "schedule-request-0001"
	var wg sync.WaitGroup
	responses := make(chan *httptest.ResponseRecorder, 8)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			responses <- request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", key, body)
		}()
	}
	wg.Wait()
	close(responses)
	var id int64
	for w := range responses {
		if w.Code != http.StatusOK {
			t.Fatalf("concurrent create %d %s", w.Code, w.Body.String())
		}
		var item struct {
			ID int64 `json:"id"`
		}
		if err = json.Unmarshal(w.Body.Bytes(), &item); err != nil {
			t.Fatal(err)
		}
		if id != 0 && id != item.ID {
			t.Fatal("idempotent request created multiple rows")
		}
		id = item.ID
	}
	var count int
	if err = p.QueryRow(ctx, `SELECT count(*) FROM mailbox_scheduled_sends`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("count=%d err=%v", count, err)
	}
	changed := []byte(fmt.Sprintf(`{"draft_uid":42,"draft_uidvalidity":9,"send_at":%q}`, time.Now().Add(2*time.Hour).UTC().Format(time.RFC3339)))
	if w := request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", key, changed); w.Code != http.StatusConflict {
		t.Fatalf("payload mismatch %d %s", w.Code, w.Body.String())
	}
	if w := request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", "schedule-other-key", body); w.Code != http.StatusConflict {
		t.Fatalf("active draft conflict %d %s", w.Code, w.Body.String())
	}
	wrong := []byte(fmt.Sprintf(`{"draft_uid":42,"draft_uidvalidity":10,"send_at":%q}`, sendAt))
	if w := request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", "schedule-wrong-validity", wrong); w.Code != http.StatusConflict {
		t.Fatalf("changed draft %d %s", w.Code, w.Body.String())
	}
	if _, err = p.Exec(ctx, `UPDATE mailbox_scheduled_sends SET next_attempt_at=now() WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	claim, err := q.PlatformClaimMailboxScheduledSend(ctx)
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/v1/mailbox/scheduled-sends/" + strconv.FormatInt(id, 10)
	if w := request(http.MethodDelete, path, "", nil); w.Code != http.StatusOK {
		t.Fatalf("cancel preparing %d %s", w.Code, w.Body.String())
	}
	if _, err = q.PlatformBeginMailboxScheduledSendSubmission(ctx, store.PlatformBeginMailboxScheduledSendSubmissionParams{RawSecret: "enc:fixture-mime", ID: id, ClaimToken: claim.ClaimToken}); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("canceled claim submitted", err)
	}
	if w := request(http.MethodDelete, path, "", nil); w.Code != http.StatusOK {
		t.Fatal("cancel replay failed", w.Code)
	}
	// Completed and canceled outcomes remain visible in the mailbox list.
	if w := request(http.MethodGet, "/api/v1/mailbox/scheduled-sends", "", nil); w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte(strconv.Quote(canceledScheduleStatus))) {
		t.Fatalf("terminal list %d %s", w.Code, w.Body.String())
	}
	// Replaying the original key never creates a new intention, even after cancel.
	if w := request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", key, body); w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte(strconv.Quote(canceledScheduleStatus))) {
		t.Fatalf("replay after cancel %d %s", w.Code, w.Body.String())
	}
	// A five-second undo window starts on the server and replays the
	// original delivery time even when the acknowledgement is lost.
	undoBody := []byte(`{"draft_uid":42,"draft_uidvalidity":9,"undo_seconds":5}`)
	before := time.Now().UTC()
	receipt := request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", "schedule-undo-0001", undoBody)
	var undo struct {
		ID int64     `json:"id"`
		At time.Time `json:"send_at"`
	}
	if receipt.Code != 200 || json.Unmarshal(receipt.Body.Bytes(), &undo) != nil || undo.ID == 0 || undo.At.Before(before.Add(4*time.Second)) {
		t.Fatalf("relative scheduling: %d %s", receipt.Code, receipt.Body.String())
	}
	replay := request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", "schedule-undo-0001", undoBody)
	if replay.Code != 200 || !bytes.Equal(receipt.Body.Bytes(), replay.Body.Bytes()) {
		t.Fatalf("relative schedule did not replay: %d %s", replay.Code, replay.Body.String())
	}
	if canceled := request(http.MethodDelete, "/api/v1/mailbox/scheduled-sends/"+strconv.FormatInt(undo.ID, 10), "", nil); canceled.Code != 200 {
		t.Fatalf("relative schedule cancellation failed: %d", canceled.Code)
	}
	w := request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", "schedule-request-0002", body)
	if w.Code != 200 {
		t.Fatalf("new task %d %s", w.Code, w.Body.String())
	}
	if _, err = p.Exec(ctx, `UPDATE mailbox_scheduled_sends SET next_attempt_at=now() WHERE status='pending'`); err != nil {
		t.Fatal(err)
	}
	claim, err = q.PlatformClaimMailboxScheduledSend(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = q.PlatformBeginMailboxScheduledSendSubmission(ctx, store.PlatformBeginMailboxScheduledSendSubmissionParams{RawSecret: "enc:fixture-mime", ID: claim.ID, ClaimToken: claim.ClaimToken}); err != nil {
		t.Fatal(err)
	}
	if w = request(http.MethodDelete, "/api/v1/mailbox/scheduled-sends/"+strconv.FormatInt(claim.ID, 10), "", nil); w.Code != http.StatusConflict {
		t.Fatalf("cancel submitting %d %s", w.Code, w.Body.String())
	}
	// Releasing machine quarantine must not let a fresh request bypass a held intention.
	if _, err = p.Exec(ctx, `UPDATE mailbox_scheduled_sends SET status='held',smtp_secret='',claim_token=claim_token+1 WHERE id=$1`, claim.ID); err != nil {
		t.Fatal(err)
	}
	if w = request(http.MethodPost, "/api/v1/mailbox/scheduled-sends", "schedule-bypass-held", body); w.Code != http.StatusConflict {
		t.Fatalf("held task bypass %d %s", w.Code, w.Body.String())
	}

	// A fresh owner's IMAP session can repair a restored accepted copy after the
	// original scheduled credential was removed. No SMTP submitter is configured.
	if _, err = p.Exec(ctx, `UPDATE mailbox_scheduled_sends SET status='sent',sent_at=now(),sent_copy_state='held',sent_raw=$2,smtp_secret='',lease_until=NULL WHERE id=$1`, claim.ID, []byte("Message-ID: <repair-http@fixture>\r\n\r\naccepted")); err != nil {
		t.Fatal(err)
	}
	h.Dialer = sentRepairHTTPDialer{}
	repairPath := "/api/v1/mailbox/scheduled-sends/" + strconv.FormatInt(claim.ID, 10) + "/repair-sent-copy"
	if w = request(http.MethodPost, repairPath, "", nil); w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte(`"sent_copy_state":"complete"`)) {
		t.Fatalf("fresh owner repair %d %s", w.Code, w.Body.String())
	}
	if bytes.Contains(w.Body.Bytes(), []byte("accepted")) || bytes.Contains(w.Body.Bytes(), []byte("sent_raw")) {
		t.Fatal("private repair payload leaked into response")
	}
	if w = request(http.MethodPost, repairPath, "", nil); w.Code != 200 {
		t.Fatalf("completed repair replay %d", w.Code)
	}
	// Production web scheduling must work without a vault or a reusable password.
	h.WebScheduleGrants = true
	h.Vault = mailbox.NewMemoryVault()
	imap, _ := scheduleHTTPDialer{}.Dial(ctx, "", "")
	imap.(*fakeIMAPClient).message.UID = 43
	proof, _ = h.Secrets.EncryptString(draftVersionValue(sessions.byHash[hash], "Drafts", 43, 9))
	body = bytes.Replace(body, []byte("42,"), []byte("43,"), 1)
	h.MasterDialer = &fakeMasterDialer{client: imap}
	h.SelfSettings = StoreMailboxSelfSettings{Pool: p}
	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, e := p.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	login := func() {
		mustExec(`INSERT INTO mailbox_sessions(token_hash, tenant_id,mailbox_id,password_version,expires_at)
 SELECT $1,tenant_id,id,md5(password_hash),now()+interval '1 hour' FROM mailboxes WHERE id=$2
 ON CONFLICT(token_hash) DO UPDATE SET password_version=excluded.password_version, revoked_at=NULL`, hash, mailboxID)
	}
	login()
	webKey := "http-master-grant-0001"
	const endpoint = "/api/v1/mailbox/scheduled-sends"
	w = request(http.MethodPost, endpoint, webKey, body)
	if w.Code != 200 {
		t.Fatalf("web queue %d %s", w.Code, w.Body.String())
	}
	var webID int64
	if err = p.QueryRow(ctx, "SELECT id FROM mailbox_scheduled_sends WHERE idempotency_key=$1", webKey).Scan(&webID); err != nil {
		t.Fatal(err)
	}
	requireState := func(state string) {
		t.Helper()
		var got string
		if e := p.QueryRow(ctx, "SELECT status FROM mailbox_scheduled_sends WHERE id=$1", webID).Scan(&got); e != nil || got != state {
			t.Fatalf("expected %s got %s %v", state, got, e)
		}
	}
	mustExec("UPDATE mailbox_sessions SET revoked_at=now() WHERE token_hash=$1", hash)
	requireState("pending")
	mustExec("UPDATE mailboxes SET password_hash='changed' WHERE id=$1", mailboxID)
	requireState("review")
	login()
	reviewPath := endpoint + "/" + strconv.FormatInt(webID, 10) + "/review"
	preview := func() string {
		t.Helper()
		r := request(http.MethodPost, reviewPath, "", []byte("{}"))
		var view struct {
			Proof string `json:"proof"`
		}
		if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &view) != nil || view.Proof == "" {
			t.Fatalf("preview %d %s", r.Code, r.Body.String())
		}
		return view.Proof
	}
	confirm := func(proof, when string, want int) {
		t.Helper()
		w := request(http.MethodPost, reviewPath, "", []byte(fmt.Sprintf(`{"confirm":true,"proof":%q,"send_at":%q}`, proof, when)))
		if w.Code != want {
			t.Fatalf("confirm %d %s", w.Code, w.Body.String())
		}
	}
	ticket := preview()
	confirm(ticket, time.Now().UTC().Format(time.RFC3339), 400)
	mustExec("UPDATE mailboxes SET mfa_enabled=true WHERE id=$1", mailboxID)
	confirm(ticket, sendAt, 409)
	login()
	ticket = preview()
	confirm(ticket, sendAt, 200)
	requireState("pending")
	confirm(ticket, sendAt, 409)
	// A slow policy check can overlap removal of an authorized alias.
	mustExec("UPDATE domains SET provisioning_state='ready' WHERE id=$1", domain)
	mustExec("INSERT INTO mailbox_aliases(tenant_id,domain_id,local_part,target,kind,active,sender_logins) VALUES($1,$2,'team',$3,'alias',true,ARRAY[$3]::text[])", tenant, domain, sessions.byHash[hash].Address)
	mustExec("UPDATE mailbox_scheduled_sends SET next_attempt_at=now() WHERE id=$1", webID)
	preparing, e := q.PlatformClaimMailboxScheduledSend(ctx)
	if e != nil || preparing.ID != webID {
		t.Fatal("missing web claim", e)
	}
	mustExec("UPDATE mailbox_aliases SET active=false WHERE domain_id=$1", domain)
	params := store.PlatformBeginMailboxScheduledSendSubmissionParams{ID: webID, ClaimToken: preparing.ClaimToken, WebGrant: true, WebSender: "team@schedule.example.test", RawSecret: "enc:fixture-only"}
	if _, e = q.PlatformBeginMailboxScheduledSendSubmission(ctx, params); !errors.Is(e, pgx.ErrNoRows) {
		t.Fatal("revoked alias bypassed submission check", e)
	}
	params.WebSender = sessions.byHash[hash].Address
	if _, e = q.PlatformBeginMailboxScheduledSendSubmission(ctx, params); e != nil {
		t.Fatal("owner submission", e)
	}
	mustExec("UPDATE mailboxes SET mfa_enabled=false WHERE id=$1", mailboxID)
	requireState("submitting")
	if _, e = q.PlatformRequeueMailboxScheduledSend(ctx, store.PlatformRequeueMailboxScheduledSendParams{ID: webID, ClaimToken: preparing.ClaimToken, ExpectedStatus: "submitting", NextAttemptAt: time.Now().UnixMicro()}); e != nil {
		t.Fatal(e)
	}
	requireState("review")
	if w = request(http.MethodDelete, endpoint+"/"+strconv.FormatInt(webID, 10), "", nil); w.Code != 200 {
		t.Fatalf("cancel review %d %s", w.Code, w.Body.String())
	}
	requireState(canceledScheduleStatus)
	// Mailbox authentication still requires exact tenant/mailbox scope.
	sessions.byHash[hash] = mailbox.Session{TokenHash: hash, TenantID: tenant + 1, MailboxID: mailboxID, Address: "other@schedule.example.test", ExpiresAt: time.Now().Add(time.Hour)}
	if w = request(http.MethodPost, repairPath, "", nil); w.Code != http.StatusNotFound {
		t.Fatalf("cross tenant repair %d", w.Code)
	}
	if w = request(http.MethodDelete, path, "", nil); w.Code != http.StatusNotFound {
		t.Fatalf("cross tenant cancel %d", w.Code)
	}
	if w = request(http.MethodGet, "/api/v1/mailbox/scheduled-sends", "", nil); w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte(`"items":[]`)) {
		t.Fatalf("cross tenant list %d %s", w.Code, w.Body.String())
	}
}

type sentRepairHTTPDialer struct{}
type sentRepairHTTPClient struct{ *fakeIMAPClient }

func (sentRepairHTTPDialer) Dial(context.Context, string, string) (mailbox.Client, error) {
	return &sentRepairHTTPClient{fakeIMAPClient: &fakeIMAPClient{}}, nil
}
func (*sentRepairHTTPClient) FindSentCopy(context.Context, []byte) (mailbox.DraftSaveResult, bool, error) {
	return mailbox.DraftSaveResult{Folder: "Sent", UID: 77, UIDValidity: 9}, true, nil
}
