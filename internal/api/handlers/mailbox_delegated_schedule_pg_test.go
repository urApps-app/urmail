package handlers

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http/httptest"
	"net/mail"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxschedule"
	"github.com/bushixiucai/urmail/internal/secrets"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/testdb"
)

type queuePolicy struct {
	calls   int
	reject  bool
	onCheck func()
}

func (h *queuePolicy) InvokeHook(_ context.Context, stage string, req plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
	if stage != composeBeforeSendStage || req.Domain != "delivery.test" || req.ClientAddr != "" {
		return plugingo.HookPipelineResponse{}, nil
	}
	h.calls++
	if h.onCheck != nil {
		h.onCheck()
	}
	if h.reject {
		return plugingo.HookPipelineResponse{Action: "reject"}, nil
	}
	return plugingo.HookPipelineResponse{AddHeaders: [][2]string{{"X-Compose-Check", fmt.Sprint(h.calls)}}}, nil
}

type queueIMAP struct {
	*draftJournalIMAP
	sent       []byte
	copies     int
	attachment []byte
}

// Reopen the actual appended bytes after the request is gone.
func (f *queueIMAP) GetMessage(ctx context.Context, folder string, uid uint32) (*mailbox.Message, error) {
	raw, _, err := f.GetRawMessage(ctx, folder, uid)
	if err != nil {
		return nil, err
	}
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	from, err := msg.Header.AddressList("From")
	if err != nil {
		return nil, err
	}
	to, err := msg.Header.AddressList("To")
	if err != nil {
		return nil, err
	}
	result := &mailbox.Message{
		MessageSummary: mailbox.MessageSummary{UID: uid, Subject: msg.Header.Get("Subject"), From: []mailbox.Address{{Email: from[0].Address, Name: from[0].Name}}},
		To:             []mailbox.Address{{Email: to[0].Address}},
	}
	if bcc, err := msg.Header.AddressList("Bcc"); err == nil && len(bcc) > 0 {
		result.Bcc = []mailbox.Address{{Email: bcc[0].Address}}
	}
	body := msg.Body
	if ct, params, _ := mime.ParseMediaType(msg.Header.Get("Content-Type")); ct == "multipart/mixed" {
		parts := multipart.NewReader(body, params["boundary"])
		text, err := parts.NextPart()
		if err != nil {
			return nil, err
		}
		data, err := io.ReadAll(text)
		if err != nil {
			return nil, err
		}
		body = bytes.NewReader(data)
		file, err := parts.NextPart()
		if err != nil {
			return nil, err
		}
		f.attachment, err = io.ReadAll(base64.NewDecoder(base64.StdEncoding, file))
		if err != nil {
			return nil, err
		}
		result.Attachments = []mailbox.AttachmentMeta{{PartID: "2", Filename: file.FileName(), ContentType: file.Header.Get("Content-Type")}}
	}
	text, err := io.ReadAll(body)
	result.Text = strings.TrimSpace(string(text))
	return result, err
}

func (f *queueIMAP) GetAttachment(_ context.Context, _ string, _ uint32, _ string) (string, string, []byte, error) {
	return "", "", f.attachment, nil
}

func (f *queueIMAP) FindSentCopy(_ context.Context, raw []byte) (mailbox.DraftSaveResult, bool, error) {
	return mailbox.DraftSaveResult{}, bytes.Equal(raw, f.sent), nil
}

func (f *queueIMAP) SaveSentCopy(_ context.Context, raw []byte) (mailbox.DraftSaveResult, error) {
	f.copies++
	f.sent = bytes.Clone(raw)
	return mailbox.DraftSaveResult{}, errors.New("APPEND response lost")
}

