package handlers

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/mailbox"
)

func TestMailTransferDurableReplayAndUnknownPG(t *testing.T) {
	fixture := newNativeAIHTTPFixture(t)
	f := &managedFolderFixture{fakeIMAPClient: &fakeIMAPClient{folders: []mailbox.Folder{{Name: "INBOX"}, {Name: "Custom"}, {Name: "Trash", Flags: []string{`\Trash`}}}}}
	vault := mailbox.NewMemoryVault()
	vault.Put("token", "password") //nolint:staticcheck // test adapter seeding, Put exists for this
	h := &MailboxNativeHandler{Enabled: true, Pool: fixture.pool, Auth: fakeMailboxAuth{}, Sessions: &fakeMailboxSessions{}, Vault: vault, Dialer: &fakeDialer{wantAddress: fixture.principal.Address, client: f}}
	source, proof := "INBOX", ""
	request := func(action, key, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		// Recreate the router and handler wrapper for every retry.
		router := gin.New()
		router.Use(func(c *gin.Context) {
			c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: fixture.principal.TenantID, MailboxID: fixture.principal.MailboxID, Address: fixture.principal.Address})
			c.Set(middleware.ContextMailboxTokenHash, "token")
		})
		router.POST("/folders/:name/messages/copy", h.CopyMessages)
		router.POST("/folders/:name/messages/trash", h.TrashMessages)
		router.POST("/folders/:name/messages/restore", h.RestoreMessages)
		r := httptest.NewRequestWithContext(t.Context(), "POST", "/folders/"+source+"/messages/"+action, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Idempotency-Key", key)
		r.Header.Set(draftVersionHeader, proof)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s: %d %s", key, w.Code, w.Body.String())
		}
		return w
	}
	const body = `{"uids":[1],"uid_validity":9,"to":"Custom"}`
	first := request("copy", "copy-once-after-lost-http", body, 200)
	replay := request("copy", "copy-once-after-lost-http", body, 200)
	if first.Body.String() != replay.Body.String() || f.mutations != 1 {
		t.Fatal("COPY repeated after lost HTTP response")
	}
	request("copy", "copy-once-after-lost-http", `{"uids":[2],"uid_validity":9,"to":"Custom"}`, 409)
	f.transferError = true
	request("copy", "copy-unknown-acknowledgement", body, 202)
	f.transferError = false
	request("copy", "copy-unknown-acknowledgement", body, 409)
	if f.mutations != 2 {
		t.Fatal("uncertain COPY retried after restart")
	}
	stale := request("trash", "stale-generation-refused", `{"uids":[1],"uid_validity":8}`, 409)
	if !strings.Contains(stale.Body.String(), "DRAFT_CHANGED") || f.mutations != 2 {
		t.Fatal("stale generation changed mailbox")
	}

	h.Secrets = testDraftSecrets(t)
	source = "Drafts"
	f.folders = append(f.folders, mailbox.Folder{Name: source, Flags: []string{`\Drafts`}})
	const discard = `{"uids":[1],"uid_validity":9,"draft_edit":true}`
	request("trash", "discard-proof-missing", discard, 409)
	session := mailbox.Session{TenantID: fixture.principal.TenantID, MailboxID: fixture.principal.MailboxID}
	proof, _ = h.Secrets.EncryptString(draftVersionValue(session, source, 1, 9))
	f.folders[3].Flags = nil
	f.folders = append(f.folders, mailbox.Folder{Name: "Replacement", Flags: []string{`\Drafts`}})
	request("trash", "discard-former-folder", discard, 409)
	source = "Replacement"
	request("trash", "discard-other-folder", discard, 409)
	if f.mutations != 2 {
		t.Fatal("composer moved a draft without verifying its original folder and version")
	}
	source = "Drafts"
	f.folders = f.folders[:4]
	f.folders[3].Flags = []string{`\Drafts`}
	request("trash", "discard-verified-draft", discard, 200)
	request("trash", "discard-verified-draft", discard, 200)
	if f.mutations != 3 {
		t.Fatal("verified discard must move exactly one draft")
	}
}
