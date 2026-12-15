package apptools

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

type stubPlugins struct {
	recs []plugin.PluginRecord
	err  error
}

func (s *stubPlugins) ListPlugins(context.Context) ([]plugin.PluginRecord, error) {
	return s.recs, s.err
}

type stubAccess struct {
	enabled   map[string]bool
	delegated map[string]bool
	err       error
}

func (a *stubAccess) IsEnabled(_ context.Context, _, id string, _, mailboxID int64) (bool, error) {
	if a.err != nil {
		return false, a.err
	}
	return a.enabled[id] || a.enabled[id+":mb:"+string(rune('0'+mailboxID))], nil
}

func (a *stubAccess) HasDelegatedScopes(_ context.Context, _, _ int64, pluginID string, _ []string) (bool, error) {
	if a.err != nil {
		return false, a.err
	}
	return a.delegated[pluginID], nil
}

type stubCaller struct {
	lastPlugin string
	lastReq    plugingo.ProviderRequest
	resp       plugingo.ProviderResponse
	err        error
	calls      int
}

func (c *stubCaller) Call(_ context.Context, pluginID string, in plugingo.ProviderRequest) (plugingo.ProviderResponse, error) {
	c.calls++
	c.lastPlugin = pluginID
	c.lastReq = in
	return c.resp, c.err
}

func makeToolRecord(id string, enabled, approved bool, scopes []string, tools ...plugingo.MCPToolDecl) plugin.PluginRecord {
	raws := make([]json.RawMessage, 0, len(tools))
	for _, t := range tools {
		b, _ := json.Marshal(t)
		raws = append(raws, b)
	}
	return plugin.PluginRecord{
		ID:                 id,
		Enabled:            enabled,
		ApprovedByOperator: approved,
		ApprovedScopes:     scopes,
		Manifest: plugin.Manifest{
			ID:            id,
			SchemaVersion: contracts.AppPlatformManifestVersion,
			Providers: &contracts.Providers{
				Ext: map[string][]json.RawMessage{
					plugingo.ProviderMCPTool: raws,
				},
			},
		},
	}
}

func sampleCRMPlugin() plugin.PluginRecord {
	return makeToolRecord("crm", true, true, []string{contracts.ScopeMCPTool},
		plugingo.MCPToolDecl{
			ID:          "lookup",
			Description: "Look up\u202E customer\trecord\x00",
			InputSchema: json.RawMessage(`{"type":"object","required":["query"],"properties":{"query":{"type":"string"}}}`),
			Risk:        plugingo.MCPRiskRead,
		},
		plugingo.MCPToolDecl{
			ID:          "update_note",
			Description: "Update note",
			InputSchema: json.RawMessage(`{"type":"object","properties":{"text":{"type":"string"}}}`),
			Risk:        plugingo.MCPRiskWrite,
		},
		plugingo.MCPToolDecl{
			ID:                 "purge_contact",
			Description:        "Permanently delete contact",
			InputSchema:        json.RawMessage(`{"type":"object","required":["id"],"properties":{"id":{"type":"string"}}}`),
			Risk:               plugingo.MCPRiskDestructive,
			RateLimitPerMinute: 2,
			MaxOutputBytes:     64,
		},
	)
}

