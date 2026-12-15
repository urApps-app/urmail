package pluginhost

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/platform/plugincallctx"
)

type staticTokenProvider string

func (s staticTokenProvider) Token(context.Context) (string, error) { return string(s), nil }

type mcpRoundTripFunc func(*http.Request) (*http.Response, error)

func (f mcpRoundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestHostAPICallBlockedDuringCallerScopedCall(t *testing.T) {
	var seenPaths []string
	env := &HostEnv{
		PluginID:                 "urmail-mcp",
		GatewayURL:               "http://gateway.internal",
		TokenProvider:            staticTokenProvider("tok"),
		ApprovedHostCapabilities: []string{"core:api@1"},
		GatewayClient: &http.Client{
			Transport: mcpRoundTripFunc(func(r *http.Request) (*http.Response, error) {
				seenPaths = append(seenPaths, r.Method+" "+r.URL.RequestURI())
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": []string{"application/json"}},
					Body:       io.NopCloser(bytes.NewBufferString(`{"plugin_id":"urmail-mcp","config":{}}`)),
				}, nil
			}),
		},
	}

	scopedCtx := WithCoreCallContext(context.Background(), CoreCallContext{
		MailboxID:           17,
		CallerScopes:        []string{"mail:read"},
		CallerAuthType:      "oauth",
		EnforceCallerScopes: true,
	})

	call := func(ctx context.Context, req plugingo.HostAPICallRequest) plugingo.HostAPICallResponse {
		raw, err := json.Marshal(req)
		if err != nil {
			t.Fatal(err)
		}
		return env.handleHostAPICall(ctx, raw)
	}

	// Exact GET /api/plugin/v1/self/config with empty body must succeed.
	okResp := call(scopedCtx, plugingo.HostAPICallRequest{
		Method: http.MethodGet,
		Path:   "/api/plugin/v1/self/config",
	})
	if okResp.Error != "" || okResp.Status != http.StatusOK {
		t.Fatalf("expected self/config to succeed, got %+v", okResp)
	}

	// Every bypass attempt must be blocked without touching the gateway.
	blocked := []struct {
		name string
		req  plugingo.HostAPICallRequest
	}{
		{"mailbox messages", plugingo.HostAPICallRequest{Method: http.MethodGet, Path: "/api/plugin/v1/mailboxes/17/messages"}},
		{"mailbox send", plugingo.HostAPICallRequest{Method: http.MethodPost, Path: "/api/plugin/v1/mailboxes/17/send", BodyB64: base64.StdEncoding.EncodeToString([]byte(`{}`))}},
		{"workspace REST", plugingo.HostAPICallRequest{Method: http.MethodPost, Path: "/api/plugin/v1/workspace/tasks.list"}},
		{"self/config with body", plugingo.HostAPICallRequest{Method: http.MethodGet, Path: "/api/plugin/v1/self/config", BodyB64: base64.StdEncoding.EncodeToString([]byte(`{}`))}},
		{"self/config POST", plugingo.HostAPICallRequest{Method: http.MethodPost, Path: "/api/plugin/v1/self/config"}},
		{"self/config with query", plugingo.HostAPICallRequest{Method: http.MethodGet, Path: "/api/plugin/v1/self/config?foo=1"}},
		{"percent-encoded self/config", plugingo.HostAPICallRequest{Method: http.MethodGet, Path: "/api/plugin/v1/self/%63onfig"}},
	}
	for _, tc := range blocked {
		t.Run(tc.name, func(t *testing.T) {
			before := len(seenPaths)
			resp := call(scopedCtx, tc.req)
			if resp.Error == "" || !strings.Contains(resp.Error, "caller-scoped") {
				t.Fatalf("expected caller-scoped block for %s, got %+v", tc.name, resp)
			}
			if len(seenPaths) != before {
				t.Fatalf("blocked call %s reached gateway: %v", tc.name, seenPaths)
			}
		})
	}

	// Unscoped context still allows normal host_api_call paths.
	unscoped := call(context.Background(), plugingo.HostAPICallRequest{
		Method: http.MethodGet,
		Path:   "/api/plugin/v1/mailboxes/17/messages",
	})
	if unscoped.Error != "" || unscoped.Status != http.StatusOK {
		t.Fatalf("expected unscoped host_api_call to succeed, got %+v", unscoped)
	}
}

