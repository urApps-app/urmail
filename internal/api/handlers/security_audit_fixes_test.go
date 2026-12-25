package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/agentd"
	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/store"
)

func selectedDomainContext(t *testing.T, method, target, body string, perms []string, allowed []int64) (*gin.Context, *httptest.ResponseRecorder) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequestWithContext(t.Context(), method, target, bytes.NewReader([]byte(body)))
	if body != "" {
		c.Request.Header.Set("Content-Type", "application/json")
	}
	c.Set(middleware.ContextTenantID, int64(1))
	c.Set(middleware.ContextUserID, int64(42))
	c.Set(middleware.ContextRole, "admin")
	c.Set(middleware.ContextAdminAccess, &middleware.AdminAccess{
		UserID:           42,
		IsSuperAdmin:     false,
		DomainScope:      rbac.DomainScopeSelected,
		AllowedDomainIDs: allowed,
		Permissions:      perms,
	})
	return c, w
}

func TestSecurityAudit_P0_4_SelectedDomainRejectedOnSystemCertsAndCaddySites(t *testing.T) {
	certHandler := &SystemCertificateHandler{}
	caddyHandler := &CaddySitesHandler{}
	perms := []string{rbac.PermSystemRead, rbac.PermSystemManage}

	cases := []struct {
		name string
		call func(c *gin.Context)
	}{
		{"GetACMESettings", certHandler.GetACMESettings},
		{"UpdateACMESettings", certHandler.UpdateACMESettings},
		{"ListCertificates", certHandler.ListCertificates},
		{"DeleteCertificate", certHandler.DeleteCertificate},
		{"CaddySites.List", caddyHandler.List},
		{"CaddySites.Get", caddyHandler.Get},
		{"CaddySites.Create", caddyHandler.Create},
		{"CaddySites.Update", caddyHandler.Update},
		{"CaddySites.Delete", caddyHandler.Delete},
		{"CaddySites.Toggle", caddyHandler.Toggle},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, w := selectedDomainContext(t, http.MethodPost, "/api/v1/system/test", `{}`, perms, []int64{10})
			tc.call(c)
			if w.Code != http.StatusForbidden {
				t.Fatalf("%s for selected-domain admin = %d, want 403; body=%s", tc.name, w.Code, w.Body.String())
			}
		})
	}
}

func TestSecurityAudit_P1_6_DeliveryQueueRejectsForgedEnvelopeSender(t *testing.T) {
	platformDB := &consoleSearchDBTX{
		domains: []store.ListDomainsByTenantRow{
			{ID: 10, TenantID: 1, Fqdn: "allowed.test"},
			{ID: 20, TenantID: 1, Fqdn: "other.test"},
		},
	}
	forgedEntry := agentd.QueueEntry{
		QueueID:    "Q_SPOOF",
		Sender:     "spoof@allowed.test",
		Recipients: []agentd.QueueRecipient{{Address: "victim@other.test"}},
	}
	ctrl := &stubQueueController{
		snap: agentd.QueueSnapshot{Entries: []agentd.QueueEntry{forgedEntry}},
	}
	h := &DeliveryHandler{Queue: ctrl, Platform: store.New(platformDB), Stream: "node"}

	// 1. filterQueueByDomainScope must NOT include forged-sender entry when unauthenticated.
	c, _ := selectedDomainContext(t, http.MethodGet, "/api/v1/mail/queue", "", []string{rbac.PermDeliveryRead}, []int64{10})
	visible := filterQueueByDomainScope(c, store.New(platformDB), 1, "node", []agentd.QueueEntry{forgedEntry})
	if len(visible) != 0 {
		t.Fatalf("forged envelope sender bypassed filterQueueByDomainScope: %+v", visible)
	}

	// 2. FlushQueue must reject forged-sender queue entry for selected-domain admin.
	cFlush, wFlush := selectedDomainContext(t, http.MethodPost, "/api/v1/mail/queue/flush", `{"queue_id":"Q_SPOOF"}`, []string{rbac.PermDeliveryManage}, []int64{10})
	h.FlushQueue(cFlush)
	if wFlush.Code != http.StatusForbidden {
		t.Fatalf("FlushQueue on forged-sender entry = %d, want 403; body=%s", wFlush.Code, wFlush.Body.String())
	}
	if len(ctrl.flushedIDs) != 0 {
		t.Fatalf("FlushQueue reached controller for forged entry: %v", ctrl.flushedIDs)
	}
}

