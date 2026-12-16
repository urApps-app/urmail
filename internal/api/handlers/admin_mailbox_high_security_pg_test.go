package handlers

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/domain/panelpassword"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/store"
)

type adminLifecyclePG struct {
	t        *testing.T
	platform *db.Pool
	seq      atomic.Int64
}

func newAdminLifecyclePG(t *testing.T) *adminLifecyclePG {
	t.Helper()
	platform, _ := authIntegrationDatabase(t)
	return &adminLifecyclePG{t: t, platform: platform}
}

func (f *adminLifecyclePG) exec(query string, args ...any) {
	f.t.Helper()
	if _, err := f.platform.Exec(f.t.Context(), query, args...); err != nil {
		f.t.Fatalf("exec %s: %v", query, err)
	}
}

func (f *adminLifecyclePG) scalar(query string, args ...any) int64 {
	f.t.Helper()
	var value int64
	if err := f.platform.QueryRow(f.t.Context(), query, args...).Scan(&value); err != nil {
		f.t.Fatalf("query %s: %v", query, err)
	}
	return value
}

func (f *adminLifecyclePG) text(query string, args ...any) string {
	f.t.Helper()
	var value string
	if err := f.platform.QueryRow(f.t.Context(), query, args...).Scan(&value); err != nil {
		f.t.Fatalf("query %s: %v", query, err)
	}
	return value
}

func hex64(seed string) string {
	sum := sha256.Sum256([]byte(seed))
	return hex.EncodeToString(sum[:])
}

func (f *adminLifecyclePG) tenantDomain(prefix string) (tenantID, domainID int64, fqdn string) {
	f.t.Helper()
	n := f.seq.Add(1)
	slug := fmt.Sprintf("sec-%s-%d", prefix, n)
	brandID := f.scalar("INSERT INTO brands(slug,name) VALUES($1,$2) RETURNING id", slug, "Security "+prefix)
	tenantID = f.scalar("INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,$2,$3,'active') RETURNING id", brandID, "Security "+prefix, slug)
	fqdn = slug + ".test"
	domainID = f.scalar("INSERT INTO domains(tenant_id,fqdn,status,verified_at,verification_token) VALUES($1,$2,'active',now(),'proof') RETURNING id", tenantID, fqdn)
	return tenantID, domainID, fqdn
}

func (f *adminLifecyclePG) mkUser(email, passwordHash string) int64 {
	f.t.Helper()
	return f.scalar("INSERT INTO users(email,password_hash,status) VALUES($1,$2,'active') RETURNING id", email, passwordHash)
}

func (f *adminLifecyclePG) mkMailbox(tenantID, domainID int64, local, address, passwordHash string, userID int64) int64 {
	f.t.Helper()
	return f.scalar(`INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,quota_bytes,status,user_id)
		VALUES($1,$2,$3,$4,$5,1024,'active',$6) RETURNING id`, tenantID, domainID, local, address, passwordHash, userID)
}

func (f *adminLifecyclePG) boundAdmin(tenantID, domainID int64, local, mailboxHash, panelHash string, isSuper bool, perms []string, domainScope string) (int64, int64, string) {
	f.t.Helper()
	fqdn := f.text("SELECT fqdn FROM domains WHERE id=$1", domainID)
	address := local + "@" + fqdn
	userID := f.mkUser(address, panelHash)
	mailboxID := f.mkMailbox(tenantID, domainID, local, address, mailboxHash, userID)
	if perms == nil {
		perms = []string{}
	}
	f.exec(`INSERT INTO identity.admin_profiles(user_id,mailbox_id,role_preset,is_super_admin,permissions,domain_scope)
		VALUES($1,$2,'custom',$3,$4,$5)`, userID, mailboxID, isSuper, perms, domainScope)
	return userID, mailboxID, address
}

func (f *adminLifecyclePG) addPanelSession(userID, tenantID int64, label string) string {
	f.t.Helper()
	id := hex64(fmt.Sprintf("panel-session-%s-%d", label, f.seq.Add(1)))
	f.exec(`INSERT INTO sessions(id,user_id,tenant_id,csrf_token,expires_at,credential_version)
		SELECT $1,$2,$3,'csrf',now()+interval '1 hour',credential_version FROM users WHERE id=$2`, id, userID, tenantID)
	return id
}

func (f *adminLifecyclePG) addMailboxSession(tenantID, mailboxID int64, mailboxHash, label string) string {
	f.t.Helper()
	token := hex64(fmt.Sprintf("mailbox-session-%s-%d", label, f.seq.Add(1)))
	f.exec(`INSERT INTO mailbox_sessions(token_hash,tenant_id,mailbox_id,password_version,expires_at,imap_secret)
		VALUES($1,$2,$3,md5($4),now()+interval '1 hour','sealed-imap-secret')`, token, tenantID, mailboxID, mailboxHash)
	return token
}

