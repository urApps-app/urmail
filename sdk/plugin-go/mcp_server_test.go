package plugingo

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"
)

func TestMCPHTTPPayloadAndProviderRequestRoundTrip(t *testing.T) {
	in := MCPHTTPRequest{
		Method: http.MethodPost,
		Headers: MCPHTTPHeaders{
			ContentType:        "application/json",
			Accept:             "application/json, text/event-stream",
			MCPSessionID:       "sess_123",
			MCPProtocolVersion: "2025-03-26",
			LastEventID:        "evt_1",
			Origin:             "https://claude.ai",
		},
		Body: `{"jsonrpc":"2.0","id":1,"method":"ping"}`,
		Principal: MCPPrincipal{
			MailboxID:      42,
			MailboxAddress: "alice@example.com",
			AuthType:       "oauth",
			Scopes:         []string{"mail:read", "calendar:read"},
		},
		SiteBaseURL: "https://mail.example.com",
	}
	payload, err := json.Marshal(in)
	if err != nil {
		t.Fatalf("marshal MCPHTTPRequest: %v", err)
	}

	req := ProviderRequest{
		Contract:            ProviderMCPServer,
		ID:                  "mcp",
		Operation:           "http",
		RequestID:           "req-1",
		MailboxID:           42,
		Payload:             payload,
		CallerScopes:        []string{"mail:read", "calendar:read"},
		CallerAuthType:      "oauth",
		EnforceCallerScopes: true,
	}
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatalf("marshal ProviderRequest: %v", err)
	}

	var gotReq ProviderRequest
	if err := json.Unmarshal(raw, &gotReq); err != nil {
		t.Fatalf("unmarshal ProviderRequest: %v", err)
	}
	if !gotReq.EnforceCallerScopes || gotReq.CallerAuthType != "oauth" || !slices.Equal(gotReq.CallerScopes, []string{"mail:read", "calendar:read"}) {
		t.Fatalf("unexpected caller scope fields: %+v", gotReq)
	}

	var gotHTTP MCPHTTPRequest
	if err := json.Unmarshal(gotReq.Payload, &gotHTTP); err != nil {
		t.Fatalf("unmarshal MCPHTTPRequest: %v", err)
	}
	if gotHTTP.Method != http.MethodPost || gotHTTP.Headers.MCPSessionID != "sess_123" ||
		gotHTTP.Principal.MailboxAddress != "alice@example.com" || gotHTTP.SiteBaseURL != "https://mail.example.com" {
		t.Fatalf("unexpected MCPHTTPRequest: %+v", gotHTTP)
	}

	resp := MCPHTTPResponse{
		Status:  200,
		Headers: map[string]string{"Content-Type": "application/json", "Mcp-Session-Id": "sess_123"},
		Body:    `{"jsonrpc":"2.0","id":1,"result":{}}`,
	}
	respRaw, err := json.Marshal(resp)
	if err != nil {
		t.Fatalf("marshal MCPHTTPResponse: %v", err)
	}
	var gotResp MCPHTTPResponse
	if err := json.Unmarshal(respRaw, &gotResp); err != nil {
		t.Fatalf("unmarshal MCPHTTPResponse: %v", err)
	}
	if gotResp.Status != 200 || gotResp.Headers["Mcp-Session-Id"] != "sess_123" || gotResp.Body != resp.Body {
		t.Fatalf("unexpected MCPHTTPResponse: %+v", gotResp)
	}
}

func TestMailAndAppToolsHostCallWrappers(t *testing.T) {
	var seen []HostCallRequest
	prevTransport := hostCallTransport
	prevRand := hostRandomSource
	t.Cleanup(func() {
		hostCallTransport = prevTransport
		hostRandomSource = prevRand
	})
	hostRandomSource = func(n int) []byte {
		b := make([]byte, n)
		for i := range b {
			b[i] = byte(i + 1)
		}
		return b
	}
	hostCallTransport = func(raw []byte) ([]byte, error) {
		var r HostCallRequest
		if err := json.Unmarshal(raw, &r); err != nil {
			t.Fatalf("unmarshal host call: %v", err)
		}
		seen = append(seen, r)
		return json.Marshal(HostCallResponse{
			OK:        true,
			Data:      json.RawMessage(`{"ok":true}`),
			RequestID: r.RequestID,
		})
	}

	var out map[string]bool
	if err := MailCall(MailOpFoldersList, nil, &out); err != nil || !out["ok"] {
		t.Fatalf("MailCall: err=%v out=%v", err, out)
	}
	if err := MailCallWithRequestID("rid-1", MailOpDraftsCreate, map[string]string{"subject": "hi"}, &out); err != nil {
		t.Fatalf("MailCallWithRequestID: %v", err)
	}
	if err := MailCallForMailbox("rid-2", 9, MailOpMessagesSearch, map[string]string{"q": "hello"}, &out); err != nil {
		t.Fatalf("MailCallForMailbox: %v", err)
	}
	if err := AppToolsCall(AppToolsOpList, nil, &out); err != nil {
		t.Fatalf("AppToolsCall: %v", err)
	}
	if err := AppToolsCallWithRequestID("rid-3", AppToolsOpCall, map[string]string{"tool": "a.b"}, &out); err != nil {
		t.Fatalf("AppToolsCallWithRequestID: %v", err)
	}
	if err := AppToolsCallForMailbox("rid-4", 11, AppToolsOpList, nil, &out); err != nil {
		t.Fatalf("AppToolsCallForMailbox: %v", err)
	}

	if len(seen) != 6 {
		t.Fatalf("seen %d calls, want 6", len(seen))
	}
	if seen[0].Capability != HostCapMail || seen[0].Op != MailOpFoldersList || seen[0].RequestID == "" {
		t.Fatalf("call 0: %+v", seen[0])
	}
	if seen[1].Capability != HostCapMail || seen[1].Op != MailOpDraftsCreate || seen[1].RequestID != "rid-1" {
		t.Fatalf("call 1: %+v", seen[1])
	}
	if seen[2].Capability != HostCapMail || seen[2].Op != MailOpMessagesSearch || seen[2].MailboxID != 9 {
		t.Fatalf("call 2: %+v", seen[2])
	}
	if seen[3].Capability != HostCapAppTools || seen[3].Op != AppToolsOpList {
		t.Fatalf("call 3: %+v", seen[3])
	}
	if seen[4].Capability != HostCapAppTools || seen[4].Op != AppToolsOpCall || seen[4].RequestID != "rid-3" {
		t.Fatalf("call 4: %+v", seen[4])
	}
	if seen[5].Capability != HostCapAppTools || seen[5].Op != AppToolsOpList || seen[5].MailboxID != 11 {
		t.Fatalf("call 5: %+v", seen[5])
	}
}
