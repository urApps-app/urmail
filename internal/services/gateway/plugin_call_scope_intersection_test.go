package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/platform/plugincallctx"
	"github.com/bushixiucai/urmail/internal/services/integration/apptools"
	apptoolsops "github.com/bushixiucai/urmail/internal/services/integration/apptools/pluginops"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/services/workspace/mailops"
	mailpluginops "github.com/bushixiucai/urmail/internal/services/workspace/mailops/pluginops"
)

type multiPluginAccess struct {
	enabled map[string]bool
	granted map[string][]string
}

func (a *multiPluginAccess) IsEnabled(_ context.Context, _, id string, _, _ int64) (bool, error) {
	return a.enabled[id], nil
}

func (a *multiPluginAccess) HasDelegatedScopes(_ context.Context, _, _ int64, pluginID string, required []string) (bool, error) {
	got := a.granted[pluginID]
	for _, req := range required {
		if !slices.Contains(got, req) {
			return false, nil
		}
	}
	return true, nil
}

type stubAppToolsPlugins struct {
	recs []plugin.PluginRecord
}

func (s *stubAppToolsPlugins) ListPlugins(context.Context) ([]plugin.PluginRecord, error) {
	return s.recs, nil
}

type stubAppToolsCaller struct {
	resp plugingo.ProviderResponse
}

func (c *stubAppToolsCaller) Call(context.Context, string, plugingo.ProviderRequest) (plugingo.ProviderResponse, error) {
	return c.resp, nil
}

type stubMailStore struct {
	labels []mailops.LabelRecord
	known  map[string]string
}

func (s *stubMailStore) ListLabels(context.Context, int64, int64) ([]mailops.LabelRecord, error) {
	return s.labels, nil
}

func (s *stubMailStore) CheckKnownRecipients(_ context.Context, _, _ int64, addrs []string) (map[string]string, error) {
	out := make(map[string]string, len(addrs))
	for _, a := range addrs {
		if src, ok := s.known[a]; ok {
			out[a] = src
		}
	}
	return out, nil
}

type staticScopeTestAuth struct {
	ident PluginIdentity
}

func (a staticScopeTestAuth) Authenticate(context.Context, string) (PluginIdentity, error) {
	return a.ident, nil
}

func (s *stubMailStore) RecordRecentRecipients(context.Context, int64, int64, []mailops.RecipientEntry) error {
	return nil
}