func (f *adminLifecyclePG) addAPIKey(userID int64, label string) int64 {
	f.t.Helper()
	return f.scalar(`INSERT INTO identity.api_keys(tenant_id,created_by_user_id,name,prefix,key_hash,scope_level,scopes)
		VALUES(NULL,$1,$2,$3,$4,'platform','{}'::text[]) RETURNING id`,
		userID, "key-"+label, "urk_"+label+"_"+fmt.Sprint(f.seq.Add(1)), hex64("api-key-"+label))
}

func (f *adminLifecyclePG) addPAT(tenantID, mailboxID, userID int64, label string) int64 {
	f.t.Helper()
	return f.scalar(`INSERT INTO identity.personal_access_tokens(tenant_id,mailbox_id,user_id,name,prefix,token_hash,scopes)
		VALUES($1,$2,$3,$4,$5,$6,'{}'::text[]) RETURNING id`,
		tenantID, mailboxID, userID, "pat-"+label, "urp_"+label+"_"+fmt.Sprint(f.seq.Add(1)), hex64("pat-"+label))
}

func (f *adminLifecyclePG) addOAuthGrant(tenantID, mailboxID, userID int64, label string) (int64, string, string) {
	f.t.Helper()
	tokenID := f.scalar(`INSERT INTO identity.oauth_tokens(client_id,tenant_id,user_id,mailbox_id,access_token_hash,expires_at)
		VALUES($1,$2,$3,$4,$5,now()+interval '1 hour') RETURNING id`,
		"client-"+label, tenantID, userID, mailboxID, hex64(fmt.Sprintf("oauth-access-%s-%d", label, f.seq.Add(1))))
	codeHash := hex64(fmt.Sprintf("oauth-code-%s-%d", label, f.seq.Add(1)))
	f.exec(`INSERT INTO identity.oauth_authorization_codes(code_hash,client_id,tenant_id,mailbox_id,redirect_uri,code_challenge,expires_at)
		VALUES($1,$2,$3,$4,'https://client.invalid/cb',$5,now()+interval '10 minutes')`,
		codeHash, "client-"+label, tenantID, mailboxID, hex64(fmt.Sprintf("challenge-%s-%d", label, f.seq.Add(1))))
	deviceHash := hex64(fmt.Sprintf("oauth-device-%s-%d", label, f.seq.Add(1)))
	f.exec(`INSERT INTO identity.oauth_device_codes(device_code_hash,user_code,client_id,status,tenant_id,user_id,mailbox_id,expires_at)
		VALUES($1,$2,$3,'authorized',$4,$5,$6,now()+interval '10 minutes')`,
		deviceHash, "UC-"+label+"-"+fmt.Sprint(f.seq.Add(1)), "client-"+label, tenantID, userID, mailboxID)
	return tokenID, codeHash, deviceHash
}

func (f *adminLifecyclePG) assertOAuthRevoked(tokenID int64, codeHash, deviceHash string) {
	f.t.Helper()
	if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM identity.oauth_tokens WHERE id=$1", tokenID); got == "" {
		f.t.Fatal("OAuth access token was not revoked")
	}
	if got := f.text("SELECT COALESCE(consumed_at::text,'') FROM identity.oauth_authorization_codes WHERE code_hash=$1", codeHash); got == "" {
		f.t.Fatal("OAuth authorization code was not consumed")
	}
	if got := f.text("SELECT status FROM identity.oauth_device_codes WHERE device_code_hash=$1", deviceHash); got != "expired" {
		f.t.Fatalf("OAuth device code status=%q want expired", got)
	}
}

func (f *adminLifecyclePG) adminRouter(caller *middleware.AdminAccess) *gin.Engine {
	f.t.Helper()
	gin.SetMode(gin.TestMode)
	h := &AdminsHandler{Store: &pgAdminStore{pool: f.platform}, PlatformPool: f.platform, StepUpVerifier: allowTestStepUp}
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(middleware.ContextUserID, caller.UserID)
		c.Set(middleware.ContextAdminAccess, caller)
		c.Next()
	})
	r.POST("/admins", h.Create)
	r.PATCH("/admins/:id", h.Update)
	r.POST("/admins/:id/password", h.ResetPassword)
	r.POST("/admins/:id/reset-mfa", h.ResetMFA)
	r.POST("/admins/:id/revoke-sessions", h.RevokeSessions)
	r.DELETE("/admins/:id", h.Delete)
	return r
}

