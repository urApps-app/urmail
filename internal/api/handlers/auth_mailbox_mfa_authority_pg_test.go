package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/pquerna/otp/totp"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/store"
	"github.com/bushixiucai/urmail/internal/timeutil"
)

func mailboxAuthorityPGLogin(t *testing.T, h *AuthHandler, email, password string) (int, map[string]any) {
	t.Helper()
	raw, err := json.Marshal(map[string]string{"email": email, "password": password})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/auth/login", strings.NewReader(string(raw)))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	router := gin.New()
	router.POST("/auth/login", h.Login)
	router.ServeHTTP(w, req)
	var body map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	return w.Code, body
}

func mailboxAuthorityPGVerify(t *testing.T, h *AuthHandler, token, code string) (int, map[string]any) {
	t.Helper()
	raw, err := json.Marshal(map[string]string{"mfa_token": token, "code": code})
	if err != nil {
		t.Fatal(err)
	}
	router := gin.New()
	router.POST("/auth/mfa/verify", h.MFAVerify)
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/auth/mfa/verify", strings.NewReader(string(raw)))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	var body map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	return w.Code, body
}

// X-9ba969b665 and X-76dc28185f end to end on PostgreSQL:
//   - a stale users.mfa_enabled=false copy cannot skip the mailbox MFA challenge;
//   - after a mailbox MFA rotation the stale users recovery code is rejected
//     and the current mailbox recovery code is consumed from mailbox state.
func TestLegacyLoginAndMFAVerifyUseMailboxMFAAsAuthoritativePG(t *testing.T) {
	resetMFAState()
	f := newMailboxPrimaryFixture(t)
	userID, mailboxID, address := f.admin(t, "mfaauthority", true, true)
	ctx := t.Context()
	box := authFixtureSecrets()
	q := store.New(f.pool.Pool)
	principal := StoreMailboxNative{Q: q}
	native := &MailboxNativeHandler{
		Enabled:  true,
		Auth:     principal,
		Sessions: principal,
		Vault:    mailbox.NewMemoryVault(),
		Pool:     f.pool,
		Secrets:  box,
	}
	f.handler.Secrets = box
	f.handler.AdminStore = middleware.NewPGAdminAccessStore(f.pool)
	f.handler.Mailbox = native

	seal := func(secret string) string {
		t.Helper()
		enc, err := box.EncryptString(secret)
		if err != nil {
			t.Fatal(err)
		}
		return enc
	}
	seedMailbox := func(secret string, hashes []string) {
		t.Helper()
		if hashes == nil {
			hashes = []string{}
		}
		raw, err := json.Marshal(hashes)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.pool.Exec(ctx,
			`UPDATE mailboxes SET mfa_enabled=true, mfa_secret=$2, mfa_recovery_codes=$3::jsonb WHERE id=$1`,
			mailboxID, seal(secret), raw); err != nil {
			t.Fatal(err)
		}
	}
	seedUsers := func(enabled bool, secret string, hashes []string) {
		t.Helper()
		if hashes == nil {
			hashes = []string{}
		}
		raw, err := json.Marshal(hashes)
		if err != nil {
			t.Fatal(err)
		}
		var stored any
		if secret != "" {
			stored = seal(secret)
		}
		if _, err := f.pool.Exec(ctx,
			`UPDATE users SET mfa_enabled=$2, mfa_secret=$3, mfa_recovery_codes=$4::jsonb WHERE id=$1`,
			userID, enabled, stored, raw); err != nil {
			t.Fatal(err)
		}
	}
	countSessions := func() int {
		t.Helper()
		var n int
		if err := f.pool.QueryRow(ctx, "SELECT count(*) FROM sessions WHERE user_id=$1", userID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	firstKey, err := totp.Generate(totp.GenerateOpts{Issuer: "urMail", AccountName: address})
	if err != nil {
		t.Fatal(err)
	}
	seedMailbox(firstKey.Secret(), nil)
	// Simulate the pre-mirror state: mailboxes.mfa_enabled is authoritative and
	// the derived users row still says MFA is off.
	seedUsers(false, "", nil)

	status, body := mailboxAuthorityPGLogin(t, f.handler, address, f.mailboxPW)
	if status != http.StatusOK || body["mfa_required"] != true {
		t.Fatalf("stale users row skipped mailbox MFA on legacy login: status=%d body=%v", status, body)
	}
	if _, hasToken := body["token"]; hasToken {
		t.Fatalf("legacy login issued a session before mailbox MFA: %v", body)
	}
	if n := countSessions(); n != 0 {
		t.Fatalf("legacy login created %d sessions before mailbox MFA", n)
	}
	mfaToken, _ := body["mfa_token"].(string)
	if mfaToken == "" {
		t.Fatalf("missing mailbox mfa_token: %v", body)
	}
	code, err := totp.GenerateCode(firstKey.Secret(), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	status, body = mailboxAuthorityPGVerify(t, f.handler, mfaToken, code)
	if status != http.StatusOK || body["token"] == "" {
		t.Fatalf("mailbox TOTP did not complete the legacy login: status=%d body=%v", status, body)
	}
	if n := countSessions(); n != 1 {
		t.Fatalf("sessions after mailbox TOTP = %d, want 1", n)
	}
	var mailboxSessions int
	if err := f.pool.QueryRow(ctx, "SELECT count(*) FROM mailbox_sessions WHERE mailbox_id=$1", mailboxID).Scan(&mailboxSessions); err != nil {
		t.Fatal(err)
	}
	if mailboxSessions != 1 {
		t.Fatalf("mailbox_sessions after mailbox TOTP = %d, want 1", mailboxSessions)
	}

	// Rotate the mailbox factor while leaving the old users recovery code in
	// place: this is the stale-generation state from the audit finding.
	oldKey, err := totp.Generate(totp.GenerateOpts{Issuer: "urMail", AccountName: address})
	if err != nil {
		t.Fatal(err)
	}
	newKey, err := totp.Generate(totp.GenerateOpts{Issuer: "urMail", AccountName: address})
	if err != nil {
		t.Fatal(err)
	}
	oldRecovery := "pre-rotation-recovery"
	newRecovery := "current-mailbox-recovery"
	oldHash := hashRecoveryCode(oldRecovery)
	newHash := hashRecoveryCode(newRecovery)
	seedUsers(true, oldKey.Secret(), []string{oldHash})
	seedMailbox(newKey.Secret(), []string{newHash})

	status, body = mailboxAuthorityPGLogin(t, f.handler, address, f.mailboxPW)
	if status != http.StatusOK || body["mfa_required"] != true {
		t.Fatalf("post-rotation login did not require MFA: status=%d body=%v", status, body)
	}
	rotatedToken, _ := body["mfa_token"].(string)
	if rotatedToken == "" {
		t.Fatalf("missing post-rotation mfa_token: %v", body)
	}
	if status, body = mailboxAuthorityPGVerify(t, f.handler, rotatedToken, oldRecovery); status != http.StatusUnauthorized {
		t.Fatalf("stale users recovery code accepted after mailbox rotation: status=%d body=%v", status, body)
	}
	if status, body = mailboxAuthorityPGVerify(t, f.handler, rotatedToken, newRecovery); status != http.StatusOK || body["token"] == "" {
		t.Fatalf("current mailbox recovery code rejected: status=%d body=%v", status, body)
	}
	var mboxCodes, userCodes, mboxSecret, userSecret string
	if err := f.pool.QueryRow(ctx, "SELECT mfa_recovery_codes::text, mfa_secret FROM mailboxes WHERE id=$1", mailboxID).Scan(&mboxCodes, &mboxSecret); err != nil {
		t.Fatal(err)
	}
	if err := f.pool.QueryRow(ctx, "SELECT mfa_recovery_codes::text, mfa_secret FROM users WHERE id=$1", userID).Scan(&userCodes, &userSecret); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(mboxCodes, newHash) {
		t.Fatalf("mailbox recovery code was not consumed: %s", mboxCodes)
	}
	if mboxSecret != userSecret || mboxCodes != userCodes {
		t.Fatalf("mailbox MFA rotation was not mirrored to users: mailbox secret/codes differ")
	}
	if n := countSessions(); n < 2 {
		t.Fatalf("post-rotation recovery login created no session: %d", n)
	}
}

// X-1fb45c133a on PostgreSQL: webmail MFA enrollment must copy the state to
// the bound users row so the 0080 trigger invalidates existing panel sessions.
func TestWebmailMFAEnrollmentRevokesBoundAdminPanelSessionsPG(t *testing.T) {
	resetMFAState()
	f := newMailboxPrimaryFixture(t)
	userID, mailboxID, address := f.admin(t, "webmailmfa", true, true)
	ctx := t.Context()
	box := authFixtureSecrets()
	q := store.New(f.pool.Pool)
	principal := StoreMailboxNative{Q: q}
	native := &MailboxNativeHandler{
		Enabled:  true,
		Auth:     principal,
		Sessions: principal,
		Vault:    mailbox.NewMemoryVault(),
		Pool:     f.pool,
		Secrets:  box,
	}

	createPanelSession := func(rawToken string) string {
		t.Helper()
		u, err := q.GetUserByID(ctx, userID)
		if err != nil {
			t.Fatal(err)
		}
		sessionID := middleware.HashSessionToken(rawToken)
		if _, err := q.CreateSession(ctx, store.CreateSessionParams{
			ID:              sessionID,
			UserID:          userID,
			ExpectedHash:    u.PasswordHash,
			ExpectedVersion: u.CredentialVersion,
			CsrfToken:       "csrf",
			ExpiresAt:       timeutil.Micro(time.Now().Add(time.Hour)),
		}); err != nil {
			t.Fatalf("create panel session: %v", err)
		}
		return sessionID
	}
	var versionBefore int64
	if err := f.pool.QueryRow(ctx, "SELECT credential_version FROM users WHERE id=$1", userID).Scan(&versionBefore); err != nil {
		t.Fatal(err)
	}
	oldSessionID := createPanelSession("old-panel-token")
	if _, err := q.GetSessionByID(ctx, oldSessionID); err != nil {
		t.Fatalf("precondition: old panel session invalid before enrollment: %v", err)
	}

	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set(middleware.ContextMailboxSession, mailbox.Session{TenantID: f.tenantID, MailboxID: mailboxID, Address: address})
		c.Next()
	})
	router.POST("/mailbox/mfa/enroll", native.EnrollMailboxMFA)
	router.POST("/mailbox/mfa/verify-enroll", native.VerifyEnrollMailboxMFA)
	router.POST("/mailbox/mfa/disable", native.DisableMailboxMFA)

	status, body := postJSON(t, router, "/mailbox/mfa/enroll", `{}`)
	if status != http.StatusOK {
		t.Fatalf("enroll status=%d body=%v", status, body)
	}
	secret, _ := body["secret"].(string)
	if secret == "" {
		t.Fatalf("enroll returned no secret: %v", body)
	}
	code, err := totp.GenerateCode(secret, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	status, body = postJSON(t, router, "/mailbox/mfa/verify-enroll", fmt.Sprintf(`{"code":%q}`, code))
	if status != http.StatusOK {
		t.Fatalf("verify-enroll status=%d body=%v", status, body)
	}

	var (
		userEnabled    bool
		userSecret     *string
		userCodes      string
		mboxEnabled    bool
		mboxSecret     *string
		mboxCodes      string
		userVersionNow int64
	)
	if err := f.pool.QueryRow(ctx,
		`SELECT u.mfa_enabled, u.mfa_secret, u.mfa_recovery_codes::text, u.credential_version,
		        m.mfa_enabled, m.mfa_secret, m.mfa_recovery_codes::text
		   FROM users u, mailboxes m WHERE u.id=$1 AND m.id=$2`,
		userID, mailboxID).Scan(&userEnabled, &userSecret, &userCodes, &userVersionNow, &mboxEnabled, &mboxSecret, &mboxCodes); err != nil {
		t.Fatal(err)
	}
	if !userEnabled || !mboxEnabled {
		t.Fatalf("MFA not enabled on both sides: users=%v mailbox=%v", userEnabled, mboxEnabled)
	}
	if userSecret == nil || mboxSecret == nil || *userSecret != *mboxSecret || userCodes != mboxCodes {
		t.Fatal("webmail MFA enrollment did not mirror its secret and recovery codes to users")
	}
	if userVersionNow <= versionBefore {
		t.Fatalf("users credential_version did not advance: %d -> %d", versionBefore, userVersionNow)
	}
	if _, err := q.GetSessionByID(ctx, oldSessionID); err == nil {
		t.Fatal("existing panel session survived webmail MFA enrollment")
	}

	// Disabling the mailbox factor must also clear the mirror and revoke the
	// panel sessions minted after enrollment.
	postEnrollSessionID := createPanelSession("post-enroll-panel-token")
	if _, err := q.GetSessionByID(ctx, postEnrollSessionID); err != nil {
		t.Fatalf("precondition: post-enroll session invalid: %v", err)
	}
	code, err = totp.GenerateCode(secret, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	status, body = postJSON(t, router, "/mailbox/mfa/disable", fmt.Sprintf(`{"code":%q}`, code))
	if status != http.StatusOK {
		t.Fatalf("disable status=%d body=%v", status, body)
	}
	if err := f.pool.QueryRow(ctx,
		`SELECT u.mfa_enabled, u.mfa_secret, u.mfa_recovery_codes::text, u.credential_version, m.mfa_enabled
		   FROM users u, mailboxes m WHERE u.id=$1 AND m.id=$2`,
		userID, mailboxID).Scan(&userEnabled, &userSecret, &userCodes, &userVersionNow, &mboxEnabled); err != nil {
		t.Fatal(err)
	}
	if userEnabled || mboxEnabled || userSecret != nil || strings.TrimSpace(userCodes) != "[]" {
		t.Fatalf("disable did not clear both MFA sides: enabled=%v/%v secret=%v codes=%s", userEnabled, mboxEnabled, userSecret, userCodes)
	}
	if _, err := q.GetSessionByID(ctx, postEnrollSessionID); err == nil {
		t.Fatal("existing panel session survived webmail MFA disable")
	}
}
