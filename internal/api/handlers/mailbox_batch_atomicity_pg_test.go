package handlers

import (
	"fmt"
	"testing"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/store"
)

func TestMailboxBatchCredentialAtomicityPG(t *testing.T) {
	platform, app := authIntegrationDatabase(t)
	f := &adminLifecyclePG{t: t, platform: platform}
	tenant, a, domain := f.tenantDomain("qa")
	b := f.scalar("INSERT INTO domains(tenant_id,fqdn,status,verified_at,verification_token) VALUES($1,'b.test','active',now(),'proof') RETURNING id", tenant)
	actor, _, _ := f.boundAdmin(tenant, a, "manager", "qa", "qa", false, []string{rbac.PermMailboxesRead, rbac.PermMailboxesWrite}, rbac.DomainScopeSelected)
	f.exec("INSERT INTO identity.admin_domain_scopes(user_id,domain_id) VALUES($1,$2)", actor, a)
	other := f.mkUser("excluded@b.test", "qa")
	excluded := f.mkMailbox(tenant, b, "excluded", "excluded@b.test", "qa", other)
	caller := &middleware.AdminAccess{UserID: actor, Permissions: []string{rbac.PermMailboxesRead, rbac.PermMailboxesWrite}, DomainScope: rbac.DomainScopeSelected, AllowedDomainIDs: []int64{a}}
	for _, session := range []bool{true, false} {
		for i, s := range []struct {
			act   string
			order int
		}{{"disable", 0}, {"disable", 1}, {"disable", 2}, {"delete", 0}, {"delete", 1}, {"delete", 2}, {"set_quota", 1}, {"disable", 3}} {
			label := fmt.Sprintf("m%d-%t", i, session)
			uid := f.mkUser(label+"@"+domain, "qa")
			mb := f.mkMailbox(tenant, a, label, label+"@"+domain, "qa", uid)
			if session {
				f.addMailboxSession(tenant, mb, "qa", label)
			}
			f.addPAT(tenant, mb, uid, label)
			f.addAPIKey(uid, label)
			f.addOAuthGrant(tenant, mb, uid, label)
			v := &stubVault{}
			h := &MailboxHandler{Store: store.New(platform.Pool), PlatformPool: platform, Vault: v}
			r := gin.New()
			r.Use(func(c *gin.Context) {
				c.Set(middleware.ContextTenantID, tenant)
				c.Set(middleware.ContextUserID, actor)
				c.Set(middleware.ContextAdminAccess, caller)
				c.Next()
			})
			r.Use(middleware.RequireTenantTx(app, zap.NewNop()))
			r.POST("/mailboxes/batch", middleware.RequirePermission(rbac.PermMailboxesWrite), h.Batch)
			ids := []string{fmt.Sprint(excluded, ",", mb), fmt.Sprint(mb, ",", excluded), fmt.Sprint(mb), fmt.Sprint(mb)}[s.order]

			if s.order == 3 {
				// The session still carries the old grant when access is withdrawn.
				f.exec("DELETE FROM identity.admin_domain_scopes WHERE user_id=$1", actor)
			}
			code, raw, _ := doLifecycleJSON(t, r, "POST", "/mailboxes/batch", fmt.Sprintf(`{"ids":[%s],"action":"%s","quota_bytes":999}`, ids, s.act), "")
			if s.order == 3 {
				f.exec("INSERT INTO identity.admin_domain_scopes(user_id,domain_id) VALUES($1,$2)", actor, a)
			}
			wantCode, wantStatus, wantRevoked := 403, "active", int64(0)
			if s.order == 2 {
				wantCode, wantStatus, wantRevoked = 200, s.act+"d", 1
			}
			if code != wantCode || f.text("SELECT status FROM mailboxes WHERE id=$1", mb) != wantStatus || f.scalar("SELECT quota_bytes FROM mailboxes WHERE id=$1", mb) != 1024 {
				t.Fatalf("session=%t action=%s order=%d status=%d response=%s", session, s.act, s.order, code, raw)
			}
			checks := []int64{
				f.scalar("SELECT count(*) FROM identity.personal_access_tokens WHERE mailbox_id=$1 AND revoked_at IS NOT NULL", mb),
				f.scalar("SELECT count(*) FROM identity.api_keys WHERE created_by_user_id=$1 AND revoked_at IS NOT NULL", uid),
				f.scalar("SELECT count(*) FROM identity.oauth_tokens WHERE mailbox_id=$1 AND revoked_at IS NOT NULL", mb),
				int64(len(v.deleted)),
			}
			if session {
				checks = append(checks, f.scalar("SELECT count(*) FROM mailbox_sessions WHERE mailbox_id=$1 AND revoked_at IS NOT NULL", mb))
			}
			for _, got := range checks {
				if got != wantRevoked {
					t.Fatalf("session=%t action=%s order=%d want revoked=%d, counts=%v", session, s.act, s.order, wantRevoked, checks)
				}
			}
		}
	}
}
