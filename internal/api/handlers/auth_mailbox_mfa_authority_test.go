package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/pquerna/otp/totp"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/store"
)

// mailboxMFAAuthorityStub is a bounded in-memory mailbox MFA authority used by
// the unit regressions below. It is the only source of mailbox MFA state in
// these tests: the users row deliberately stays stale, mirroring a webmail
// enrollment or rotation that has not been copied to public.users.
type mailboxMFAAuthorityStub struct {
	mu         sync.Mutex
	tenantID   int64
	mailboxID  int64
	address    string
	state      store.PlatformGetMailboxMFAStateRow
	lookupErr  error
	writeErr   error
	writeCalls int
}

func (s *mailboxMFAAuthorityStub) Lookup(_ context.Context, address string) (int64, int64, string, string, error) {
	if s.lookupErr != nil {
		return 0, 0, "", "", s.lookupErr
	}
	if !strings.EqualFold(address, s.address) {
		return 0, 0, "", "", pgx.ErrNoRows
	}
	return s.tenantID, s.mailboxID, s.address, "", nil
}

func (s *mailboxMFAAuthorityStub) MailboxMFAState(_ context.Context, _, _ int64) (store.PlatformGetMailboxMFAStateRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state, nil
}

func (s *mailboxMFAAuthorityStub) SetMailboxMFAState(_ context.Context, p store.PlatformSetMailboxMFAConfigParams) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.writeCalls++
	if s.writeErr != nil {
		return s.writeErr
	}
	if p.TenantID != s.tenantID || p.MailboxID != s.mailboxID || p.ExpectedCredentialVersion != s.state.CredentialVersion {
		return errMailboxMFAChanged
	}
	s.state.MfaEnabled = p.MfaEnabled
	s.state.MfaSecret = p.MfaSecret
	s.state.MfaRecoveryCodes = append([]byte(nil), p.MfaRecoveryCodes...)
	s.state.CredentialVersion++
	return nil
}

func mailboxMFAState(t *testing.T, mailboxID int64, enabled bool, secret string, recoveryHashes []string) store.PlatformGetMailboxMFAStateRow {
	t.Helper()
	raw := []byte("[]")
	if recoveryHashes != nil {
		var err error
		raw, err = json.Marshal(recoveryHashes)
		if err != nil {
			t.Fatal(err)
		}
	}
	return store.PlatformGetMailboxMFAStateRow{
		ID:                mailboxID,
		MfaEnabled:        enabled,
		MfaSecret:         pgtype.Text{String: secret, Valid: secret != ""},
		MfaRecoveryCodes:  raw,
		CredentialVersion: 1,
	}
}

func newMailboxAuthorityRouter(st *fakeAuthStore, h *AuthHandler) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	pub := r.Group("/api/v1/auth")
	pub.POST("/login", h.Login)
	pub.POST("/mfa/verify", h.MFAVerify)
	pub.GET("/me", h.Me)

	authed := r.Group("/api/v1")
	authed.Use(func(c *gin.Context) {
		c.Set(middleware.ContextUserID, st.currentUser)
		c.Set(middleware.ContextSession, store.Sessions{ID: "current", UserID: st.currentUser})
		c.Next()
	})
	authed.POST("/auth/mfa/setup", h.MFASetup)
	authed.POST("/auth/mfa/enable", h.MFAEnable)
	authed.POST("/auth/step-up", h.StepUp)
	return r
}