func postSignedPluginCall(
	t *testing.T,
	r *gin.Engine,
	reqBody pluginCallRequest,
	claims plugincallctx.Claims,
) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(reqBody)
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}
	claims.BodySHA256 = plugincallctx.BodyHash(raw)
	tok, err := plugincallctx.Sign([]byte(testCallSecret), claims, time.Now())
	if err != nil {
		t.Fatalf("sign call context: %v", err)
	}
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/plugin/v1/call", bytes.NewReader(raw))
	req.Header.Set("Authorization", "Bearer tok")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(plugincallctx.Header, tok)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestPluginCall_ThreeWayScopeIntersection(t *testing.T) {
	const mcpPlugin = "urmail-mcp"
	allPluginScopes := []string{
		"mail:read", "mail:write", "mail:draft", "mail:send", "mail:delete",
		"workspace.calendar:read", "workspace.calendar:write", "workspace.calendar:delete",
		"workspace.contacts:read", "workspace.contacts:write", "workspace.contacts:bulk_write", "workspace.contacts:delete",
		"workspace.directory:read",
		"workspace.tasks:read", "workspace.tasks:write", "workspace.tasks:bulk_write", "workspace.tasks:delete",
		"workspace.notes:read", "workspace.notes:write", "workspace.notes:delete",
		"app_tools:call", "collections:read", "collections:write",
	}
	allCaps := []string{
		mailops.Capability,
		apptools.Capability,
		"core:workspace@1",
		"core:collections@1",
		"core:jobs@1",
		"core:broker@1",
	}

	access := &multiPluginAccess{
		enabled: map[string]bool{mcpPlugin: true, "crm": true},
		granted: map[string][]string{
			mcpPlugin: slices.Clone(allPluginScopes),
			"crm":     {contracts.ScopeMCPTool},
		},
	}

	mailSvc := mailops.New(mailops.Config{
		Store: &stubMailStore{
			labels: []mailops.LabelRecord{{ID: 1, Name: "VIP"}},
			known:  map[string]string{"bob@example.com": "contact"},
		},
	})
	mailHandler := NewMailCallHandler(mailSvc, func(_ context.Context, _, _ int64) (string, error) {
		return "alice@example.com", nil
	})

	crmRead, _ := json.Marshal(plugingo.MCPToolDecl{
		ID: "lookup", Description: "Lookup", InputSchema: json.RawMessage(`{"type":"object"}`), Risk: plugingo.MCPRiskRead,
	})
	crmDest, _ := json.Marshal(plugingo.MCPToolDecl{
		ID: "wipe", Description: "Wipe", InputSchema: json.RawMessage(`{"type":"object"}`), Risk: plugingo.MCPRiskDestructive,
	})
	safeModeActive := false
	appToolsSvc := apptools.New(apptools.Config{
		Plugins: &stubAppToolsPlugins{recs: []plugin.PluginRecord{{
			ID: "crm", Enabled: true, ApprovedByOperator: true,
			ApprovedScopes: []string{contracts.ScopeMCPTool},
			Manifest: plugin.Manifest{
				ID: "crm", SchemaVersion: contracts.AppPlatformManifestVersion,
				Providers: &contracts.Providers{Ext: map[string][]json.RawMessage{plugingo.ProviderMCPTool: {crmRead, crmDest}}},
			},
		}}},
		Access:   access,
		Caller:   &stubAppToolsCaller{resp: plugingo.ProviderResponse{OK: true, Data: json.RawMessage(`{"text":"done"}`)}},
		SafeMode: func(context.Context) (bool, error) { return safeModeActive, nil },
	})
	appToolsHandler := NewAppToolsCallHandler(appToolsSvc)

	// Stub workspace handler reusing real workspaceCallHandler.Op metadata.
	realWS := &workspaceCallHandler{}
	wsStub := &fakeCallHandler{
		capability: "core:workspace@1",
		ops:        map[string]PluginCallOpMeta{},
	}
	for _, opName := range []string{
		"calendar.events.list", "calendar.events.create", "calendar.events.delete",
		"contacts.list", "contacts.create_batch", "contacts.delete",
		"directory.people.list",
		"tasks.list", "tasks.create_batch", "tasks.delete",
		"notes.list", "notes.create", "notes.delete",
		"service.tasks.list",
	} {
		m, ok := realWS.Op(opName)
		if !ok {
			t.Fatalf("workspace op %q missing", opName)
		}
		wsStub.ops[opName] = m
	}

	realCol := &collectionsCallHandler{}
	colStub := &fakeCallHandler{capability: "core:collections@1", ops: map[string]PluginCallOpMeta{}}
	for _, opName := range []string{"query", "insert", "update", "delete"} {
		m, ok := realCol.Op(opName)
		if !ok {
			t.Fatalf("collections op %q missing", opName)
		}
		colStub.ops[opName] = m
	}

	realJobs := &jobsCallHandler{}
	jobsStub := &fakeCallHandler{capability: "core:jobs@1", ops: map[string]PluginCallOpMeta{}}
	for _, opName := range []string{"enqueue", "list"} {
		m, ok := realJobs.Op(opName)
		if !ok {
			t.Fatalf("jobs op %q missing", opName)
		}
		jobsStub.ops[opName] = m
	}

	realBroker := &brokerCallHandler{}
	brokerStub := &fakeCallHandler{capability: "core:broker@1", ops: map[string]PluginCallOpMeta{}}
	mBroker, _ := realBroker.Op("call")
	brokerStub.ops["call"] = mBroker

	reg := NewPluginCallRegistry()
	reg.Register(mailHandler)
	reg.Register(appToolsHandler)
	reg.Register(wsStub)
	reg.Register(colStub)
	reg.Register(jobsStub)
	reg.Register(brokerStub)

	gin.SetMode(gin.TestMode)
	r := gin.New()
	RegisterPluginHostRoutes(r.Group("/api/plugin/v1"), PluginHostDeps{
		Authenticator: staticScopeTestAuth{ident: PluginIdentity{
			PluginID:                 mcpPlugin,
			ApprovedScopes:           allPluginScopes,
			ApprovedHostCapabilities: allCaps,
		}},
		Calls:                   reg,
		CallAccess:              access,
		PluginHostControlSecret: testCallSecret,
	})

	baseClaims := func(scopes []string) plugincallctx.Claims {
		return plugincallctx.Claims{
			PluginID:            mcpPlugin,
			Principal:           plugincallctx.PrincipalDelegated,
			MailboxID:           77,
			CallerScopes:        scopes,
			CallerAuthType:      "oauth",
			EnforceCallerScopes: true,
		}
	}

	// 1. Zero-scope token MUST fail closed on mail, workspace, and app_tools call,
	//    while core:collections@1 and core:jobs@1 are exempt (BypassCallerTokenScopes).
	t.Run("zero scope token fail-closed except collections and jobs", func(t *testing.T) {
		for _, req := range []pluginCallRequest{
			{Capability: mailops.Capability, Op: mailops.OpLabelsList},
			{Capability: "core:workspace@1", Op: "calendar.events.list"},
			{Capability: "core:workspace@1", Op: "directory.people.list"},
			{Capability: "core:broker@1", Op: "call", RequestID: "r-brk"},
			{Capability: apptools.Capability, Op: apptools.OpCall, RequestID: "r-at", Payload: json.RawMessage(`{"app_id":"crm","tool_id":"lookup","args":{}}`)},
		} {
			w := postSignedPluginCall(t, r, req, baseClaims(nil))
			if w.Code != http.StatusForbidden {
				t.Errorf("%s/%s with zero scopes: status=%d body=%s, want 403", req.Capability, req.Op, w.Code, w.Body.String())
			}
		}
		// tools.list returns empty list when token has zero apps:* scopes.
		wList := postSignedPluginCall(t, r, pluginCallRequest{Capability: apptools.Capability, Op: apptools.OpList}, baseClaims(nil))
		if wList.Code != http.StatusOK || !bytes.Contains(wList.Body.Bytes(), []byte(`"tools":[]`)) {
			t.Errorf("app_tools tools.list zero scopes: status=%d body=%s", wList.Code, wList.Body.String())
		}
		// core:collections@1 and core:jobs@1 succeed even with zero external caller scopes.
		for _, req := range []pluginCallRequest{
			{Capability: "core:collections@1", Op: "query"},
			{Capability: "core:collections@1", Op: "insert", RequestID: "r-col-1"},
			{Capability: "core:jobs@1", Op: "enqueue", RequestID: "r-job-1"},
		} {
			w := postSignedPluginCall(t, r, req, baseClaims(nil))
			if w.Code != http.StatusOK {
				t.Errorf("%s/%s exempt check: status=%d body=%s, want 200", req.Capability, req.Op, w.Code, w.Body.String())
			}
		}
	})

	// 2. Read-only token allowed on reads, blocked on write/draft/send/delete.
	t.Run("read-only token blocked on write send delete", func(t *testing.T) {
		ro := baseClaims([]string{"mail:read", "calendar:read", "tasks:read", "notes:read", "contacts:read", "directory:read", "apps:read"})
		for _, req := range []pluginCallRequest{
			{Capability: mailops.Capability, Op: mailops.OpLabelsList},
			{Capability: mailops.Capability, Op: mailops.OpRecipientsCheckKnown, Payload: json.RawMessage(`{"addresses":["bob@example.com"]}`)},
			{Capability: "core:workspace@1", Op: "calendar.events.list"},
			{Capability: "core:workspace@1", Op: "directory.people.list"},
			{Capability: apptools.Capability, Op: apptools.OpCall, RequestID: "r-at-ro", Payload: json.RawMessage(`{"app_id":"crm","tool_id":"lookup","args":{}}`)},
		} {
			w := postSignedPluginCall(t, r, req, ro)
			if w.Code != http.StatusOK {
				t.Errorf("read-only allowed op %s/%s: status=%d body=%s", req.Capability, req.Op, w.Code, w.Body.String())
			}
		}
		for _, req := range []pluginCallRequest{
			{Capability: mailops.Capability, Op: mailops.OpLabelsApply, RequestID: "r1"},
			{Capability: mailops.Capability, Op: mailops.OpDraftsCreate, RequestID: "r2"},
			{Capability: mailops.Capability, Op: mailops.OpMessagesSend, RequestID: "r3"},
			{Capability: mailops.Capability, Op: mailops.OpMessagesDelete, RequestID: "r4"},
			{Capability: "core:workspace@1", Op: "calendar.events.create", RequestID: "r5"},
			{Capability: "core:workspace@1", Op: "calendar.events.delete", RequestID: "r6"},
			{Capability: "core:workspace@1", Op: "contacts.create_batch", RequestID: "r7"},
			{Capability: "core:workspace@1", Op: "tasks.delete", RequestID: "r8"},
			{Capability: "core:workspace@1", Op: "notes.create", RequestID: "r9"},
			{Capability: apptools.Capability, Op: apptools.OpCall, RequestID: "r10", Payload: json.RawMessage(`{"app_id":"crm","tool_id":"wipe","args":{}}`)},
		} {
			w := postSignedPluginCall(t, r, req, ro)
			if w.Code != http.StatusForbidden {
				t.Errorf("read-only blocked op %s/%s: status=%d body=%s, want 403", req.Capability, req.Op, w.Code, w.Body.String())
			}
		}
	})

	// 3. Wildcard "*" and "<domain>:*" MUST be rejected on every delete / destructive op.
	t.Run("wildcard rejected on delete and destructive", func(t *testing.T) {
		for _, wild := range [][]string{{"*"}, {"mail:*", "calendar:*", "contacts:*", "tasks:*", "notes:*", "apps:*"}} {
			wc := baseClaims(wild)
			for _, req := range []pluginCallRequest{
				{Capability: mailops.Capability, Op: mailops.OpMessagesDelete, RequestID: "wd-1"},
				{Capability: "core:workspace@1", Op: "calendar.events.delete", RequestID: "wd-2"},
				{Capability: "core:workspace@1", Op: "contacts.delete", RequestID: "wd-3"},
				{Capability: "core:workspace@1", Op: "tasks.delete", RequestID: "wd-4"},
				{Capability: "core:workspace@1", Op: "notes.delete", RequestID: "wd-5"},
				{Capability: apptools.Capability, Op: apptools.OpCall, RequestID: "wd-6", Payload: json.RawMessage(`{"app_id":"crm","tool_id":"wipe","args":{}}`)},
			} {
				w := postSignedPluginCall(t, r, req, wc)
				if w.Code != http.StatusForbidden {
					t.Errorf("wildcard %v on %s/%s: status=%d body=%s, want 403", wild, req.Capability, req.Op, w.Code, w.Body.String())
				}
			}
			// Non-delete workspace write & bulk_write still work with domain wildcard or exact write.
			wBulk := postSignedPluginCall(t, r, pluginCallRequest{Capability: "core:workspace@1", Op: "tasks.create_batch", RequestID: "wb-1"}, wc)
			if wBulk.Code != http.StatusOK {
				t.Errorf("wildcard %v on tasks.create_batch: status=%d body=%s, want 200", wild, wBulk.Code, wBulk.Body.String())
			}
		}

		// Literal scopes allow delete & destructive.
		lit := baseClaims([]string{"calendar:delete", "contacts:delete", "tasks:delete", "notes:delete", "apps:destructive"})
		for _, req := range []pluginCallRequest{
			{Capability: "core:workspace@1", Op: "calendar.events.delete", RequestID: "ld-1"},
			{Capability: "core:workspace@1", Op: "contacts.delete", RequestID: "ld-2"},
			{Capability: "core:workspace@1", Op: "tasks.delete", RequestID: "ld-3"},
			{Capability: "core:workspace@1", Op: "notes.delete", RequestID: "ld-4"},
			{Capability: apptools.Capability, Op: apptools.OpCall, RequestID: "ld-5", Payload: json.RawMessage(`{"app_id":"crm","tool_id":"wipe","args":{}}`)},
		} {
			w := postSignedPluginCall(t, r, req, lit)
			if w.Code != http.StatusOK {
				t.Errorf("literal scope on %s/%s: status=%d body=%s, want 200", req.Capability, req.Op, w.Code, w.Body.String())
			}
		}
	})

	// 4. Safe Mode blocks core:app_tools@1 tools.call with 503.
	t.Run("app_tools safe mode returns 503 on call and empty on list", func(t *testing.T) {
		safeModeActive = true
		defer func() { safeModeActive = false }()

		c := baseClaims([]string{"apps:read"})
		wList := postSignedPluginCall(t, r, pluginCallRequest{Capability: apptools.Capability, Op: apptools.OpList}, c)
		if wList.Code != http.StatusOK || !bytes.Contains(wList.Body.Bytes(), []byte(`"tools":[]`)) {
			t.Fatalf("safe mode tools.list: status=%d body=%s", wList.Code, wList.Body.String())
		}
		wCall := postSignedPluginCall(t, r, pluginCallRequest{
			Capability: apptools.Capability, Op: apptools.OpCall, RequestID: "sm-1",
			Payload: json.RawMessage(`{"app_id":"crm","tool_id":"lookup","args":{}}`),
		}, c)
		if wCall.Code != http.StatusServiceUnavailable {
			t.Fatalf("safe mode tools.call: status=%d body=%s, want 503", wCall.Code, wCall.Body.String())
		}
	})

	// 5. Any-of plugin/member scopes (recipients.check_known accepts mail:read OR mail:send).
	t.Run("any-of scope intersection across plugin member and token", func(t *testing.T) {
		// Member only granted mail:send (not mail:read), token only has mail:send.
		orig := access.granted[mcpPlugin]
		access.granted[mcpPlugin] = []string{"mail:send"}
		defer func() { access.granted[mcpPlugin] = orig }()

		wOK := postSignedPluginCall(t, r, pluginCallRequest{
			Capability: mailops.Capability, Op: mailops.OpRecipientsCheckKnown,
			Payload: json.RawMessage(`{"addresses":["bob@example.com"]}`),
		}, baseClaims([]string{"mail:send"}))
		if wOK.Code != http.StatusOK {
			t.Fatalf("recipients.check_known with mail:send: status=%d body=%s", wOK.Code, wOK.Body.String())
		}

		// Member lacks mail:read, so labels.list must still be denied even if token has mail:read.
		wDeny := postSignedPluginCall(t, r, pluginCallRequest{
			Capability: mailops.Capability, Op: mailops.OpLabelsList,
		}, baseClaims([]string{"mail:read"}))
		if wDeny.Code != http.StatusForbidden {
			t.Fatalf("labels.list without member mail:read grant: status=%d body=%s, want 403", wDeny.Code, wDeny.Body.String())
		}
	})
}

