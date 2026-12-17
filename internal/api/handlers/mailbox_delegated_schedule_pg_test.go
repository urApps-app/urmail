package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/secrets"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/testdb"
)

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
	imap := &draftJournalIMAP{fakeIMAPClient: &fakeIMAPClient{message: &mailbox.Message{MessageSummary: mailbox.MessageSummary{UID: 101}}}, raw: map[uint32][]byte{}, next: 100}
	h := &PluginMailInternalHandler{PlatformPool: p, Secrets: box, Dialer: draftJournalDialer{client: imap}}
	r := gin.New()
	r.POST("/:id", h.SendQueue)
	request := func(action, extra string, status int) map[string]any {
		t.Helper()
		req := httptest.NewRequestWithContext(ctx, "POST", fmt.Sprintf("/%d", mb), strings.NewReader(fmt.Sprintf(`{"action":%q,"link_id":%d,"key":"fixture-delegated-0001"%s}`, action, link, extra)))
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
	if request("cancel", "", 200)["cancelled"] != true {
		t.Fatal("undo was not confirmed")
	} //nolint:misspell // Protocol key.
	exec("UPDATE integration.plugin_account_links SET revoked_at=now() WHERE id=$1", link)
	request("query", "", 403)
}