// X-9ba969b665: legacy /auth/login must honor the authoritative mailbox MFA
// state even when the derived users.mfa_enabled copy is false.
func TestLegacyLoginRequiresAuthoritativeMailboxMFA(t *testing.T) {
	resetMFAState()
	st := newFakeAuthStore()
	st.addUser(t, "mailboxmfa@example.com", false, "", nil)
	key, err := totp.Generate(totp.GenerateOpts{Issuer: "urMail", AccountName: "mailboxmfa@example.com"})
	if err != nil {
		t.Fatalf("generate totp key: %v", err)
	}
	mboxAuth := &mailboxMFAAuthorityStub{
		tenantID: 1, mailboxID: 77, address: "mailboxmfa@example.com",
		state: mailboxMFAState(t, 77, true, key.Secret(), nil),
	}
	h := NewAuthHandler(st)
	h.Secrets = authFixtureSecrets()
	h.Mailbox = &MailboxNativeHandler{Auth: mboxAuth}
	r := newMailboxAuthorityRouter(st, h)

	code, body := postJSON(t, r, "/api/v1/auth/login", `{"email":"mailboxmfa@example.com","password":"correct-horse"}`)
	if code != http.StatusOK || body["mfa_required"] != true {
		t.Fatalf("legacy login ignored mailbox MFA: status=%d body=%v", code, body)
	}
	if _, ok := body["token"]; ok {
		t.Fatal("no session token may be issued before the mailbox second factor")
	}
	if len(st.sessions) != 0 {
		t.Fatalf("no session row may be created before the mailbox second factor, got %d", len(st.sessions))
	}
	mfaToken, _ := body["mfa_token"].(string)
	if mfaToken == "" {
		t.Fatalf("expected a mailbox mfa_token, got %v", body)
	}
	code, body = postJSON(t, r, "/api/v1/auth/mfa/verify", `{"mfa_token":"`+mfaToken+`","code":"000000"}`)
	if code != http.StatusUnauthorized {
		t.Fatalf("invalid code status = %d body %v", code, body)
	}
	totpCode, err := totp.GenerateCode(key.Secret(), time.Now())
	if err != nil {
		t.Fatalf("generate totp code: %v", err)
	}
	code, body = postJSON(t, r, "/api/v1/auth/mfa/verify", `{"mfa_token":"`+mfaToken+`","code":"`+totpCode+`"}`)
	if code != http.StatusOK || body["token"] == "" {
		t.Fatalf("mailbox TOTP did not complete legacy login: status=%d body=%v", code, body)
	}
	if len(st.sessions) != 1 {
		t.Fatalf("expected 1 session after mailbox TOTP, got %d", len(st.sessions))
	}
}