func TestCallCorePropagatesCallerScopesAndFailsClosedWithoutSecret(t *testing.T) {
	secret := []byte("mcp-control-secret-0123456789abcdef")
	var gotClaims plugincallctx.Claims
	env := &HostEnv{
		PluginID:                 "urmail-mcp",
		GatewayURL:               "http://gateway.internal",
		TokenProvider:            staticTokenProvider("tok"),
		CallContextSecret:        secret,
		ApprovedHostCapabilities: []string{HostCapMail},
		GatewayClient: &http.Client{
			Transport: mcpRoundTripFunc(func(r *http.Request) (*http.Response, error) {
				body, _ := io.ReadAll(r.Body)
				tok := r.Header.Get(plugincallctx.Header)
				c, err := plugincallctx.Verify(secret, tok, time.Now())
				if err != nil {
					t.Errorf("verify call context: %v", err)
					return &http.Response{StatusCode: http.StatusForbidden, Body: io.NopCloser(bytes.NewReader(nil))}, nil
				}
				if c.BodySHA256 != plugincallctx.BodyHash(body) {
					t.Errorf("body hash mismatch")
				}
				gotClaims = c
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": []string{"application/json"}},
					Body:       io.NopCloser(bytes.NewBufferString(`{"ok":true,"data":{"folders":[]}}`)),
				}, nil
			}),
		},
	}

	ctx := WithCoreCallContext(context.Background(), CoreCallContext{
		MailboxID:           42,
		CallerScopes:        []string{"mail:read", "calendar:read"},
		CallerAuthType:      "oauth",
		EnforceCallerScopes: true,
	})
	data, err := env.CallCore(ctx, HostCallRequest{
		Capability: HostCapMail,
		Op:         plugingo.MailOpFoldersList,
		RequestID:  "req-1",
	})
	if err != nil {
		t.Fatalf("CallCore: %v", err)
	}
	if string(data) != `{"folders":[]}` {
		t.Fatalf("unexpected data %s", string(data))
	}
	if !gotClaims.EnforceCallerScopes || gotClaims.CallerAuthType != "oauth" ||
		!slices.Equal(gotClaims.CallerScopes, []string{"mail:read", "calendar:read"}) || gotClaims.MailboxID != 42 {
		t.Fatalf("unexpected signed claims: %+v", gotClaims)
	}

	// Empty CallContextSecret with EnforceCallerScopes=true must fail closed.
	envNoSecret := &HostEnv{
		PluginID:                 env.PluginID,
		GatewayURL:               env.GatewayURL,
		TokenProvider:            env.TokenProvider,
		ApprovedHostCapabilities: env.ApprovedHostCapabilities,
		GatewayClient:            env.GatewayClient,
	}
	if _, err := envNoSecret.CallCore(ctx, HostCallRequest{Capability: HostCapMail, Op: plugingo.MailOpFoldersList}); err == nil {
		t.Fatal("expected CallCore to fail closed when CallContextSecret is empty")
	}
}