func TestDelegatedScheduleDraftUploadAndUndoPG(t *testing.T) {
	ctx := t.Context()
	p, _ := testdb.OpenMigrated(t)
	id := func(sql string, args ...any) int64 {
		t.Helper()
		var n int64
		if err := p.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := p.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	brand := id("INSERT INTO brands(slug,name) VALUES('delivery','Delivery') RETURNING id")
	id("INSERT INTO tenants(id,brand_id,name,slug,status) OVERRIDING SYSTEM VALUE VALUES(1,$1,'Delivery','delivery','active') RETURNING id", brand)
	domain := id("INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES(1,'delivery.test','active','x',now()) RETURNING id")
	mb := id("INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash) VALUES(1,$1,'one','one@delivery.test','fixture') RETURNING id", domain)
	exec("INSERT INTO integration.plugins(id,version,image_digest,manifest,enabled,status,domain_scope,approved_scopes,approved_by_operator) VALUES('telegram','1.0.0','sha256:' || repeat('a',64),'{}',true,'running','all',ARRAY['mail:send'],true)")
	if _, err := plugin.NewPGWorkspaceAccessStore(p.Pool).SetAppPolicy(ctx, plugin.AppPlugin, plugin.VisibilityPolicy{PluginID: "telegram", VisibilityMode: plugin.VisibilityAll}); err != nil {
		t.Fatal(err)
	}
	exec("INSERT INTO integration.mailbox_plugin_grants(mailbox_id,plugin_id,granted_scopes) VALUES($1,'telegram',ARRAY['mail:send'])", mb)
	const pepper = "test-only-key-for-delivery-queue-setup"
	t.Setenv("URMAIL_PLUGIN_CONFIG_PEPPER", pepper)
	cipher, err := plugin.EncryptPluginConfig(pepper, []byte(`{"content_policy":"allow_send"}`))
	if err != nil {
		t.Fatal(err)
	}
	if err = plugin.NewPGStore(p.Pool).SetConfigEncryptedV2(ctx, "telegram", cipher); err != nil {
		t.Fatal(err)
	}
	box, err := secrets.New(bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	secret, err := box.EncryptString("test-password")
	if err != nil {
		t.Fatal(err)
	}
	link := id("INSERT INTO integration.plugin_account_links(plugin_id,mailbox_id,external_subject,delegated_scopes,preferences) VALUES('telegram',$1,'fixture',ARRAY['mail:send'],jsonb_build_object('sealed_mail_secret',$2::text,'content_policy','allow_send')) RETURNING id", mb, secret)
	if ok, err := DelegatedMailAllowed(ctx, p, "telegram", link, mb); err != nil || !ok {
		t.Fatalf("access=%v err=%v", ok, err)
	}
	imap := &queueIMAP{draftJournalIMAP: &draftJournalIMAP{fakeIMAPClient: &fakeIMAPClient{}, raw: map[uint32][]byte{}, next: 100}}
	policy := &queuePolicy{}
	key := "fixture-delegated-0001"
	h := &PluginMailInternalHandler{QueueEnabled: true, HookInvoker: policy, SelfSettings: &fakeSelfSettings{settings: MailboxSettings{DisplayName: "Alice"}}, PlatformPool: p, Secrets: box, Dialer: draftJournalDialer{client: imap}}
	r := gin.New()
	r.POST("/:id", h.SendQueue)
	request := func(action, extra string, status int) map[string]any {
		t.Helper()
		req := httptest.NewRequestWithContext(ctx, "POST", fmt.Sprintf("/%d", mb), strings.NewReader(fmt.Sprintf(`{"action":%q,"link_id":%d,"key":%q%s}`, action, link, key, extra)))
		req.Header.Set("X-Plugin-ID", "telegram")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s: status=%d %s", action, w.Code, w.Body.String())
		}
		var result map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	part := `,"part":{"filename":"proof.txt","content_type":"text/plain","content_base64":"aGVsbG8="}`
	h.QueueEnabled = false
	request("stage", part, 503)
	request("submit", `,"to":["alice@example.test"]`, 503)
	if imap.appends != 0 {
		t.Fatal("unavailable worker accepted new mail")
	}
	h.QueueEnabled = true
	staged := request("stage", part, 200)
	payload := fmt.Sprintf(`,"to":["Alice <alice@example.test>"],"subject":"test","body":"body","parts":[[%q]]`, staged["part_id"])
	before := time.Now()
	row := request("submit", payload, 200)
	sendAt, err := time.Parse(time.RFC3339Nano, row["send_at"].(string))
	if err != nil || sendAt.Before(before.Add(5*time.Second)) || row["status"] != "pending" || row["server_time"] == nil || !bytes.Contains(imap.raw[101], []byte("proof.txt")) {
		t.Fatalf("unexpected receipt %+v err=%v", row, err)
	}
	request("stage", part, 200)
	replay := request("submit", payload, 200)
	if replay["id"] != row["id"] || imap.appends != 1 {
		t.Fatal("submission replay duplicated draft")
	}
	request("submit", `,"to":["bob@example.test"],"subject":"changed"`, 409)
	if request("query", "", 200)["id"] != row["id"] || len(request("list", "", 200)["items"].([]any)) != 1 {
		t.Fatal("missing persisted delivery")
	}
	h.QueueEnabled = false
	if request("query", "", 200)["status"] != "pending" {
		t.Fatal("disabled replica disturbed live mail")
	}
	if request("cancel", "", 200)["cancelled"] != true {
		t.Fatal("undo was not confirmed")
	} //nolint:misspell // Protocol key.
	h.QueueEnabled = true
	smtp := &fakeSubmitter{}
	worker := mailboxschedule.Options{
		Pool: p, Secrets: box, Dialer: h.Dialer, Submitter: smtp, DelegatedAllowed: DelegatedMailAllowed,
		BeforeSend: func(ctx context.Context, owner mailbox.Session, msg *mailbox.Outgoing) (bool, bool) {
			status, _ := CheckCompose(ctx, policy, owner, "", msg, true)
			return status == 0, status >= 500
		},
	}
	// Restart the worker for each step. No browser timer or request context survives.
	step := func(wantErr error) {
		t.Helper()
		worked, err := mailboxschedule.NewWorker(worker).Step(ctx)
		if !worked || !errors.Is(err, wantErr) {
			t.Fatalf("step worked=%v err=%v want=%v", worked, err, wantErr)
		}
	}
	due := func() {
		t.Helper()
		exec("UPDATE mailbox_scheduled_sends SET next_attempt_at=now()-interval '1 second' WHERE mailbox_id=$1", mb)
	}
	due()
	if worked, err := mailboxschedule.NewWorker(worker).Step(ctx); worked || err != nil || smtp.calls != 0 {
		t.Fatal("undone draft was delivered", err)
	}
	const message = `,"to":["recipient@example.test"],"subject":"test","body":"body"`
	key = "fixture-delegated-0002"
	policy.reject = true
	request("submit", message, 400)
	request("query", "", 404)
	if imap.raw[102] == nil || smtp.calls != 0 {
		t.Fatal("preflight must retain the draft without delivery")
	}
	policy.reject = false
	policy.calls = 0
	request("submit", message, 200)
	if policy.calls != 1 || imap.appends != 2 {
		t.Fatal("retry did not reuse the original draft and repeat preflight")
	}
	due()
	checks := 0
	worker.DelegatedAllowed = func(c context.Context, p *db.Pool, id string, link, mb int64) (bool, error) {
		checks++
		if checks == 2 {
			return false, errors.New("authorization temporarily unavailable before SMTP")
		}
		return DelegatedMailAllowed(c, p, id, link, mb)
	}
	step(nil)
	if smtp.calls != 0 || policy.calls != 2 || id("SELECT count(*) FROM mailbox_scheduled_sends WHERE status='pending' AND sent_raw_secret=''") != 1 {
		t.Fatal("preparation failure froze the old policy")
	}
	policy.reject = true
	due()
	step(nil)
	failed := request("query", "", 200)
	if failed["status"] != "failed" || failed["last_error"] != "COMPOSE_HOOK_REJECTED" || policy.calls != 3 || imap.raw[102] == nil || smtp.calls != 0 || id("SELECT count(*) FROM workspace.notifications WHERE type_id='mail.schedule_failed' AND mailbox_id=$1", mb) != 1 {
		t.Fatalf("changed policy did not stop first delivery and notify: %+v calls=%d", failed, policy.calls)
	}
	worker.DelegatedAllowed = DelegatedMailAllowed
	key = "fixture-delegated-0003"
	policy.calls = 0
	policy.reject = false
	staged = request("stage", part, 200)
	request("submit", message+fmt.Sprintf(`,"bcc":["secret@delivery.test"],"parts":[[%q]]`, staged["part_id"]), 200)
	due()
	smtp.err = mailbox.ErrSubmitFailed
	step(nil)
	if smtp.calls != 1 || policy.calls != 2 || request("query", "", 200)["status"] != "pending" {
		t.Fatal("known rejection failed to retain retry")
	}
	smtp.err = nil
	due()
	step(mailbox.ErrSentCopyPending)
	if smtp.calls != 2 || policy.calls != 2 || bytes.Count(smtp.last.Raw, []byte("X-Compose-Check:")) != 1 || !bytes.Contains(smtp.last.Raw, []byte("X-Compose-Check: 2")) || imap.copies != 1 || imap.raw[103] == nil {
		t.Fatal("unexpected retry MIME or draft cleanup")
	}
	if len(smtp.last.Bcc) != 1 || smtp.last.Bcc[0] != "secret@delivery.test" || bytes.Contains(smtp.last.Raw, []byte("secret@delivery.test")) || !bytes.Contains(smtp.last.Raw, []byte("aGVsbG8=")) || smtp.last.Text != "body" {
		t.Fatal("retry lost a draft attachment, body, or Bcc envelope boundary")
	}
	due()
	step(nil)
	if request("query", "", 200)["sent_copy_state"] != "complete" || imap.copies != 1 || smtp.calls != 2 || imap.raw[103] != nil {
		t.Fatal("lost copy acknowledgment repeated SMTP or APPEND")
	}
	key = "fixture-delegated-0004"
	request("submit", message, 200)
	smtp.err = mailbox.ErrSubmitUncertain
	due()
	step(nil)
	due()
	if worked, err := mailboxschedule.NewWorker(worker).Step(ctx); worked || err != nil || smtp.calls != 3 || imap.raw[104] == nil || request("query", "", 200)["status"] != "uncertain" {
		t.Fatal("uncertain SMTP retried or removed draft", err)
	}
	key = "fixture-delegated-0005"
	request("submit", message, 200)
	policy.onCheck = func() { exec("UPDATE integration.plugin_account_links SET revoked_at=now() WHERE id=$1", link) }
	due()
	step(nil)
	if id("SELECT count(*) FROM mailbox_scheduled_sends WHERE last_error='MAILBOX_AUTHORIZATION_DENIED' AND status='failed'") != 1 || imap.raw[105] == nil || smtp.calls != 3 {
		t.Fatal("binding revoked while policy ran did not fence SMTP")
	}
	request("query", "", 403)
	exec("UPDATE integration.plugin_account_links SET revoked_at=NULL WHERE id=$1", link)
	key = "fixture-autosave-0001"
	request("draft_save", message, 403)
	exec("UPDATE integration.plugins SET approved_scopes=ARRAY['mail:send','mail:read'] WHERE id='telegram'")
	exec("UPDATE integration.mailbox_plugin_grants SET granted_scopes=ARRAY['mail:send','mail:read'] WHERE mailbox_id=$1", mb)
	exec("UPDATE integration.plugin_account_links SET delegated_scopes=ARRAY['mail:send','mail:read'] WHERE id=$1", link)
	policy.onCheck = nil
	firstDraft := request("draft_save", message, 200)
	if firstDraft["uid"] != float64(106) || firstDraft["draft_version"] == nil {
		t.Fatal("missing first draft or version")
	}
	if got := request("draft_save", message, 200); got["uid"] != firstDraft["uid"] {
		t.Fatal("replay appended a duplicate")
	}
	read := request("draft_get", `,"uid":106,"uid_validity":9`, 200)
	if read["body"] != "body" {
		t.Fatal("reading first draft failed")
	}
	key = "fixture-autosave-0002"
	change := fmt.Sprintf(`,"uid":106,"uid_validity":9,"draft_version":%q`, read["draft_version"])
	request("draft_save", message+`,"uid":106,"uid_validity":9`, 409)
	changed := request("draft_save", message+change, 200)
	if changed["uid"] != float64(107) || imap.raw[106] != nil {
		t.Fatal("replacement not durable")
	}
	key = "fixture-autosave-0003"
	request("draft_save", message+change, 409)
	if next := request("draft_get", `,"uid":106,"uid_validity":9,"latest":true`, 200); next["uid"] != changed["uid"] {
		t.Fatal("successor not found")
	}
	send := message + fmt.Sprintf(`,"draft_uid":107,"draft_uid_validity":9,"draft_version":%q`, changed["draft_version"])
	queuedDraft := request("submit", send, 200)
	if queuedDraft["draft_uid"] != float64(108) || imap.raw[107] != nil {
		t.Fatal("submission left prior draft")
	}
	request("draft_get", `,"uid":108,"uid_validity":9`, 409)
	request("cancel", "", 200)
	request("draft_get", `,"uid":108,"uid_validity":9`, 200)
	key = "fixture-autosave-0004"
	request("draft_save", `,"subject":"no recipients yet"`, 200)
}
