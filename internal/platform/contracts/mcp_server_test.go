package contracts

import (
	"encoding/json"
	"errors"
	"slices"
	"testing"
	"time"

	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"
)

func TestMCPServerDescriptorAndHelpers(t *testing.T) {
	d, ok := BuiltinDescriptors().Lookup(ProviderMCPServer)
	if !ok {
		t.Fatalf("missing descriptor for %s", ProviderMCPServer)
	}
	if d.Kind != ContractKindProvider || d.Mode != ContractModeCallable || d.Export != MCPServerExport {
		t.Fatalf("unexpected mcp.server@1 descriptor: %+v", d)
	}
	if d.Timeout() != 30*time.Second || ProviderExport(ProviderMCPServer) != plugingo.ExportOnMCPHTTP || ProviderTimeout(ProviderMCPServer) != 30*time.Second {
		t.Fatalf("unexpected export/timeout: export=%q timeout=%v", ProviderExport(ProviderMCPServer), ProviderTimeout(ProviderMCPServer))
	}

	valid := []string{
		`{"id":"mcp"}`,
		`{"id":"mcp_main","protocol_versions":["2025-03-26","2024-11-05"],"timeout_ms":45000}`,
		`{"id":"mcp_max","timeout_ms":60000}`,
	}
	for _, raw := range valid {
		if err := ValidateAgainstSchema(d.DeclarationSchema, []byte(raw)); err != nil {
			t.Fatalf("expected valid decl %s, got err: %v", raw, err)
		}
	}

	invalid := []string{
		`{}`,
		`{"id":"Bad-ID"}`,
		`{"id":"mcp","timeout_ms":500}`,
		`{"id":"mcp","timeout_ms":60001}`,
		`{"id":"mcp","protocol_versions":[]}`,
		`{"id":"mcp","unknown":true}`,
	}
	for _, raw := range invalid {
		if err := ValidateAgainstSchema(d.DeclarationSchema, []byte(raw)); err == nil {
			t.Fatalf("expected invalid decl %s to fail schema validation", raw)
		}
	}

	p := Providers{
		Ext: map[string][]json.RawMessage{
			ProviderMCPServer: {json.RawMessage(`{"id":"mcp","protocol_versions":["2025-03-26"],"timeout_ms":45000}`)},
		},
	}
	if !p.UsesMCPServer() {
		t.Fatal("UsesMCPServer = false, want true")
	}
	decl, ok := p.MCPServerDecl()
	if !ok || decl.ID != "mcp" || MCPServerTimeout(decl) != 45*time.Second {
		t.Fatalf("MCPServerDecl = %+v (ok=%v)", decl, ok)
	}
	if !p.Declares(ProviderMCPServer, "mcp") || p.Declares(ProviderMCPServer, "other") {
		t.Fatal("Declares mismatch for mcp.server@1")
	}
	if !slices.Contains(p.CallableContracts(), ProviderMCPServer) {
		t.Fatalf("CallableContracts = %v, missing %s", p.CallableContracts(), ProviderMCPServer)
	}
	if MCPServerTimeout(plugingo.MCPServerDecl{ID: "mcp"}) != 30*time.Second {
		t.Fatal("default MCPServerTimeout should be 30s")
	}
	if MCPServerTimeout(plugingo.MCPServerDecl{ID: "mcp", TimeoutMS: 90000}) != 60*time.Second {
		t.Fatal("MCPServerTimeout should clamp to 60s")
	}

	// AccessEntries must reflect timeout_ms and protocol_versions changes.
	e1 := (&Providers{Ext: map[string][]json.RawMessage{
		ProviderMCPServer: {json.RawMessage(`{"id":"mcp","protocol_versions":["2025-03-26"],"timeout_ms":30000}`)},
	}}).AccessEntries(nil)
	e2 := (&Providers{Ext: map[string][]json.RawMessage{
		ProviderMCPServer: {json.RawMessage(`{"id":"mcp","protocol_versions":["2025-03-26"],"timeout_ms":60000}`)},
	}}).AccessEntries(nil)
	if slices.Equal(e1, e2) {
		t.Fatalf("changing timeout_ms must change AccessEntries: %v vs %v", e1, e2)
	}
}

func TestMCPHostCapabilitiesVersionGating(t *testing.T) {
	c290 := CurrentCoreContracts("2.9.0")
	if len(c290.HostCapabilities) != 10 {
		t.Fatalf("2.9.0 len(HostCapabilities) = %d, want 10", len(c290.HostCapabilities))
	}
	for _, id := range MCPHostCapabilities() {
		got, ok := c290.HostCapabilities[id]
		if !ok || got.State != StateActive || got.Placeholder {
			t.Fatalf("2.9.0 host capability %s = %+v (ok=%v)", id, got, ok)
		}
	}

	c280 := CurrentCoreContracts("2.8.0")
	if len(c280.HostCapabilities) != 8 {
		t.Fatalf("2.8.0 len(HostCapabilities) = %d, want 8", len(c280.HostCapabilities))
	}
	for _, id := range MCPHostCapabilities() {
		if _, ok := c280.HostCapabilities[id]; ok {
			t.Fatalf("2.8.0 must not advertise %s", id)
		}
	}

	c270 := CurrentCoreContracts("2.7.0")
	for _, id := range MCPHostCapabilities() {
		if _, ok := c270.HostCapabilities[id]; ok {
			t.Fatalf("2.7.0 must not advertise %s", id)
		}
	}

	if err := ValidateMCPServerFloor(">=2.9.0", []string{ProviderMCPServer}); err != nil {
		t.Fatalf("ValidateMCPServerFloor(>=2.9.0): %v", err)
	}
	if err := ValidateMCPServerFloor(">=2.8.0", []string{ProviderMCPServer}); !errors.Is(err, ErrMCPServerFloor) {
		t.Fatalf("ValidateMCPServerFloor(>=2.8.0) = %v, want ErrMCPServerFloor", err)
	}
	if err := ValidateMCPServerFloor(">=2.7.0", []string{ProviderMCPServer}); !errors.Is(err, ErrMCPServerFloor) {
		t.Fatalf("ValidateMCPServerFloor(>=2.7.0) = %v, want ErrMCPServerFloor", err)
	}
	if err := ValidateMCPServerFloor("", []string{HostCapabilityMail}); !errors.Is(err, ErrMCPServerFloor) {
		t.Fatalf("ValidateMCPServerFloor('') = %v, want ErrMCPServerFloor", err)
	}
}