func (f *adminLifecyclePG) mailboxRouter(tenantID int64, caller *middleware.AdminAccess) *gin.Engine {
	f.t.Helper()
	gin.SetMode(gin.TestMode)
	h := &MailboxHandler{Store: store.New(f.platform.Pool), PlatformPool: f.platform}
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(middleware.ContextTenantID, tenantID)
		c.Set(middleware.ContextUserID, caller.UserID)
		c.Set(middleware.ContextAdminAccess, caller)
		c.Next()
	})
	r.POST("/mailboxes", h.Create)
	r.POST("/mailboxes/:id/password", h.UpdatePassword)
	r.PATCH("/mailboxes/:id", h.UpdateSettings)
	r.DELETE("/mailboxes/:id", h.Delete)
	r.POST("/mailboxes/batch", h.Batch)
	return r
}

func doLifecycleJSON(t *testing.T, r http.Handler, method, path, body, stepUp string) (int, string, map[string]any) {
	t.Helper()
	reader := bytes.NewReader(nil)
	if body != "" {
		reader = bytes.NewReader([]byte(body))
	}
	req := httptest.NewRequestWithContext(t.Context(), method, path, reader)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if stepUp != "" {
		req.Header.Set("X-UrMail-Step-Up", stepUp)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var decoded map[string]any
	if w.Body.Len() > 0 {
		_ = json.Unmarshal(w.Body.Bytes(), &decoded)
	}
	return w.Code, w.Body.String(), decoded
}

func lifecycleErrorCode(decoded map[string]any) string {
	if decoded == nil {
		return ""
	}
	errObj, _ := decoded["error"].(map[string]any)
	code, _ := errObj["code"].(string)
	return code
}

func superLifecycleCaller(userID int64) *middleware.AdminAccess {
	return &middleware.AdminAccess{UserID: userID, IsSuperAdmin: true, Permissions: rbac.AllPermissions(), DomainScope: rbac.DomainScopeAll}
}

func TestAdminAndMailboxHighSecurityFixesPG(t *testing.T) {
	f := newAdminLifecyclePG(t)

	t.Run("admin create enforces caller domain scope and tenant match", func(t *testing.T) {
		tenantA, domainA, fqdnA := f.tenantDomain("admin-create-a")
		tenantB, domainB, fqdnB := f.tenantDomain("admin-create-b")
		outMailbox := f.mkMailbox(tenantB, domainB, "victim", "victim@"+fqdnB, "initial-secret-hash", 0)
		callerID := f.mkUser("caller@"+fqdnA, "caller-panel-hash")

		caller := &middleware.AdminAccess{
			UserID:           callerID,
			Permissions:      []string{rbac.PermAdminsManage, rbac.PermDomainsRead, rbac.PermMailboxesRead},
			DomainScope:      rbac.DomainScopeSelected,
			AllowedDomainIDs: []int64{domainA},
		}
		r := f.adminRouter(caller)

		mailboxBody := fmt.Sprintf(`{"mailbox_id":%d,"password":"StrongPassw0rd!!","role_preset":"custom","permissions":["domains:read"],"domain_scope":"selected","allowed_domain_ids":[%d]}`, outMailbox, domainA)
		code, raw, decoded := doLifecycleJSON(t, r, http.MethodPost, "/admins", mailboxBody, "test-step-up")
		if code != http.StatusForbidden || lifecycleErrorCode(decoded) != "DOMAIN_OUT_OF_SCOPE" {
			t.Fatalf("out-of-scope mailbox_id create: got %d %s", code, raw)
		}
		if got := f.text("SELECT password_hash FROM mailboxes WHERE id=$1", outMailbox); got != "initial-secret-hash" {
			t.Fatalf("denied mailbox_id create changed password_hash to %q", got)
		}
		if got := f.scalar("SELECT user_id FROM mailboxes WHERE id=$1", outMailbox); got != 0 {
			t.Fatalf("denied mailbox_id create changed owner to %d", got)
		}
		if got := f.scalar("SELECT count(*) FROM identity.admin_profiles WHERE mailbox_id=$1", outMailbox); got != 0 {
			t.Fatalf("denied mailbox_id create created %d admin profile(s)", got)
		}

		email := "new-victim@" + fqdnB
		emailBody := fmt.Sprintf(`{"email":%q,"password":"StrongPassw0rd!!","role_preset":"custom","permissions":["domains:read"],"domain_scope":"selected","allowed_domain_ids":[%d]}`, email, domainA)
		code, raw, decoded = doLifecycleJSON(t, r, http.MethodPost, "/admins", emailBody, "test-step-up")
		if code != http.StatusForbidden || lifecycleErrorCode(decoded) != "DOMAIN_OUT_OF_SCOPE" {
			t.Fatalf("out-of-scope email create: got %d %s", code, raw)
		}
		if got := f.scalar("SELECT count(*) FROM users WHERE lower(email)=lower($1)", email); got != 0 {
			t.Fatalf("denied email create created %d user(s)", got)
		}
		if got := f.scalar("SELECT count(*) FROM mailboxes WHERE lower(address)=lower($1)", email); got != 0 {
			t.Fatalf("denied email create created %d mailbox(es)", got)
		}

		allowedMailbox := f.mkMailbox(tenantA, domainA, "allowed", "allowed@"+fqdnA, "initial-allowed-hash", 0)
		allowedBody := fmt.Sprintf(`{"mailbox_id":%d,"password":"StrongPassw0rd!!","role_preset":"custom","permissions":["domains:read"],"domain_scope":"selected","allowed_domain_ids":[%d]}`, allowedMailbox, domainA)
		code, raw, _ = doLifecycleJSON(t, r, http.MethodPost, "/admins", allowedBody, "test-step-up")
		if code != http.StatusCreated {
			t.Fatalf("in-scope mailbox_id create: got %d %s", code, raw)
		}
		if got := f.scalar("SELECT count(*) FROM identity.admin_profiles WHERE mailbox_id=$1", allowedMailbox); got != 1 {
			t.Fatalf("in-scope mailbox_id create did not bind a profile: %d", got)
		}
		if got := f.scalar("SELECT user_id FROM mailboxes WHERE id=$1", allowedMailbox); got == 0 {
			t.Fatal("in-scope mailbox_id create did not claim the mailbox owner")
		}

		allowedEmail := "allowed-email@" + fqdnA
		allowedEmailBody := fmt.Sprintf(`{"email":%q,"password":"StrongPassw0rd!!","role_preset":"custom","permissions":["domains:read"],"domain_scope":"selected","allowed_domain_ids":[%d]}`, allowedEmail, domainA)
		code, raw, _ = doLifecycleJSON(t, r, http.MethodPost, "/admins", allowedEmailBody, "test-step-up")
		if code != http.StatusCreated {
			t.Fatalf("in-scope email create: got %d %s", code, raw)
		}
		if got := f.scalar("SELECT count(*) FROM mailboxes WHERE lower(address)=lower($1)", allowedEmail); got != 1 {
			t.Fatalf("in-scope email create mailbox count = %d", got)
		}

		// The store transaction itself enforces the same predicate even when a
		// caller bypasses the HTTP pre-check.
		storeOut := f.mkMailbox(tenantB, domainB, "storeout", "storeout@"+fqdnB, "store-initial-hash", 0)
		pgStore := &pgAdminStore{pool: f.platform}
		_, err := pgStore.CreateAdmin(f.t.Context(), AdminCreateInput{
			MailboxID:              storeOut,
			PasswordHash:           "panel-hash",
			MailboxPasswordHash:    "mailbox-hash",
			RolePreset:             rbac.PresetCustom,
			Permissions:            []string{rbac.PermDomainsRead},
			DomainScope:            rbac.DomainScopeSelected,
			AllowedDomainIDs:       []int64{domainA},
			CallerDomainScope:      rbac.DomainScopeSelected,
			CallerAllowedDomainIDs: []int64{domainA},
		})
		if !errors.Is(err, errAdminDomainForbidden) {
			t.Fatalf("store CreateAdmin outside caller scope: got %v want errAdminDomainForbidden", err)
		}
		if got := f.text("SELECT password_hash FROM mailboxes WHERE id=$1", storeOut); got != "store-initial-hash" {
			t.Fatalf("store denied create changed password_hash to %q", got)
		}
		if got := f.scalar("SELECT user_id FROM mailboxes WHERE id=$1", storeOut); got != 0 {
			t.Fatalf("store denied create changed owner to %d", got)
		}
	})

	t.Run("admin disable/delete/revoke-sessions reach the bound mailbox", func(t *testing.T) {
		tenantID, domainID, _ := f.tenantDomain("admin-life")
		r := f.adminRouter(superLifecycleCaller(7000))

		setup := func(label string) (userID, mailboxID, apiKeyID, patID int64, address, mailboxHash, panelSession, mailboxToken string) {
			mailboxHash = "mbox-hash-" + label
			userID, mailboxID, address = f.boundAdmin(tenantID, domainID, label, mailboxHash, "panel-hash-"+label, false, []string{rbac.PermMailboxesRead}, rbac.DomainScopeAll)
			panelSession = f.addPanelSession(userID, tenantID, label)
			mailboxToken = f.addMailboxSession(tenantID, mailboxID, mailboxHash, label)
			apiKeyID = f.addAPIKey(userID, label)
			patID = f.addPAT(tenantID, mailboxID, userID, label)
			return
		}

		// Disable: mailbox becomes disabled and all derived sessions/keys die.
		userID, mailboxID, apiKeyID, patID, address, _, panelSession, mailboxToken := setup("disable")
		oauthTokenID, oauthCodeHash, oauthDeviceHash := f.addOAuthGrant(tenantID, mailboxID, userID, "admin-disable")
		code, raw, _ := doLifecycleJSON(t, r, http.MethodPatch, fmt.Sprintf("/admins/%d", userID), `{"status":"disabled"}`, "test-step-up")
		if code != http.StatusOK {
			t.Fatalf("disable admin: got %d %s", code, raw)
		}
		if got := f.text("SELECT status FROM users WHERE id=$1", userID); got != "disabled" {
			t.Fatalf("users.status=%q want disabled", got)
		}
		if got := f.text("SELECT status FROM mailboxes WHERE id=$1", mailboxID); got != "disabled" {
			t.Fatalf("bound mailbox status=%q want disabled", got)
		}
		if got := f.scalar("SELECT count(*) FROM sessions WHERE user_id=$1", userID); got != 0 {
			t.Fatalf("panel sessions survived disable: %d", got)
		}
		if got := f.scalar("SELECT count(*) FROM sessions WHERE id=$1", panelSession); got != 0 {
			t.Fatalf("specific panel session survived disable: %d", got)
		}
		if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM mailbox_sessions WHERE token_hash=$1", mailboxToken); got == "" {
			t.Fatal("mailbox session was not revoked on admin disable")
		}
		if got := f.text("SELECT imap_secret FROM mailbox_sessions WHERE token_hash=$1", mailboxToken); got != "" {
			t.Fatalf("mailbox session imap_secret was not cleared: %q", got)
		}
		if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM identity.api_keys WHERE id=$1", apiKeyID); got == "" {
			t.Fatal("admin API key was not revoked on disable")
		}
		if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM identity.personal_access_tokens WHERE id=$1", patID); got == "" {
			t.Fatal("mailbox PAT was not revoked on admin disable")
		}
		f.assertOAuthRevoked(oauthTokenID, oauthCodeHash, oauthDeviceHash)
		if _, lookupErr := store.New(f.platform.Pool).PlatformMailboxAuthLookup(f.t.Context(), address); !errors.Is(lookupErr, pgx.ErrNoRows) && !errors.Is(lookupErr, sql.ErrNoRows) {
			t.Fatalf("disabled admin's mailbox still accepts fresh auth lookups: %v", lookupErr)
		}

		// Re-enabling the administrator restores the bound mailbox account.
		code, raw, _ = doLifecycleJSON(t, r, http.MethodPatch, fmt.Sprintf("/admins/%d", userID), `{"status":"active"}`, "test-step-up")
		if code != http.StatusOK {
			t.Fatalf("re-enable admin: got %d %s", code, raw)
		}
		if got := f.text("SELECT status FROM users WHERE id=$1", userID); got != "active" {
			t.Fatalf("re-enabled users.status=%q", got)
		}
		if got := f.text("SELECT status FROM mailboxes WHERE id=$1", mailboxID); got != "active" {
			t.Fatalf("re-enabled bound mailbox status=%q", got)
		}

		// Delete: the bound mailbox is disabled and its sessions are revoked.
		delUser, delMailbox, delKey, delPAT, delAddress, _, _, delToken := setup("delete")
		code, raw, _ = doLifecycleJSON(t, r, http.MethodDelete, fmt.Sprintf("/admins/%d", delUser), "", "test-step-up")
		if code != http.StatusNoContent {
			t.Fatalf("delete admin: got %d %s", code, raw)
		}
		if got := f.scalar("SELECT count(*) FROM users WHERE id=$1", delUser); got != 0 {
			t.Fatalf("deleted administrator row survived: %d", got)
		}
		if got := f.scalar("SELECT count(*) FROM identity.admin_profiles WHERE user_id=$1", delUser); got != 0 {
			t.Fatalf("deleted administrator profile survived: %d", got)
		}
		if got := f.text("SELECT status FROM mailboxes WHERE id=$1", delMailbox); got != "disabled" {
			t.Fatalf("deleted admin's mailbox status=%q want disabled", got)
		}
		if got := f.scalar("SELECT count(*) FROM sessions WHERE user_id=$1", delUser); got != 0 {
			t.Fatalf("panel sessions survived delete: %d", got)
		}
		if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM mailbox_sessions WHERE token_hash=$1", delToken); got == "" {
			t.Fatal("mailbox session was not revoked on admin delete")
		}
		if got := f.text("SELECT imap_secret FROM mailbox_sessions WHERE token_hash=$1", delToken); got != "" {
			t.Fatalf("mailbox session imap_secret survived delete: %q", got)
		}
		if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM identity.api_keys WHERE id=$1", delKey); got == "" {
			t.Fatal("API key was not revoked on admin delete")
		}
		if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM identity.personal_access_tokens WHERE id=$1", delPAT); got == "" {
			t.Fatal("PAT was not revoked on admin delete")
		}
		if _, lookupErr := store.New(f.platform.Pool).PlatformMailboxAuthLookup(f.t.Context(), delAddress); !errors.Is(lookupErr, pgx.ErrNoRows) && !errors.Is(lookupErr, sql.ErrNoRows) {
			t.Fatalf("deleted admin's mailbox still accepts fresh auth lookups: %v", lookupErr)
		}

		// RevokeSessions signs out panel and mailbox sessions without disabling.
		revUser, revMailbox, _, _, _, _, _, revToken := setup("revoke")
		code, raw, _ = doLifecycleJSON(t, r, http.MethodPost, fmt.Sprintf("/admins/%d/revoke-sessions", revUser), "", "test-step-up")
		if code != http.StatusOK {
			t.Fatalf("revoke admin sessions: got %d %s", code, raw)
		}
		if got := f.scalar("SELECT count(*) FROM sessions WHERE user_id=$1", revUser); got != 0 {
			t.Fatalf("panel sessions survived revoke: %d", got)
		}
		if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM mailbox_sessions WHERE token_hash=$1", revToken); got == "" {
			t.Fatal("mailbox session was not revoked by revoke-sessions")
		}
		if got := f.text("SELECT imap_secret FROM mailbox_sessions WHERE token_hash=$1", revToken); got != "" {
			t.Fatalf("mailbox session imap_secret survived revoke-sessions: %q", got)
		}
		if got := f.text("SELECT status FROM mailboxes WHERE id=$1", revMailbox); got != "active" {
			t.Fatalf("revoke-sessions disabled the mailbox: %q", got)
		}
	})

	t.Run("mailbox password reset and disable require outranking bound admins", func(t *testing.T) {
		tenantID, domainID, _ := f.tenantDomain("mbox-outrank")
		targetUser, targetMailbox, targetAddress := f.boundAdmin(tenantID, domainID, "superbox", "initial-super-mailbox-hash", "initial-super-panel-hash", true, []string{}, rbac.DomainScopeAll)

		lower := &middleware.AdminAccess{UserID: 5001, Permissions: []string{rbac.PermMailboxesRead, rbac.PermMailboxesWrite}, DomainScope: rbac.DomainScopeAll}
		rLower := f.mailboxRouter(tenantID, lower)

		code, raw, _ := doLifecycleJSON(t, rLower, http.MethodPost, fmt.Sprintf("/mailboxes/%d/password", targetMailbox), `{"password":"AttackerPassw0rd!!"}`, "")
		if code != http.StatusForbidden {
			t.Fatalf("lower admin reset of super-admin mailbox: got %d %s", code, raw)
		}
		if got := f.text("SELECT password_hash FROM mailboxes WHERE id=$1", targetMailbox); got != "initial-super-mailbox-hash" {
			t.Fatalf("denied reset changed mailbox credential to %q", got)
		}
		if got := f.text("SELECT password_hash FROM users WHERE id=$1", targetUser); got != "initial-super-panel-hash" {
			t.Fatalf("denied reset changed admin credential to %q", got)
		}

		code, raw, _ = doLifecycleJSON(t, rLower, http.MethodPatch, fmt.Sprintf("/mailboxes/%d", targetMailbox), `{"status":"disabled"}`, "")
		if code != http.StatusForbidden {
			t.Fatalf("lower admin disable of super-admin mailbox: got %d %s", code, raw)
		}
		if got := f.text("SELECT status FROM mailboxes WHERE id=$1", targetMailbox); got != "active" {
			t.Fatalf("denied disable changed mailbox status to %q", got)
		}
		code, raw, _ = doLifecycleJSON(t, rLower, http.MethodDelete, fmt.Sprintf("/mailboxes/%d", targetMailbox), "", "")
		if code != http.StatusForbidden {
			t.Fatalf("lower admin delete of super-admin mailbox: got %d %s", code, raw)
		}
		if got := f.text("SELECT status FROM mailboxes WHERE id=$1", targetMailbox); got != "active" {
			t.Fatalf("denied delete changed mailbox status to %q", got)
		}
		for _, action := range []string{"disable", "delete"} {
			body := fmt.Sprintf(`{"action":%q,"ids":[%d]}`, action, targetMailbox)
			code, raw, _ = doLifecycleJSON(t, rLower, http.MethodPost, "/mailboxes/batch", body, "")
			if code != http.StatusForbidden {
				t.Fatalf("lower admin batch %s of super-admin mailbox: got %d %s", action, code, raw)
			}
			if got := f.text("SELECT status FROM mailboxes WHERE id=$1", targetMailbox); got != "active" {
				t.Fatalf("denied batch %s changed mailbox status to %q", action, got)
			}
		}

		// Equal peers cannot reset each other; a caller with a strict permission
		// superset can.
		midUser, midMailbox, _ := f.boundAdmin(tenantID, domainID, "midbox", "initial-mid-mailbox-hash", "initial-mid-panel-hash", false, []string{rbac.PermMailboxesRead}, rbac.DomainScopeAll)
		peer := &middleware.AdminAccess{UserID: 5002, Permissions: []string{rbac.PermMailboxesRead}, DomainScope: rbac.DomainScopeAll}
		code, raw, _ = doLifecycleJSON(t, f.mailboxRouter(tenantID, peer), http.MethodPost, fmt.Sprintf("/mailboxes/%d/password", midMailbox), `{"password":"PeerPassw0rd!!"}`, "")
		if code != http.StatusForbidden {
			t.Fatalf("peer reset of equal admin mailbox: got %d %s", code, raw)
		}
		if got := f.text("SELECT password_hash FROM mailboxes WHERE id=$1", midMailbox); got != "initial-mid-mailbox-hash" {
			t.Fatalf("peer reset changed mailbox credential to %q", got)
		}

		mid := &middleware.AdminAccess{UserID: 5003, Permissions: []string{rbac.PermMailboxesRead, rbac.PermMailboxesWrite}, DomainScope: rbac.DomainScopeAll}
		code, raw, _ = doLifecycleJSON(t, f.mailboxRouter(tenantID, mid), http.MethodPost, fmt.Sprintf("/mailboxes/%d/password", midMailbox), `{"password":"OutrankPassw0rd!!"}`, "")
		if code != http.StatusOK {
			t.Fatalf("outranking admin reset: got %d %s", code, raw)
		}
		if got := f.text("SELECT password_hash FROM users WHERE id=$1", midUser); !panelpassword.Verify("OutrankPassw0rd!!", got) {
			t.Fatal("outranking reset did not mirror the new credential to the bound admin")
		}

		// A super administrator may always reset a bound mailbox and it mirrors
		// to the bound super administrator's console credential.
		rSuper := f.mailboxRouter(tenantID, superLifecycleCaller(5004))
		code, raw, _ = doLifecycleJSON(t, rSuper, http.MethodPost, fmt.Sprintf("/mailboxes/%d/password", targetMailbox), `{"password":"SuperResetPassw0rd!!"}`, "")
		if code != http.StatusOK {
			t.Fatalf("super admin reset: got %d %s", code, raw)
		}
		if got := f.text("SELECT password_hash FROM mailboxes WHERE id=$1", targetMailbox); got == "initial-super-mailbox-hash" {
			t.Fatal("super admin reset did not change the mailbox credential")
		}
		if got := f.text("SELECT password_hash FROM users WHERE id=$1", targetUser); !panelpassword.Verify("SuperResetPassw0rd!!", got) {
			t.Fatalf("super admin reset did not mirror to the bound admin credential for %s", targetAddress)
		}
	})

	t.Run("mailbox disable/delete revokes bound admin panel sessions", func(t *testing.T) {
		tenantID, domainID, _ := f.tenantDomain("mbox-life")
		caller := superLifecycleCaller(6000)

		setup := func(label string) (userID, mailboxID, apiKeyID, patID int64, mailboxHash, panelSession, mailboxToken string) {
			mailboxHash = "mbox-life-hash-" + label
			userID, mailboxID, _ = f.boundAdmin(tenantID, domainID, label, mailboxHash, "panel-life-"+label, false, []string{rbac.PermMailboxesRead}, rbac.DomainScopeAll)
			panelSession = f.addPanelSession(userID, tenantID, label)
			mailboxToken = f.addMailboxSession(tenantID, mailboxID, mailboxHash, label)
			apiKeyID = f.addAPIKey(userID, label)
			patID = f.addPAT(tenantID, mailboxID, userID, label)
			return
		}
		assertRevoked := func(userID, mailboxID, apiKeyID, patID int64, mailboxToken string, beforeVersion int64, wantStatus string) {
			t.Helper()
			if got := f.text("SELECT status FROM mailboxes WHERE id=$1", mailboxID); got != wantStatus {
				t.Fatalf("mailbox status=%q want %q", got, wantStatus)
			}
			if got := f.scalar("SELECT count(*) FROM sessions WHERE user_id=$1", userID); got != 0 {
				t.Fatalf("bound admin panel sessions survived: %d", got)
			}
			if got := f.scalar("SELECT credential_version FROM users WHERE id=$1", userID); got <= beforeVersion {
				t.Fatalf("bound admin credential_version did not advance: %d -> %d", beforeVersion, got)
			}
			if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM mailbox_sessions WHERE token_hash=$1", mailboxToken); got == "" {
				t.Fatal("mailbox session was not revoked")
			}
			if got := f.text("SELECT imap_secret FROM mailbox_sessions WHERE token_hash=$1", mailboxToken); got != "" {
				t.Fatalf("mailbox session imap_secret was not cleared: %q", got)
			}
			if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM identity.api_keys WHERE id=$1", apiKeyID); got == "" {
				t.Fatal("bound admin API key was not revoked")
			}
			if got := f.text("SELECT COALESCE(revoked_at::text,'') FROM identity.personal_access_tokens WHERE id=$1", patID); got == "" {
				t.Fatal("mailbox PAT was not revoked")
			}
		}

		// Single PATCH disable.
		u, m, k, p, _, _, token := setup("settings")
		oauthTokenID, oauthCodeHash, oauthDeviceHash := f.addOAuthGrant(tenantID, m, u, "mailbox-settings")
		before := f.scalar("SELECT credential_version FROM users WHERE id=$1", u)
		code, raw, _ := doLifecycleJSON(t, f.mailboxRouter(tenantID, caller), http.MethodPatch, fmt.Sprintf("/mailboxes/%d", m), `{"status":"disabled"}`, "")
		if code != http.StatusOK {
			t.Fatalf("mailbox disable: got %d %s", code, raw)
		}
		assertRevoked(u, m, k, p, token, before, "disabled")
		f.assertOAuthRevoked(oauthTokenID, oauthCodeHash, oauthDeviceHash)

		// Single DELETE.
		u, m, k, p, _, _, token = setup("delete")
		before = f.scalar("SELECT credential_version FROM users WHERE id=$1", u)
		code, raw, _ = doLifecycleJSON(t, f.mailboxRouter(tenantID, caller), http.MethodDelete, fmt.Sprintf("/mailboxes/%d", m), "", "")
		if code != http.StatusOK {
			t.Fatalf("mailbox delete: got %d %s", code, raw)
		}
		assertRevoked(u, m, k, p, token, before, "deleted")

		// Batch disable.
		u, m, k, p, _, _, token = setup("batchdisable")
		before = f.scalar("SELECT credential_version FROM users WHERE id=$1", u)
		body := fmt.Sprintf(`{"action":"disable","ids":[%d]}`, m)
		code, raw, _ = doLifecycleJSON(t, f.mailboxRouter(tenantID, caller), http.MethodPost, "/mailboxes/batch", body, "")
		if code != http.StatusOK {
			t.Fatalf("batch mailbox disable: got %d %s", code, raw)
		}
		assertRevoked(u, m, k, p, token, before, "disabled")

		// Batch delete.
		u, m, k, p, _, _, token = setup("batchdelete")
		before = f.scalar("SELECT credential_version FROM users WHERE id=$1", u)
		body = fmt.Sprintf(`{"action":"delete","ids":[%d]}`, m)
		code, raw, _ = doLifecycleJSON(t, f.mailboxRouter(tenantID, caller), http.MethodPost, "/mailboxes/batch", body, "")
		if code != http.StatusOK {
			t.Fatalf("batch mailbox delete: got %d %s", code, raw)
		}
		assertRevoked(u, m, k, p, token, before, "deleted")
	})

	t.Run("mailbox create reserves an existing administrator email", func(t *testing.T) {
		tenantID, domainID, fqdn := f.tenantDomain("reserve")
		victimEmail := "victim@" + fqdn
		victimID := f.mkUser(victimEmail, "victim-panel-hash")
		f.exec(`INSERT INTO identity.admin_profiles(user_id,role_preset,is_super_admin,permissions,domain_scope)
			VALUES($1,'super_admin',true,'{}'::text[],'all')`, victimID)

		r := f.mailboxRouter(tenantID, superLifecycleCaller(4000))
		body := fmt.Sprintf(`{"domain_id":%d,"local_part":"victim","password":"ValidPassw0rd!!","display_name":"Victim"}`, domainID)
		code, raw, decoded := doLifecycleJSON(t, r, http.MethodPost, "/mailboxes", body, "")
		if code != http.StatusConflict || lifecycleErrorCode(decoded) != "MAILBOX_CONFLICT" {
			t.Fatalf("admin-email mailbox create: got %d %s", code, raw)
		}
		if got := f.scalar("SELECT count(*) FROM mailboxes WHERE lower(address)=lower($1)", victimEmail); got != 0 {
			t.Fatalf("reserved administrator email created %d mailbox(es)", got)
		}

		fresh := fmt.Sprintf(`{"domain_id":%d,"local_part":"freshuser","password":"ValidPassw0rd!!","display_name":"Fresh"}`, domainID)
		code, raw, _ = doLifecycleJSON(t, r, http.MethodPost, "/mailboxes", fresh, "")
		if code != http.StatusCreated {
			t.Fatalf("non-reserved mailbox create: got %d %s", code, raw)
		}
		if got := f.scalar("SELECT count(*) FROM mailboxes WHERE lower(address)=lower($1)", "freshuser@"+fqdn); got != 1 {
			t.Fatalf("fresh mailbox count = %d", got)
		}
	})
}