func TestMCPServerProviderWasmEndToEnd(t *testing.T) {
	// Register a test op on core:mail@1 if not already registered so the WASM
	// fixture can drive host_call -> gateway end-to-end.
	if !slices.Contains(ForwardedOps(HostCapMail), plugingo.MailOpFoldersList) {
		RegisterForwardedOps(HostCapMail, map[string]HostCallOpMeta{
			plugingo.MailOpFoldersList: {ReadOnly: true},
		})
	}

	wasm := buildTestWasm(t, `package main
import (
	"encoding/json"
	p "github.com/urApps-app/urmail/sdk/plugin-go"
)
//go:wasmexport on_mcp_http
func onMCPHTTP() int32 {
	var req p.ProviderRequest
	if p.InputJSON(&req) != nil {
		return p.OutputJSON(p.ProviderResponse{Error: "INVALID_INPUT"})
	}
	// 1. Verify legacy host_api_call bypass to mailbox data is blocked.
	bypassResp, bypassErr := p.HostAPICall(p.HostAPICallRequest{Method: "GET", Path: "/api/plugin/v1/mailboxes/17/messages"})
	bypassErrStr := bypassResp.Error
	if bypassErr != nil {
		bypassErrStr = bypassErr.Error()
	}
	// 2. Verify self/config via host_api_call is still allowed.
	cfgResp, _ := p.HostAPICall(p.HostAPICallRequest{Method: "GET", Path: "/api/plugin/v1/self/config"})
	// 3. Call core:mail@1 via host_call.
	var mailOut map[string]any
	mailErr := p.MailCall(p.MailOpFoldersList, nil, &mailOut)
	mailErrStr := ""
	if mailErr != nil {
		mailErrStr = mailErr.Error()
	}
	body, _ := json.Marshal(map[string]any{
		"bypass_error": bypassErrStr,
		"cfg_status":   cfgResp.Status,
		"mail_err":     mailErrStr,
		"mail_out":     mailOut,
	})
	resp, _ := json.Marshal(p.MCPHTTPResponse{
		Status:  200,
		Headers: map[string]string{"Content-Type": "application/json"},
		Body:    string(body),
	})
	return p.OutputJSON(p.ProviderResponse{OK: true, Data: resp})
}
func main() {}
`)

	controlSecret := []byte("mcp-e2e-control-secret-0123456789")
	var lastClaims plugincallctx.Claims
	gwClient := &http.Client{
		Transport: mcpRoundTripFunc(func(r *http.Request) (*http.Response, error) {
			switch r.URL.Path {
			case "/api/plugin/v1/self/config":
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": []string{"application/json"}},
					Body:       io.NopCloser(bytes.NewBufferString(`{"plugin_id":"urmail-mcp","config":{}}`)),
				}, nil
			case "/api/plugin/v1/call":
				body, _ := io.ReadAll(r.Body)
				tok := r.Header.Get(plugincallctx.Header)
				c, err := plugincallctx.Verify(controlSecret, tok, time.Now())
				if err != nil {
					t.Errorf("gateway failed to verify X-Urmail-Call-Context: %v", err)
					return &http.Response{StatusCode: http.StatusForbidden, Body: io.NopCloser(bytes.NewReader(nil))}, nil
				}
				if c.BodySHA256 != plugincallctx.BodyHash(body) {
					t.Errorf("body sha mismatch")
				}
				lastClaims = c
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": []string{"application/json"}},
					Body:       io.NopCloser(bytes.NewBufferString(`{"ok":true,"data":{"folders":["INBOX"]}}`)),
				}, nil
			default:
				t.Errorf("unexpected gateway path reached: %s", r.URL.Path)
				return &http.Response{StatusCode: http.StatusForbidden, Body: io.NopCloser(bytes.NewReader(nil))}, nil
			}
		}),
	}

	raw := buildTestURPlug(t, ManifestV2{
		SchemaVersion: contracts.AppPlatformManifestVersion,
		ID:            "urmail-mcp",
		Version:       "1.0.0",
		Publisher:     "urmail-official",
		Compatibility: &contracts.PluginCompatInput{
			UrmailVersion: ">=2.9.0",
			HostABI:       "^3.1.0",
			CoreSDK:       "^3.1.0",
		},
		HostCapabilities: []string{"core:api@1", HostCapMail},
		Providers: &contracts.Providers{
			Ext: map[string][]json.RawMessage{
				contracts.ProviderMCPServer: {json.RawMessage(`{"id":"mcp","timeout_ms":30000}`)},
			},
		},
	}, wasm, nil)

	manager := NewHostManager(slog.New(slog.NewTextHandler(io.Discard, nil)), nil)
	manager.SetCallContextSecret(controlSecret)
	defer manager.Close(context.Background())

	if err := manager.LoadOrUpdate(context.Background(), PluginSpec{
		PluginID:                 "urmail-mcp",
		Enabled:                  true,
		PackageBytes:             raw,
		GatewayURL:               "http://gateway.internal",
		GatewayClient:            gwClient,
		CoreVersion:              "2.9.0",
		ApprovedHostCapabilities: []string{"core:api@1", HostCapMail},
		TokenProvider:            staticTokenProvider("tok"),
	}); err != nil {
		t.Fatalf("LoadOrUpdate: %v", err)
	}

	server := NewServer(manager, ServerConfig{ControlSecret: controlSecret})

	for _, tc := range []struct {
		name     string
		scopes   []string
		authType string
	}{
		{"with scopes", []string{"mail:read", "tasks:read"}, "oauth"},
		{"empty scopes still enforces", nil, "pat"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			lastClaims = plugincallctx.Claims{}
			payload, _ := json.Marshal(plugingo.MCPHTTPRequest{
				Method: http.MethodPost,
				Principal: plugingo.MCPPrincipal{
					MailboxID:      17,
					MailboxAddress: "alice@example.com",
					AuthType:       tc.authType,
					Scopes:         tc.scopes,
				},
			})
			reqBytes, _ := json.Marshal(plugingo.ProviderRequest{
				Contract:            plugingo.ProviderMCPServer,
				ID:                  "mcp",
				Operation:           "http",
				RequestID:           "req-e2e",
				MailboxID:           17,
				Payload:             payload,
				CallerScopes:        tc.scopes,
				CallerAuthType:      tc.authType,
				EnforceCallerScopes: true,
			})
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/_internal/providers/urmail-mcp", bytes.NewReader(reqBytes))
			req.Header.Set("X-Internal-Secret", string(controlSecret))
			rec := httptest.NewRecorder()
			server.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
			}
			var provResp plugingo.ProviderResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &provResp); err != nil || !provResp.OK {
				t.Fatalf("ProviderResponse = %+v err=%v", provResp, err)
			}
			var httpResp plugingo.MCPHTTPResponse
			if err := json.Unmarshal(provResp.Data, &httpResp); err != nil {
				t.Fatalf("decode MCPHTTPResponse: %v", err)
			}
			var inner struct {
				BypassError string         `json:"bypass_error"`
				CfgStatus   int            `json:"cfg_status"`
				MailErr     string         `json:"mail_err"`
				MailOut     map[string]any `json:"mail_out"`
			}
			if err := json.Unmarshal([]byte(httpResp.Body), &inner); err != nil {
				t.Fatalf("decode inner body: %v", err)
			}
			if !strings.Contains(inner.BypassError, "caller-scoped") {
				t.Fatalf("expected host_api_call bypass to be blocked, got %q", inner.BypassError)
			}
			if inner.CfgStatus != http.StatusOK {
				t.Fatalf("expected self/config 200, got %d", inner.CfgStatus)
			}
			if inner.MailErr != "" {
				t.Fatalf("unexpected mail host_call error: %s", inner.MailErr)
			}
			if !lastClaims.EnforceCallerScopes || lastClaims.CallerAuthType != tc.authType || lastClaims.MailboxID != 17 {
				t.Fatalf("gateway claims = %+v", lastClaims)
			}
			if !slices.Equal(lastClaims.CallerScopes, tc.scopes) {
				t.Fatalf("gateway caller scopes = %v, want %v", lastClaims.CallerScopes, tc.scopes)
			}
		})
	}
}