func TestService_PrincipalEligibilityAndSafeMode(t *testing.T) {
	safe := false
	var safeErr error
	var audits []Event
	svc := New(Config{
		Plugins: &stubPlugins{recs: []plugin.PluginRecord{sampleCRMPlugin()}},
		Access:  &stubAccess{enabled: map[string]bool{"crm": true}, delegated: map[string]bool{"crm": true}},
		Caller:  &stubCaller{resp: plugingo.ProviderResponse{OK: true, Data: json.RawMessage(`{"text":"ok"}`)}},
		SafeMode: func(context.Context) (bool, error) {
			return safe, safeErr
		},
		Audit: func(_ context.Context, e Event) { audits = append(audits, e) },
	})

	// Admin / superadmin / missing mailbox principals are rejected.
	for _, c := range []CallerInfo{
		{MailboxID: 0, Scopes: []string{ScopeRead}},
		{MailboxID: 10, SubType: principal.SubTypeAdmin, Scopes: []string{ScopeRead}},
		{MailboxID: 10, IsSuperAdmin: true, Scopes: []string{ScopeRead}},
	} {
		if _, err := svc.List(t.Context(), c); AsError(err) == nil || AsError(err).Status != http.StatusForbidden {
			t.Fatalf("List(%+v) err = %v, want 403", c, err)
		}
		if _, err := svc.Call(t.Context(), c, CallInput{AppID: "crm", ToolID: "lookup", Args: json.RawMessage(`{"query":"a"}`)}); AsError(err) == nil || AsError(err).Status != http.StatusForbidden {
			t.Fatalf("Call(%+v) err = %v, want 403", c, err)
		}
	}

	// Safe Mode active -> empty list on List, 503 SAFE_MODE_ACTIVE on Call.
	safe = true
	member := CallerInfo{MailboxID: 42, AuthType: "oauth", Scopes: []string{ScopeRead}}
	listRes, err := svc.List(t.Context(), member)
	if err != nil {
		t.Fatalf("List in safe mode: %v", err)
	}
	if len(listRes.Tools) != 0 {
		t.Fatalf("expected empty tools in safe mode, got %+v", listRes.Tools)
	}
	if _, err := svc.Call(t.Context(), member, CallInput{AppID: "crm", ToolID: "lookup", Args: json.RawMessage(`{"query":"a"}`)}); AsError(err) == nil || AsError(err).Status != http.StatusServiceUnavailable || AsError(err).Code != "SAFE_MODE_ACTIVE" {
		t.Fatalf("Call in safe mode err = %v, want 503 SAFE_MODE_ACTIVE", err)
	}

	// Safe Mode probe error -> fail closed (empty list + 503).
	safe = false
	safeErr = errors.New("db down")
	listRes, err = svc.List(t.Context(), member)
	if err != nil || len(listRes.Tools) != 0 {
		t.Fatalf("List with safe mode err: res=%+v err=%v", listRes, err)
	}
	if _, err := svc.Call(t.Context(), member, CallInput{AppID: "crm", ToolID: "lookup", Args: json.RawMessage(`{"query":"a"}`)}); AsError(err) == nil || AsError(err).Status != http.StatusServiceUnavailable {
		t.Fatalf("Call with safe mode err = %v, want 503", err)
	}
	if len(audits) != 2 || audits[0].Action != AuditActionDenied || audits[0].Outcome != "safe_mode" {
		t.Fatalf("unexpected audits: %+v", audits)
	}
}