func TestMailAndAppToolsPluginOpsParity(t *testing.T) {
	mailHandler := NewMailCallHandler(nil, nil)
	canonicalMail := mailops.OpReadOnlyMap()
	if len(mailpluginops.Ops) != len(canonicalMail) {
		t.Fatalf("mailops/pluginops count = %d, want %d", len(mailpluginops.Ops), len(canonicalMail))
	}
	for op, ro := range canonicalMail {
		gotRO, ok := mailpluginops.Ops[op]
		if !ok {
			t.Errorf("mailops/pluginops missing op %q", op)
			continue
		}
		if gotRO != ro {
			t.Errorf("mailops/pluginops[%q] ReadOnly = %v, want %v", op, gotRO, ro)
		}
		meta, ok := mailHandler.Op(op)
		if !ok {
			t.Errorf("mailCallHandler.Op(%q) missing", op)
			continue
		}
		if meta.ReadOnly != ro {
			t.Errorf("mailCallHandler.Op(%q) ReadOnly = %v, want %v", op, meta.ReadOnly, ro)
		}
	}

	appToolsHandler := NewAppToolsCallHandler(nil)
	wantAppTools := map[string]bool{
		apptools.OpList: true,
		apptools.OpCall: false,
	}
	if len(apptoolsops.Ops) != len(wantAppTools) {
		t.Fatalf("apptools/pluginops count = %d, want %d", len(apptoolsops.Ops), len(wantAppTools))
	}
	for op, ro := range wantAppTools {
		gotRO, ok := apptoolsops.Ops[op]
		if !ok {
			t.Errorf("apptools/pluginops missing op %q", op)
			continue
		}
		if gotRO != ro {
			t.Errorf("apptools/pluginops[%q] ReadOnly = %v, want %v", op, gotRO, ro)
		}
		meta, ok := appToolsHandler.Op(op)
		if !ok {
			t.Errorf("appToolsCallHandler.Op(%q) missing", op)
			continue
		}
		if meta.ReadOnly != ro {
			t.Errorf("appToolsCallHandler.Op(%q) ReadOnly = %v, want %v", op, meta.ReadOnly, ro)
		}
	}
}