// X-76dc28185f: a recovery code from before a mailbox MFA rotation must not be
// accepted from the stale users.mfa_recovery_codes copy.
func TestMFAVerifyRejectsStaleUserRecoveryCodeAfterMailboxRotation(t *testing.T) {
	resetMFAState()
	st := newFakeAuthStore()
	oldKey, err := totp.Generate(totp.GenerateOpts{Issuer: "urMail", AccountName: "rotated@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	newKey, err := totp.Generate(totp.GenerateOpts{Issuer: "urMail", AccountName: "rotated@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	oldHash := hashRecoveryCode("old-recovery-code")
	newHash := hashRecoveryCode("new-recovery-code")
	st.addUser(t, "rotated@example.com", true, oldKey.Secret(), []string{oldHash})
	mboxAuth := &mailboxMFAAuthorityStub{
		tenantID: 1, mailboxID: 88, address: "rotated@example.com",
		state: mailboxMFAState(t, 88, true, newKey.Secret(), []string{newHash}),
	}
	h := NewAuthHandler(st)
	h.Secrets = authFixtureSecrets()
	h.Mailbox = &MailboxNativeHandler{Auth: mboxAuth}
	r := newMailboxAuthorityRouter(st, h)

	_, body := postJSON(t, r, "/api/v1/auth/login", `{"email":"rotated@example.com","password":"correct-horse"}`)
	mfaToken, _ := body["mfa_token"].(string)
	if mfaToken == "" {
		t.Fatalf("login did not issue an MFA challenge: %v", body)
	}

	code, body := postJSON(t, r, "/api/v1/auth/mfa/verify", `{"mfa_token":"`+mfaToken+`","code":"old-recovery-code"}`)
	if code != http.StatusUnauthorized {
		t.Fatalf("pre-rotation user recovery code accepted after mailbox rotation: status=%d body=%v", code, body)
	}
	code, body = postJSON(t, r, "/api/v1/auth/mfa/verify", `{"mfa_token":"`+mfaToken+`","code":"new-recovery-code"}`)
	if code != http.StatusOK || body["token"] == "" {
		t.Fatalf("current mailbox recovery code rejected: status=%d body=%v", code, body)
	}
	mboxAuth.mu.Lock()
	remaining := string(mboxAuth.state.MfaRecoveryCodes)
	calls := mboxAuth.writeCalls
	mboxAuth.mu.Unlock()
	if calls == 0 || strings.Contains(remaining, newHash) {
		t.Fatalf("authoritative mailbox recovery code was not consumed: calls=%d remaining=%s", calls, remaining)
	}
}

// X-f4cc8bea0e: StepUp must not accept the password fallback while the bound
// mailbox has MFA enabled, even if users.mfa_enabled is still false.
func TestStepUpRequiresMailboxMFAWhenUserCopyIsStale(t *testing.T) {
	resetMFAState()
	stepUpAttempts = newLoginLimiter()
	st := newFakeAuthStore()
	uid := st.addUser(t, "stepupmfa@example.com", false, "", nil)
	st.currentUser = uid
	key, err := totp.Generate(totp.GenerateOpts{Issuer: "urMail", AccountName: "stepupmfa@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	mboxAuth := &mailboxMFAAuthorityStub{
		tenantID: 1, mailboxID: 99, address: "stepupmfa@example.com",
		state: mailboxMFAState(t, 99, true, key.Secret(), nil),
	}
	h := NewAuthHandler(st)
	h.Secrets = authFixtureSecrets()
	h.Mailbox = &MailboxNativeHandler{Auth: mboxAuth}
	r := newMailboxAuthorityRouter(st, h)

	code, body := postJSON(t, r, "/api/v1/auth/step-up", `{"password":"correct-horse"}`)
	if code != http.StatusBadRequest {
		t.Fatalf("password fallback satisfied step-up while mailbox MFA is enabled: status=%d body=%v", code, body)
	}
	code, body = postJSON(t, r, "/api/v1/auth/step-up", `{"password":"correct-horse","code":"000000"}`)
	if code != http.StatusUnauthorized {
		t.Fatalf("wrong code with password accepted: status=%d body=%v", code, body)
	}
	totpCode, err := totp.GenerateCode(key.Secret(), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	code, body = postJSON(t, r, "/api/v1/auth/step-up", `{"code":"`+totpCode+`"}`)
	if code != http.StatusOK || body["auth_method"] != "totp" || body["mfa_recommended"] == true {
		t.Fatalf("mailbox TOTP did not satisfy step-up: status=%d body=%v", code, body)
	}
	tok, _ := body["step_up_token"].(string)
	// The token is bound to the console session that requested it ("current"
	// in this fixture).
	if method, ok := ValidateStepUpToken(uid, "current", tok); !ok || method != "totp" {
		t.Fatalf("step-up token method=%q ok=%v", method, ok)
	}
	if _, ok := ValidateStepUpToken(uid, "", tok); ok {
		t.Fatal("step-up token accepted without its bound session")
	}
}

// X-1fb45c133a: webmail enrollment must not leave a panel session able to set
// its own user-side TOTP secret while mailbox MFA is already authoritative.
func TestMFASetupAndEnableRejectWhenMailboxMFAEnabled(t *testing.T) {
	resetMFAState()
	st := newFakeAuthStore()
	uid := st.addUser(t, "mfasetup@example.com", false, "", nil)
	st.currentUser = uid
	key, err := totp.Generate(totp.GenerateOpts{Issuer: "urMail", AccountName: "mfasetup@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	mboxAuth := &mailboxMFAAuthorityStub{
		tenantID: 1, mailboxID: 111, address: "mfasetup@example.com",
		state: mailboxMFAState(t, 111, true, key.Secret(), nil),
	}
	h := NewAuthHandler(st)
	h.Secrets = authFixtureSecrets()
	h.Mailbox = &MailboxNativeHandler{Auth: mboxAuth}
	r := newMailboxAuthorityRouter(st, h)

	code, body := postJSON(t, r, "/api/v1/auth/mfa/setup", `{}`)
	if code != http.StatusConflict {
		t.Fatalf("MFASetup overwrote an existing mailbox factor: status=%d body=%v", code, body)
	}
	if st.users[uid].MfaSecret.Valid {
		t.Fatal("MFASetup persisted a user-side secret while mailbox MFA is enabled")
	}

	pendingKey, err := totp.Generate(totp.GenerateOpts{Issuer: "urMail", AccountName: "mfasetup@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	st.users[uid].MfaSecret = pgtype.Text{String: pendingKey.Secret(), Valid: true}
	pendingCode, err := totp.GenerateCode(pendingKey.Secret(), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	code, body = postJSON(t, r, "/api/v1/auth/mfa/enable", `{"code":"`+pendingCode+`"}`)
	if code != http.StatusConflict {
		t.Fatalf("MFAEnable accepted a factor while mailbox MFA is enabled: status=%d body=%v", code, body)
	}
	if st.users[uid].MfaEnabled {
		t.Fatal("MFAEnable flipped users.mfa_enabled while mailbox MFA is authoritative")
	}
	mboxAuth.mu.Lock()
	defer mboxAuth.mu.Unlock()
	if mboxAuth.state.MfaSecret.String != key.Secret() || mboxAuth.writeCalls != 0 {
		t.Fatal("MFAEnable overwrote the authoritative mailbox MFA secret")
	}
}

// X-805e4ac3e6: /auth/me must not mint a master mailbox session from an
// unverified admin session while the bound mailbox has MFA enabled.
func TestAuthMeDoesNotIssueMailboxSessionWithoutMailboxMFA(t *testing.T) {
	resetMFAState()
	gin.SetMode(gin.TestMode)
	st := newFakeAuthStore()
	uid := st.addUser(t, "meida@example.com", false, "", nil)
	adminToken, session := authProxySession(t, st, uid)
	key, err := totp.Generate(totp.GenerateOpts{Issuer: "urMail", AccountName: "meida@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	mboxAuth := &mailboxMFAAuthorityStub{
		tenantID: 1, mailboxID: 77, address: "meida@example.com",
		state: mailboxMFAState(t, 77, true, key.Secret(), nil),
	}
	mboxSessions := &stubMeMailboxSessions{}
	adminStore := &stubUnifiedAdminStore{
		byUser: map[int64]*middleware.AdminAccess{
			uid: {UserID: uid, MailboxID: 77, RolePreset: rbac.PresetSuperAdmin, IsSuperAdmin: true, Permissions: rbac.AllPermissions(), DomainScope: rbac.DomainScopeAll},
		},
	}
	h := &AuthHandler{
		Store:      st,
		AdminStore: adminStore,
		Mailbox:    &MailboxNativeHandler{Auth: mboxAuth, Sessions: mboxSessions},
	}
	r := gin.New()
	r.GET("/api/v1/auth/me", h.Me)
	callMe := func() (int, map[string]any) {
		t.Helper()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/auth/me", nil)
		req.AddCookie(&http.Cookie{Name: middleware.AdminSessionCookieFallback, Value: adminToken})
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}

	code, body := callMe()
	if code != http.StatusOK {
		t.Fatalf("me status=%d body=%v", code, body)
	}
	if body["console_allowed"] != false || body["mfa_setup_required"] != false {
		t.Fatalf("mailbox-MFA state misreported: %v", body)
	}
	if mboxSessions.created != 0 {
		t.Fatalf("unverified admin session minted a master mailbox session: %d", mboxSessions.created)
	}

	session.MfaVerifiedAt = time.Now().Unix()
	st.sessions[session.ID] = session
	code, body = callMe()
	if code != http.StatusOK || body["console_allowed"] != true {
		t.Fatalf("verified admin session was refused: status=%d body=%v", code, body)
	}
	if mboxSessions.created != 1 {
		t.Fatalf("verified admin session did not mint the companion mailbox session: %d", mboxSessions.created)
	}
}

// X-39e6c816c4: the Grafana AuthProxy decision must require a console-MFA
// verified session when URMAIL_ENFORCE_CONSOLE_MFA is enabled.
func TestCheckAuthProxyRequiresConsoleMFAWhenEnforced(t *testing.T) {
	gin.SetMode(gin.TestMode)
	run := func(t *testing.T, enforced bool) (*fakeAuthStore, *AuthHandler, *gin.Engine, string, store.Sessions) {
		t.Helper()
		if enforced {
			t.Setenv("URMAIL_ENFORCE_CONSOLE_MFA", "true")
		} else {
			t.Setenv("URMAIL_ENFORCE_CONSOLE_MFA", "false")
		}
		f := newFakeAuthStore()
		adminID := f.addUser(t, "grafana-admin@example.test", false, "", nil)
		f.admins = map[int64]bool{adminID: true}
		token, session := authProxySession(t, f, adminID)
		h := NewAuthHandler(f)
		r := authProxyRouter(h)
		r.GET("/api/v1/auth/dashboard", h.DashboardAccess)
		doReq := func(path string) *httptest.ResponseRecorder {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
			req.AddCookie(&http.Cookie{Name: authProxyCookie, Value: token})
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			return w
		}
		w := doReq("/api/v1/auth/check")
		if enforced {
			if w.Code != http.StatusForbidden || w.Header().Get("X-WEBAUTH-ROLE") != "" || w.Header().Get("X-URMAIL-Mailbox") != "" {
				t.Fatalf("enforced proxy accepted an MFA-unverified session: status=%d role=%q", w.Code, w.Header().Get("X-WEBAUTH-ROLE"))
			}
			if w := doReq("/api/v1/auth/dashboard"); w.Code != http.StatusForbidden {
				t.Fatalf("enforced dashboard accepted an MFA-unverified session: status=%d", w.Code)
			}
			session.MfaVerifiedAt = time.Now().Unix()
			f.sessions[session.ID] = session
			w = doReq("/api/v1/auth/check")
			if w.Code != http.StatusOK || w.Header().Get("X-WEBAUTH-ROLE") != "Admin" || w.Header().Get("X-URMAIL-Mailbox") != "grafana-admin@example.test" {
				t.Fatalf("verified session denied: status=%d role=%q", w.Code, w.Header().Get("X-WEBAUTH-ROLE"))
			}
		} else if w.Code != http.StatusOK || w.Header().Get("X-WEBAUTH-ROLE") != "Admin" {
			t.Fatalf("unenforced proxy rejected a valid admin session: status=%d", w.Code)
		}
		return f, h, r, token, session
	}
	t.Run("enforced", func(t *testing.T) { run(t, true) })
	t.Run("disabled", func(t *testing.T) { run(t, false) })
}