func TestService_FourLayerAuthzAndWildcardRejection(t *testing.T) {
	access := &stubAccess{
		enabled:   map[string]bool{"crm": true},
		delegated: map[string]bool{"crm": true},
	}
	caller := &stubCaller{resp: plugingo.ProviderResponse{OK: true, Data: json.RawMessage(`{"text":"hello"}`)}}
	var audits []Event
	svc := New(Config{
		Plugins: &stubPlugins{recs: []plugin.PluginRecord{
			sampleCRMPlugin(),
			// Unapproved plugin must never appear.
			makeToolRecord("unapproved", true, false, []string{contracts.ScopeMCPTool}, plugingo.MCPToolDecl{
				ID: "x", Description: "x", InputSchema: json.RawMessage(`{"type":"object"}`), Risk: plugingo.MCPRiskRead,
			}),
			// Missing mcp.tool:expose must never appear.
			makeToolRecord("noscope", true, true, []string{"mail:read"}, plugingo.MCPToolDecl{
				ID: "x", Description: "x", InputSchema: json.RawMessage(`{"type":"object"}`), Risk: plugingo.MCPRiskRead,
			}),
		}},
		Access: access,
		Caller: caller,
		Audit:  func(_ context.Context, e Event) { audits = append(audits, e) },
	})

	// 1. Zero scopes -> empty list & 403 on call.
	zeroCaller := CallerInfo{MailboxID: 7, AuthType: "oauth"}
	listRes, err := svc.List(t.Context(), zeroCaller)
	if err != nil || len(listRes.Tools) != 0 {
		t.Fatalf("zero scope list = %+v, err=%v", listRes, err)
	}
	if _, err := svc.Call(t.Context(), zeroCaller, CallInput{AppID: "crm", ToolID: "lookup", Args: json.RawMessage(`{"query":"a"}`)}); AsError(err) == nil || AsError(err).Status != http.StatusForbidden {
		t.Fatalf("zero scope call err = %v, want 403", err)
	}

	// 2. Wildcard "*" / "apps:*" grants read & write, but MUST NOT grant destructive.
	for _, wild := range [][]string{{"*"}, {"apps:*"}} {
		wc := CallerInfo{MailboxID: 7, AuthType: "oauth", Scopes: wild}
		res, err := svc.List(t.Context(), wc)
		if err != nil {
			t.Fatalf("List(%v): %v", wild, err)
		}
		if len(res.Tools) != 2 {
			t.Fatalf("List(%v) got %d tools (%+v), want 2 (read+write only)", wild, len(res.Tools), res.Tools)
		}
		if _, err := svc.Call(t.Context(), wc, CallInput{AppID: "crm", ToolID: "purge_contact", Args: json.RawMessage(`{"id":"1"}`)}); AsError(err) == nil || AsError(err).Status != http.StatusForbidden {
			t.Fatalf("wildcard %v destructive call err = %v, want 403", wild, err)
		}
	}

	// 3. Literal apps:destructive succeeds and description is sanitized.
	destCaller := CallerInfo{MailboxID: 7, AuthType: "pat", Scopes: []string{ScopeRead, ScopeDestructive}}
	res, err := svc.List(t.Context(), destCaller)
	if err != nil || len(res.Tools) != 2 {
		t.Fatalf("List(read+destructive) = %+v err=%v", res, err)
	}
	if strings.ContainsRune(res.Tools[0].Description, '\u202E') || strings.ContainsRune(res.Tools[0].Description, 0) {
		t.Fatalf("unsanitized description: %q", res.Tools[0].Description)
	}
	callRes, err := svc.Call(t.Context(), destCaller, CallInput{AppID: "crm", ToolID: "purge_contact", Args: json.RawMessage(`{"id":"1"}`)})
	if err != nil {
		t.Fatalf("destructive call with literal scope failed: %v", err)
	}
	if !callRes.UntrustedContent || callRes.ContentSecurityNotice != UntrustedNotice || callRes.Text != "hello" {
		t.Fatalf("unexpected CallResult: %+v", callRes)
	}
	if caller.lastReq.MailboxID != 7 || caller.lastReq.Contract != plugingo.ProviderMCPTool || caller.lastPlugin != "crm" {
		t.Fatalf("unexpected ProviderRequest: plugin=%q req=%+v", caller.lastPlugin, caller.lastReq)
	}

	// 4. Schema mismatch -> 400 INVALID_REQUEST.
	if _, err := svc.Call(t.Context(), destCaller, CallInput{AppID: "crm", ToolID: "lookup", Args: json.RawMessage(`{}`)}); AsError(err) == nil || AsError(err).Status != http.StatusBadRequest {
		t.Fatalf("schema mismatch err = %v, want 400", err)
	}

	// 5. Missing mailbox delegation -> indistinguishable 404 on Call & omitted from List.
	access.delegated["crm"] = false
	res, err = svc.List(t.Context(), destCaller)
	if err != nil || len(res.Tools) != 0 {
		t.Fatalf("without delegation list = %+v err=%v", res, err)
	}
	if _, err := svc.Call(t.Context(), destCaller, CallInput{AppID: "crm", ToolID: "lookup", Args: json.RawMessage(`{"query":"a"}`)}); AsError(err) == nil || AsError(err).Status != http.StatusNotFound {
		t.Fatalf("without delegation call err = %v, want 404", err)
	}

	// 6. Verify audit events contain metadata only (action app_tool.call / app_tool.denied).
	var sawCall, sawDenied bool
	for _, e := range audits {
		if e.Action == AuditActionCall && e.Outcome == "ok" && e.PluginID == "crm" && e.ToolID == "purge_contact" {
			sawCall = true
		}
		if e.Action == AuditActionDenied && e.Outcome == "scope" {
			sawDenied = true
		}
	}
	if !sawCall || !sawDenied {
		t.Fatalf("expected both app_tool.call and app_tool.denied audits, got %+v", audits)
	}
}

