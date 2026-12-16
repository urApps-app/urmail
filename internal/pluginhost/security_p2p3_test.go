package pluginhost

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// P2/P3 security regression tests (audit batch 2).

func TestNormalizePluginAPIPathRejectsFragments(t *testing.T) {
	for _, p := range []string{
		"/api/plugin/v1/call" + "#x",
		"/api/plugin/v1/mailboxes/7/send#frag",
	} {
		if _, err := normalizePluginAPIPath(p); err == nil {
			t.Errorf("path with fragment accepted: %q", p)
		}
	}
	if _, err := normalizePluginAPIPath("/api/plugin/v1/mailboxes/7/send"); err != nil {
		t.Fatalf("plain path rejected: %v", err)
	}
}

func TestSyncHookBlockedSendPath(t *testing.T) {
	// The production check runs the raw and the gateway-decoded form.
	blocked := func(p string) bool {
		return syncHookBlockedSendPath(p) || syncHookBlockedSendPath(decodedPluginAPIPath(p))
	}
	for _, p := range []string{
		"/api/plugin/v1/mailboxes/7/send",
		"/api/plugin/v1/mailboxes/42/send",
		"/api/plugin/v1/mail/%73end",
		"/api/plugin/v1/mail/x/send",
		"/api/plugin/v1/mailboxes/send",
	} {
		if !blocked(p) {
			t.Errorf("send path not blocked: %q", p)
		}
	}
	for _, p := range []string{
		"/api/plugin/v1/mailboxes/7",
		"/api/plugin/v1/mailboxes/7/send/extra",
		"/api/plugin/v1/self/config",
	} {
		if blocked(p) {
			t.Errorf("non-send path blocked: %q", p)
		}
	}
}

func TestHandleMailIMAPOpRejectedInSyncHook(t *testing.T) {
	env := &HostEnv{}
	resp := env.handleMailIMAPOp(WithSyncHookContext(context.Background()), []byte("{}"))
	if resp.Error == "" || !strings.Contains(resp.Error, "synchronous hooks") {
		t.Fatalf("sync-hook guard missing: %+v", resp)
	}
}

func TestOutboundHTTPRefusesDNSNamesThroughProxy(t *testing.T) {
	env := &HostEnv{
		GatewayURL: "http://127.0.0.1:1",
		ProxyURL:   "http://127.0.0.1:3128",
		AllowHTTP:  true,
	}
	resp := env.handleOutboundHTTP(context.Background(), mustJSON(t, map[string]any{
		"url":        "http://attacker.example/",
		"timeout_ms": 100,
	}))
	// Either the approved-hosts gate or the proxy IP-literal rule fires, but
	// the request must never be dispatched with a DNS name through the proxy.
	if resp.Error == "" {
		t.Fatal("proxied DNS-name request was not rejected")
	}
}

func TestStagePolicyReadyGate(t *testing.T) {
	m := NewHostManager(nil, nil)
	if m.Ready() {
		t.Fatal("fresh manager must not be ready")
	}
	m.MarkLoaded()
	if !m.Ready() {
		t.Fatal("manager must be ready after MarkLoaded")
	}
}

func TestMaxPublicHTTPInflightPositive(t *testing.T) {
	if maxPublicHTTPInflight < 1 || maxPublicHTTPInflight > 1024 {
		t.Fatalf("inflight bound out of range: %d", maxPublicHTTPInflight)
	}
}

func mustJSON(t *testing.T, v map[string]any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}
