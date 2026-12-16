package handlers

import (
	"strings"
	"testing"
	"time"
)

// F-737c0d40c6: unified-login limiter keys must derive per-IP buckets instead
// of collapsing every unified MFA attempt into one shared bucket.
func TestIPKeyFromLimiterKeyUnifiedPrefix(t *testing.T) {
	if got := ipKeyFromLimiterKey("unified|203.0.113.9|ada@example.test"); got != "unified-ip|203.0.113.9" {
		t.Fatalf("unified key = %q", got)
	}
	if got := ipKeyFromLimiterKey("unified|203.0.113.9"); got != "unified-ip|203.0.113.9" {
		t.Fatalf("unified key without address = %q", got)
	}
	if got := ipKeyFromLimiterKey("203.0.113.9|ada@example.test"); got != "ip|203.0.113.9" {
		t.Fatalf("login key = %q", got)
	}
	if got := ipKeyFromLimiterKey("tenant|3"); got != "ip|tenant" {
		t.Fatalf("tenant key = %q", got)
	}
}

// X-f5cdba44b2: step-up tokens are single use, session bound, and revoked
// with the user's credential posture.
func TestStepUpTokenSingleUseSessionBoundAndRevocable(t *testing.T) {
	stepUpMu.Lock()
	stepUpTokens = make(map[string]stepUpEntry)
	stepUpMu.Unlock()

	stepUpMu.Lock()
	stepUpTokens["tok-1"] = stepUpEntry{
		UserID:            42,
		SessionID:         "sess-a",
		CredentialVersion: 3,
		AuthMethod:        "totp",
		ExpiresAt:         time.Now().Add(time.Minute),
	}
	stepUpTokens["tok-2"] = stepUpEntry{
		UserID:            42,
		SessionID:         "sess-b",
		CredentialVersion: 3,
		AuthMethod:        "password_fallback",
		ExpiresAt:         time.Now().Add(time.Minute),
	}
	stepUpMu.Unlock()

	method, ok := ValidateStepUpToken(42, "sess-a", "tok-1")
	if !ok || method != "totp" {
		t.Fatalf("valid use rejected: %q %v", method, ok)
	}
	// Same-session reuse within the TTL covers a console mutation flow.
	if _, ok := ValidateStepUpToken(42, "sess-a", "tok-1"); !ok {
		t.Fatal("same-session reuse within TTL must stay valid")
	}
	if _, ok := ValidateStepUpToken(42, "sess-b", "tok-1"); ok {
		t.Fatal("token accepted from a different session")
	}
	// The wrong-session attempt burned the token.
	if _, ok := ValidateStepUpToken(42, "sess-a", "tok-1"); ok {
		t.Fatal("burned token still valid after a wrong-session probe")
	}

	stepUpMu.Lock()
	stepUpTokens["tok-2"] = stepUpEntry{
		UserID:            42,
		SessionID:         "sess-b",
		CredentialVersion: 3,
		AuthMethod:        "password_fallback",
		ExpiresAt:         time.Now().Add(time.Minute),
	}
	stepUpMu.Unlock()

	revokeStepUpUser(42)
	if _, ok := ValidateStepUpToken(42, "sess-b", "tok-2"); ok {
		t.Fatal("token survived revokeStepUpUser")
	}

	stepUpMu.Lock()
	stepUpTokens["tok-3"] = stepUpEntry{UserID: 7, SessionID: "sess-z", AuthMethod: "totp", ExpiresAt: time.Now().Add(time.Minute)}
	stepUpTokens["tok-4"] = stepUpEntry{UserID: 8, SessionID: "sess-b", AuthMethod: "totp", ExpiresAt: time.Now().Add(time.Minute)}
	stepUpMu.Unlock()
	revokeStepUpSession("sess-z")
	if _, ok := ValidateStepUpToken(7, "sess-z", "tok-3"); ok {
		t.Fatal("token survived revokeStepUpSession")
	}
	if _, ok := ValidateStepUpToken(8, "sess-b", "tok-4"); !ok {
		t.Fatal("unrelated session token was revoked")
	}
}

func TestPasswordChangeLimiterKeysPerUser(t *testing.T) {
	if !strings.HasPrefix(passwordChangeKey(11), "password-change|") {
		t.Fatalf("key = %q", passwordChangeKey(11))
	}
}
