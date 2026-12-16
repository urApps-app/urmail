package handlers

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/mailboxprincipal"
	"github.com/bushixiucai/urmail/internal/sieve"
	"github.com/bushixiucai/urmail/internal/store"
)

// Regression tests for X-9691c71d13 / X-3a2fe1ae42 / X-8b55998711: every
// bridge save path (SieveBridge Save, MailboxBridge set_sieve) must reject
// rules whose forwarding destinations are not verified targets.

func seedSieveVerifyMailbox(t *testing.T, f *idnDBHarness) int64 {
	t.Helper()
	domain := f.scalar("INSERT INTO domains(tenant_id,fqdn,status,verified_at,verification_token) VALUES($1,'sieve.example.test','active',now(),'token') RETURNING id", f.tenant)
	return f.scalar("INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,status,sieve_mode,sieve_script) VALUES($1,$2,'sieve','sieve@sieve.example.test','fixture-hash','active','managed','') RETURNING id", f.tenant, domain)
}

func seedSieveBridgeTicket(t *testing.T, f *idnDBHarness, mailboxID int64, kind string) string {
	t.Helper()
	ticketToken, ticketHash, err := mailboxprincipal.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	sessionHash := mailboxprincipal.HashToken("sieve-session-fixture")
	f.exec("INSERT INTO mailbox_sessions(token_hash,tenant_id,mailbox_id,password_version,expires_at) VALUES($1,$2,$3,md5('fixture-hash'),now()+interval '30 minutes')", sessionHash, f.tenant, mailboxID)
	f.exec("INSERT INTO mailbox_operation_tickets(token_hash,tenant_id,mailbox_id,session_hash,scope,kind,expires_at) VALUES($1,$2,$3,$4,'sieve','"+kind+"',now()+interval '30 minutes')", ticketHash, f.tenant, mailboxID, sessionHash)
	return ticketToken
}

func TestSieveBridgeSaveRejectsUnverifiedForwardingTarget(t *testing.T) {
	f := newIDNDBHarness(t)
	mailboxID := seedSieveVerifyMailbox(t, f)
	ticketToken := seedSieveBridgeTicket(t, f, mailboxID, "sieve_bridge")
	q := store.New(f.platform.Pool)
	if err := q.PlatformCreateSieveBridge(context.Background(), store.PlatformCreateSieveBridgeParams{TokenHash: mailboxprincipal.HashToken(ticketToken), SourceTicket: mailboxprincipal.HashToken(ticketToken)}); err != nil {
		t.Fatal(err)
	}
	bridgeToken := ticketToken // the sieve_bridge row token acts as the bridge credential

	activator := &fakeActivator{}
	h := &SieveBridgeHandler{Pool: f.platform, Key: bytes.Repeat([]byte("k"), 32), Activator: activator}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.POST("/api/v1/mailbox/sieve/bridge", h.Save)

	save := func(rules map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{"rules": rules, "confirmed": true, "expected_version": sieve.Digest("")})
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/v1/mailbox/sieve/bridge", bytes.NewReader(raw))
		req.AddCookie(&http.Cookie{Name: sieveCookie, Value: bridgeToken})
		req.Header.Set("X-Urmail-Sieve-CSRF", h.csrf(bridgeToken))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	unverified := map[string]any{"forwarding": map[string]any{"enabled": true, "target": "unverified@example.test", "keep_copy": true}}
	w := save(unverified)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "FORWARDING_TARGET_UNVERIFIED") {
		t.Fatalf("unverified forwarding accepted: %d %s", w.Code, w.Body.String())
	}
	if activator.calls != 0 {
		t.Fatal("activation ran despite rejection")
	}
	if got := f.text("SELECT coalesce(sieve_script,'') FROM mailboxes WHERE id=$1", mailboxID); got != "" {
		t.Fatalf("rejected script persisted: %q", got)
	}

	// After verifying the destination the same save succeeds and activates.
	f.exec("INSERT INTO mailbox_forwarding_targets(tenant_id,mailbox_id,target_email,verified_at) VALUES($1,$2,'unverified@example.test',now())", f.tenant, mailboxID)
	w = save(unverified)
	if w.Code != http.StatusOK {
		t.Fatalf("verified forwarding rejected: %d %s", w.Code, w.Body.String())
	}
	if activator.calls != 1 {
		t.Fatalf("activation calls=%d want 1", activator.calls)
	}
}

func TestMailboxBridgeSetSieveRejectsUnverifiedForwardingTarget(t *testing.T) {
	f := newIDNDBHarness(t)
	mailboxID := seedSieveVerifyMailbox(t, f)
	ticketToken := seedSieveBridgeTicket(t, f, mailboxID, "operation")

	key := bytes.Repeat([]byte("s"), 32)
	activator := &fakeActivator{}
	h := &MailboxBridgeHandler{Pool: f.platform, Key: key, Sieve: activator}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.POST("/api/v1/roundcube/bridge", h.Bridge)

	post := func(nonce string, extra map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		body := map[string]any{"action": "set_sieve", "scope": "sieve", "ticket": ticketToken}
		for k, v := range extra {
			body[k] = v
		}
		raw, _ := json.Marshal(body)
		ts := strconv.FormatInt(time.Now().Unix(), 10)
		mac := hmac.New(sha256.New, key)
		_, _ = mac.Write([]byte("POST\n/api/v1/roundcube/bridge\n" + ts + "\n" + nonce + "\n"))
		_, _ = mac.Write(raw)
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/v1/roundcube/bridge", bytes.NewReader(raw))
		req.Header.Set("X-Urmail-Timestamp", ts)
		req.Header.Set("X-Urmail-Nonce", nonce)
		req.Header.Set("X-Urmail-Signature", hex.EncodeToString(mac.Sum(nil)))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	unverifiedRules := map[string]any{"forwarding": map[string]any{"enabled": true, "target": "bridge-unverified@example.test", "keep_copy": true}}
	w := post("cabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcab1", map[string]any{"confirmed": true, "expected_version": sieve.Digest(""), "rules": unverifiedRules})
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "FORWARDING_TARGET_UNVERIFIED") {
		t.Fatalf("bridge set_sieve accepted unverified forwarding: %d %s", w.Code, w.Body.String())
	}
	if activator.calls != 0 {
		t.Fatal("bridge activation ran despite rejection")
	}
	if got := f.text("SELECT coalesce(sieve_script,'') FROM mailboxes WHERE id=$1", mailboxID); got != "" {
		t.Fatalf("bridge rejected script persisted: %q", got)
	}
}

func TestForwardingTargetsVerifiedFailClosedWithoutPool(t *testing.T) {
	rules := sieve.Rules{Forwarding: &sieve.Forwarding{Enabled: true, Target: "x@example.test"}}
	verified, err := forwardingTargetsAllVerified(context.Background(), nil, nil, 1, 1, rules, nil)
	if err != nil {
		t.Fatal(err)
	}
	if verified {
		t.Fatal("nil pool must fail closed")
	}
	empty := sieve.Rules{}
	if verified, _ = forwardingTargetsAllVerified(context.Background(), nil, nil, 1, 1, empty, nil); !verified {
		t.Fatal("no destinations must pass")
	}
}
