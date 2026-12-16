package pluginhost

import (
	"context"
	"encoding/json"
	"net"
	"strings"
	"testing"

	"github.com/bushixiucai/urmail/internal/platform/ssrf"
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

func TestOutboundHTTPProxyEnforcesApprovedHostsAndAllowsApprovedDNS(t *testing.T) {
	// Unapproved DNS host must still be rejected when a proxy is configured.
	unapprovedEnv := &HostEnv{
		GatewayURL:               "http://127.0.0.1:1",
		ProxyURL:                 "http://127.0.0.1:3128",
		AllowHTTP:                true,
		ApprovedHostCapabilities: []string{"net:http@1"},
	}
	resp := unapprovedEnv.handleOutboundHTTP(context.Background(), mustJSON(t, map[string]any{
		"url":        "http://attacker.example/",
		"timeout_ms": 100,
	}))
	if resp.Error == "" || !strings.Contains(resp.Error, "approved_hosts") {
		t.Fatalf("expected approved_hosts rejection, got %+v", resp)
	}

	// Approved DNS host behind an operator-configured proxy must not be blocked
	// by an IP-literal requirement, while SSRFGuard still validates DNS before
	// dialing the proxy.
	approvedEnv := &HostEnv{
		GatewayURL:               "http://127.0.0.1:1",
		ProxyURL:                 "http://127.0.0.1:3128",
		ApprovedHosts:            []string{"api.telegram.org", "private.example"},
		ApprovedHostCapabilities: []string{"net:http@1"},
		AllowHTTP:                true,
		SSRFGuard: &ssrf.Guard{
			AllowHTTP: true,
			LookupIP: func(_ context.Context, _, host string) ([]net.IP, error) {
				if host == "api.telegram.org" {
					return []net.IP{net.ParseIP("149.154.167.220")}, nil
				}
				return []net.IP{net.ParseIP("10.0.0.1")}, nil
			},
		},
	}

	// Private-IP DNS target must be rejected by ValidateURL before dialing proxy.
	privResp := approvedEnv.handleOutboundHTTP(context.Background(), mustJSON(t, map[string]any{
		"url":        "http://private.example/",
		"timeout_ms": 500,
	}))
	if privResp.Error == "" || strings.Contains(privResp.Error, "proxyconnect") {
		t.Fatalf("expected SSRF ValidateURL rejection before proxy dial, got %+v", privResp)
	}

	// Public-IP approved DNS host must pass validation and attempt proxy dial
	// (no IP-literal rejection).
	pubResp := approvedEnv.handleOutboundHTTP(context.Background(), mustJSON(t, map[string]any{
		"url":        "http://api.telegram.org/bot/getMe",
		"timeout_ms": 500,
	}))
	if strings.Contains(pubResp.Error, "IP-literal") {
		t.Fatalf("approved DNS host through proxy must not require IP-literal: %+v", pubResp)
	}
	if !strings.Contains(pubResp.Error, "proxyconnect") {
		t.Fatalf("expected request to pass validation and attempt proxy dial, got %+v", pubResp)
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