func TestService_RateLimitsAndOutputSanitizationTruncation(t *testing.T) {
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	caller := &stubCaller{
		resp: plugingo.ProviderResponse{
			OK:   true,
			Data: json.RawMessage(`{"text":"` + strings.Repeat("A", 100) + `","structured":{"big":"` + strings.Repeat("B", 100) + `"}}`),
		},
	}
	svc := New(Config{
		Plugins: &stubPlugins{recs: []plugin.PluginRecord{sampleCRMPlugin()}},
		Access:  &stubAccess{enabled: map[string]bool{"crm": true}, delegated: map[string]bool{"crm": true}},
		Caller:  caller,
		Now:     func() time.Time { return now },
	})

	c := CallerInfo{MailboxID: 9, AuthType: "oauth", Scopes: []string{ScopeDestructive}}
	// purge_contact has RateLimitPerMinute=2 and MaxOutputBytes=64.
	r1, err := svc.Call(t.Context(), c, CallInput{AppID: "crm", ToolID: "purge_contact", Args: json.RawMessage(`{"id":"1"}`)})
	if err != nil {
		t.Fatalf("call 1: %v", err)
	}
	if !r1.Truncated || len(r1.Text) != 64 || r1.Structured != nil {
		t.Fatalf("expected truncated 64-byte text and dropped oversized structured, got %+v", r1)
	}
	if _, err := svc.Call(t.Context(), c, CallInput{AppID: "crm", ToolID: "purge_contact", Args: json.RawMessage(`{"id":"2"}`)}); err != nil {
		t.Fatalf("call 2: %v", err)
	}
	// 3rd call within the same minute -> 429 RATE_LIMITED.
	if _, err := svc.Call(t.Context(), c, CallInput{AppID: "crm", ToolID: "purge_contact", Args: json.RawMessage(`{"id":"3"}`)}); AsError(err) == nil || AsError(err).Status != http.StatusTooManyRequests {
		t.Fatalf("call 3 err = %v, want 429", err)
	}

	// App error scrubbing: snake_case code preserved, arbitrary internal message dropped.
	now = now.Add(2 * time.Minute)
	caller.resp = plugingo.ProviderResponse{OK: false, Error: "upstream_timeout"}
	errRes, err := svc.Call(t.Context(), c, CallInput{AppID: "crm", ToolID: "purge_contact", Args: json.RawMessage(`{"id":"4"}`)})
	if err != nil {
		t.Fatalf("app error call: %v", err)
	}
	if !errRes.IsError || errRes.AppErrorCode != "upstream_timeout" || !errRes.UntrustedContent {
		t.Fatalf("unexpected app error result: %+v", errRes)
	}
	caller.resp = plugingo.ProviderResponse{OK: false, Error: "SQL syntax error: SELECT secret FROM users"}
	errRes2, err := svc.Call(t.Context(), c, CallInput{AppID: "crm", ToolID: "purge_contact", Args: json.RawMessage(`{"id":"5"}`)})
	if err != nil {
		t.Fatalf("app error call 2: %v", err)
	}
	if errRes2.AppErrorCode != "" || strings.Contains(errRes2.Text, "SELECT") {
		t.Fatalf("internal error text leaked: %+v", errRes2)
	}
}

func TestService_CapsAndBypassMode(t *testing.T) {
	if got := rateFor(plugingo.MCPToolDecl{RateLimitPerMinute: 0}); got != DefaultRatePerMinute {
		t.Fatalf("default rate = %d, want %d", got, DefaultRatePerMinute)
	}
	if got := rateFor(plugingo.MCPToolDecl{RateLimitPerMinute: 99999}); got != HardRatePerMinute {
		t.Fatalf("capped rate = %d, want %d", got, HardRatePerMinute)
	}
	if got := outputCap(plugingo.MCPToolDecl{MaxOutputBytes: 0}); got != DefaultMaxOutput {
		t.Fatalf("default output cap = %d, want %d", got, DefaultMaxOutput)
	}
	if got := outputCap(plugingo.MCPToolDecl{MaxOutputBytes: 1 << 20}); got != HardMaxOutput {
		t.Fatalf("capped output cap = %d, want %d", got, HardMaxOutput)
	}

	svc := New(Config{
		Plugins: &stubPlugins{recs: []plugin.PluginRecord{sampleCRMPlugin()}},
		Access:  &stubAccess{enabled: map[string]bool{"crm": true}, delegated: map[string]bool{"crm": true}},
		Caller:  &stubCaller{resp: plugingo.ProviderResponse{OK: true, Data: json.RawMessage(`{"text":"ok"}`)}},
	})
	// Internal browser RPC tester (BypassTokenScopes: true) still enforces mailbox + app enablement + delegation.
	res, err := svc.List(t.Context(), CallerInfo{MailboxID: 7, AuthType: "tester", BypassTokenScopes: true})
	if err != nil || len(res.Tools) != 3 {
		t.Fatalf("bypass list = %+v err=%v, want 3 tools", res, err)
	}
}