func TestSecurityAudit_P1_6_PlatformDNSCredentialsAndSupportDiagnosticsRejectSelectedDomain(t *testing.T) {
	dnsHandler := &PlatformDNSCredentialHandler{}

	// Selected-domain admin with system:manage MUST still be rejected on Save and List.
	cList, wList := selectedDomainContext(t, http.MethodGet, "/api/v1/dns/credentials", "", []string{rbac.PermDomainsRead, rbac.PermSystemManage}, []int64{10})
	dnsHandler.List(cList)
	if wList.Code != http.StatusForbidden {
		t.Fatalf("PlatformDNSCredentialHandler.List for selected-domain admin = %d, want 403", wList.Code)
	}

	cSave, wSave := selectedDomainContext(t, http.MethodPost, "/api/v1/dns/credentials", `{"name":"cf","provider":"cloudflare"}`, []string{rbac.PermDomainsWrite, rbac.PermSystemManage}, []int64{10})
	dnsHandler.Save(cSave)
	if wSave.Code != http.StatusForbidden {
		t.Fatalf("PlatformDNSCredentialHandler.Save for selected-domain admin with system:manage = %d, want 403", wSave.Code)
	}

	// SupportHandler.Diagnostics rejects selected-domain admin.
	supHandler := &SupportHandler{DiagnosticKey: []byte("01234567890123456789012345678901")}
	cDiag, wDiag := selectedDomainContext(t, http.MethodPost, "/api/v1/support/diagnostics", `{"consent":true}`, []string{rbac.PermSystemRead}, []int64{10})
	supHandler.Diagnostics(cDiag)
	if wDiag.Code != http.StatusForbidden {
		t.Fatalf("SupportHandler.Diagnostics for selected-domain admin = %d, want 403", wDiag.Code)
	}
}

func TestSecurityAudit_P1_6_AliasSenderLoginsFilteredByDomainScope(t *testing.T) {
	c, _ := selectedDomainContext(t, http.MethodPost, "/api/v1/aliases", "", []string{rbac.PermAliasesWrite}, []int64{10})
	mailboxes := []store.ListMailboxesByTenantRow{
		{ID: 1, DomainID: 10, Address: "alice@allowed.test", Status: "active", SendEnabled: true},
		{ID: 2, DomainID: 20, Address: "bob@other.test", Status: "active", SendEnabled: true},
	}
	scoped := filterMailboxesInDomainScope(c, mailboxes)
	if _, ok := validateTenantSenderLogins("alias", []string{"bob@other.test"}, scoped); ok {
		t.Fatal("out-of-scope mailbox unexpectedly accepted as alias sender_login")
	}
	if got, ok := validateTenantSenderLogins("alias", []string{"alice@allowed.test"}, scoped); !ok || len(got) != 1 || got[0] != "alice@allowed.test" {
		t.Fatalf("in-scope mailbox rejected as alias sender_login: got=%v ok=%v", got, ok)
	}
}

func TestSecurityAudit_P1_6_ConsoleOverviewAndPreflightScopeAndRBACGating(t *testing.T) {
	db := &consoleSearchDBTX{
		domains: []store.ListDomainsByTenantRow{
			{ID: 10, TenantID: 1, Fqdn: "allowed.test", Status: "active", ProvisioningState: "ready"},
			{ID: 20, TenantID: 1, Fqdn: "other.test", Status: "active", ProvisioningState: "ready"},
		},
		mailboxes: []store.Mailboxes{
			{ID: 1, TenantID: 1, DomainID: 10, LocalPart: "a", Address: "a@allowed.test", Status: "active"},
			{ID: 2, TenantID: 1, DomainID: 20, LocalPart: "b", Address: "b@other.test", Status: "active"},
			{ID: 3, TenantID: 1, DomainID: 20, LocalPart: "c", Address: "c@other.test", Status: "active"},
		},
	}
	q := store.New(db)

	// 1. ConsoleHandler.Overview: caller without domains:read/mailboxes:read gets 0 asset counts,
	// and selected-domain admin with system:read does NOT receive tenant-wide certificates.
	ch := &ConsoleHandler{Store: q}
	c, w := selectedDomainContext(t, http.MethodGet, "/api/v1/console/overview", "", []string{rbac.PermSystemRead}, []int64{10})
	ch.Overview(c)
	if w.Code != http.StatusOK {
		t.Fatalf("Overview status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	var overview struct {
		Assets struct {
			DomainsTotal   int64 `json:"domains_total"`
			MailboxesTotal int64 `json:"mailboxes_total"`
		} `json:"assets"`
		Health map[string]any `json:"health"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &overview); err != nil {
		t.Fatalf("unmarshal overview: %v", err)
	}
	if overview.Assets.DomainsTotal != 0 || overview.Assets.MailboxesTotal != 0 {
		t.Fatalf("Overview leaked asset counts without RBAC read perms: %+v", overview.Assets)
	}
	if _, hasCerts := overview.Health["certificates"]; hasCerts {
		t.Fatalf("Overview leaked tenant-wide certificates to selected-domain admin: %+v", overview.Health)
	}

	// 2. DeploymentPreflightHandler.Get counts only in-scope domains and mailboxes.
	ph := &DeploymentPreflightHandler{Store: q}
	cp, wp := selectedDomainContext(t, http.MethodGet, "/api/v1/deployment/preflight", "", []string{rbac.PermDomainsRead}, []int64{10})
	ph.Get(cp)
	if wp.Code != http.StatusOK {
		t.Fatalf("Preflight status = %d, want 200; body=%s", wp.Code, wp.Body.String())
	}
	var preflight struct {
		DomainsTotal   int64 `json:"domains_total"`
		DomainsReady   int64 `json:"domains_ready"`
		MailboxesTotal int64 `json:"mailboxes_total"`
	}
	if err := json.Unmarshal(wp.Body.Bytes(), &preflight); err != nil {
		t.Fatalf("unmarshal preflight: %v", err)
	}
	if preflight.DomainsTotal != 1 || preflight.DomainsReady != 1 || preflight.MailboxesTotal != 1 {
		t.Fatalf("Preflight leaked out-of-scope domain/mailbox counts: %+v", preflight)
	}
}