func TestMCPServerProviderCallTimeout(t *testing.T) {
	mkRT := func(wasmTimeoutMS int, declJSON string) *PluginRuntime {
		rt := &PluginRuntime{callTimeout: defaultCallTimeout}
		if wasmTimeoutMS > 0 {
			rt.manifest.Wasm.CallTimeoutMS = wasmTimeoutMS
			rt.callTimeout = time.Duration(wasmTimeoutMS) * time.Millisecond
		}
		if declJSON != "" {
			rt.manifest.Providers = &contracts.Providers{
				Ext: map[string][]json.RawMessage{
					contracts.ProviderMCPServer: {json.RawMessage(declJSON)},
				},
			}
		}
		return rt
	}
	cases := []struct {
		name string
		rt   *PluginRuntime
		want time.Duration
	}{
		{"default 30s", mkRT(0, `{"id":"mcp"}`), 30 * time.Second},
		{"manifest 45s", mkRT(0, `{"id":"mcp","timeout_ms":45000}`), 45 * time.Second},
		{"manifest 60s max", mkRT(0, `{"id":"mcp","timeout_ms":60000}`), 60 * time.Second},
		{"manifest >60s clamped to 60s", mkRT(0, `{"id":"mcp","timeout_ms":90000}`), 60 * time.Second},
		{"explicit lower wasm timeout caps", mkRT(10000, `{"id":"mcp","timeout_ms":45000}`), 10 * time.Second},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := providerCallTimeout(tc.rt, plugingo.ProviderMCPServer); got != tc.want {
				t.Fatalf("providerCallTimeout = %v, want %v", got, tc.want)
			}
		})
	}
}
