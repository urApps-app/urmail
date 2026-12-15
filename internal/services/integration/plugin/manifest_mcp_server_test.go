package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
)

func mcpServerManifestJSON(t *testing.T, overrides map[string]any) []byte {
	t.Helper()
	doc := map[string]any{
		"schema_version": 5,
		"kind":           "plugin",
		"id":             "urmail-mcp",
		"name":           "urMail MCP",
		"version":        "1.0.0",
		"publisher":      OfficialPublisher,
		"config_schema":  map[string]any{"type": "object"},
		"compatibility": map[string]any{
			"urmail_version": ">=2.9.0",
			"host_abi":       "^3.1.0",
			"core_sdk":       "^3.1.0",
		},
		"host_capabilities": []string{
			contracts.HostCapabilityMail,
			contracts.HostCapabilityAppTools,
			contracts.HostCapabilityWorkspace,
			contracts.HostCapabilityCollections,
		},
		"providers": map[string]any{
			"ext": map[string]any{
				contracts.ProviderMCPServer: []map[string]any{
					{
						"id":                "mcp",
						"protocol_versions": []string{"2025-03-26", "2024-11-05"},
						"timeout_ms":        30000,
					},
				},
			},
		},
	}
	for k, v := range overrides {
		if v == nil {
			delete(doc, k)
		} else {
			doc[k] = v
		}
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestValidateMCPServerManifest(t *testing.T) {
	t.Run("valid official manifest", func(t *testing.T) {
		m, err := ParseManifest(mcpServerManifestJSON(t, nil))
		if err != nil {
			t.Fatalf("ParseManifest: %v", err)
		}
		if !m.UsesMCPServer() {
			t.Fatal("UsesMCPServer = false, want true")
		}
		decl, ok := m.MCPServerDecl()
		if !ok || decl.ID != "mcp" || decl.TimeoutMS != 30000 {
			t.Fatalf("MCPServerDecl = %+v (ok=%v)", decl, ok)
		}
	})

	t.Run("rejects urmail_version floor below 2.9.0", func(t *testing.T) {
		raw := mcpServerManifestJSON(t, map[string]any{
			"compatibility": map[string]any{
				"urmail_version": ">=2.8.0",
				"host_abi":       "^3.1.0",
				"core_sdk":       "^3.1.0",
			},
		})
		if _, err := ParseManifest(raw); !errors.Is(err, ErrInvalidManifest) || !errors.Is(err, contracts.ErrMCPServerFloor) {
			t.Fatalf("expected ErrMCPServerFloor, got %v", err)
		}
	})

	t.Run("rejects core:mail@1 without >=2.9.0 floor", func(t *testing.T) {
		raw := mcpServerManifestJSON(t, map[string]any{
			"compatibility": map[string]any{
				"urmail_version": ">=2.8.0",
				"host_abi":       "^3.1.0",
				"core_sdk":       "^3.1.0",
			},
			"host_capabilities": []string{contracts.HostCapabilityMail},
			"providers":         nil,
		})
		if _, err := ParseManifest(raw); !errors.Is(err, contracts.ErrMCPServerFloor) {
			t.Fatalf("expected ErrMCPServerFloor for core:mail@1, got %v", err)
		}
	})

	t.Run("rejects multiple mcp.server@1 declarations", func(t *testing.T) {
		raw := mcpServerManifestJSON(t, map[string]any{
			"providers": map[string]any{
				"ext": map[string]any{
					contracts.ProviderMCPServer: []map[string]any{
						{"id": "mcp_one"},
						{"id": "mcp_two"},
					},
				},
			},
		})
		if _, err := ParseManifest(raw); !errors.Is(err, ErrInvalidManifest) || !strings.Contains(err.Error(), "singleton") {
			t.Fatalf("expected singleton error, got %v", err)
		}
	})

	t.Run("rejects non-official publisher", func(t *testing.T) {
		raw := mcpServerManifestJSON(t, map[string]any{
			"publisher": "third-party-dev",
		})
		if _, err := ParseManifest(raw); !errors.Is(err, ErrInvalidManifest) || !strings.Contains(err.Error(), OfficialPublisher) {
			t.Fatalf("expected official publisher error, got %v", err)
		}
	})

	t.Run("rejects binding mcp.server@1 to remote.service@1", func(t *testing.T) {
		raw := mcpServerManifestJSON(t, map[string]any{
			"scopes": []string{contracts.ScopeRemoteService},
			"providers": map[string]any{
				"ext": map[string]any{
					contracts.ProviderMCPServer: []map[string]any{
						{"id": "mcp"},
					},
					plugingo.ProviderRemoteService: []map[string]any{
						{
							"id":        "svc",
							"endpoint":  "https://mcp.example.com",
							"contracts": []string{contracts.ProviderMCPServer},
						},
					},
				},
			},
		})
		if _, err := ParseManifest(raw); !errors.Is(err, ErrInvalidManifest) || !strings.Contains(err.Error(), "WASM") {
			t.Fatalf("expected remote conflict error, got %v", err)
		}
	})

	t.Run("rejects duplicate protocol_versions", func(t *testing.T) {
		raw := mcpServerManifestJSON(t, map[string]any{
			"providers": map[string]any{
				"ext": map[string]any{
					contracts.ProviderMCPServer: []map[string]any{
						{"id": "mcp", "protocol_versions": []string{"2025-03-26", "2025-03-26"}},
					},
				},
			},
		})
		if _, err := ParseManifest(raw); !errors.Is(err, ErrInvalidManifest) || !strings.Contains(err.Error(), "duplicate protocol_version") {
			t.Fatalf("expected duplicate protocol_version error, got %v", err)
		}
	})
}

func TestResolveActiveMCPServer(t *testing.T) {
	makeRec := func(id string, enabled, approved bool, status, activeVer, publisher string, withMCP bool) PluginRecord {
		rec := PluginRecord{
			ID:                 id,
			Enabled:            enabled,
			ApprovedByOperator: approved,
			Status:             status,
			ActiveVersion:      activeVer,
			Publisher:          publisher,
			Manifest: Manifest{
				SchemaVersion: contracts.AppPlatformManifestVersion,
				ID:            id,
				Publisher:     publisher,
			},
		}
		if withMCP {
			rec.Manifest.Providers = &contracts.Providers{
				Ext: map[string][]json.RawMessage{
					contracts.ProviderMCPServer: {json.RawMessage(`{"id":"mcp","timeout_ms":45000}`)},
				},
			}
		}
		return rec
	}

	t.Run("none active returns ErrMCPServerNotFound", func(t *testing.T) {
		recs := []PluginRecord{
			makeRec("disabled-mcp", false, true, StatusRunning, "1.0.0", OfficialPublisher, true),
			makeRec("unapproved-mcp", true, false, StatusRunning, "1.0.0", OfficialPublisher, true),
			makeRec("stopped-mcp", true, true, StatusStopped, "1.0.0", OfficialPublisher, true),
			makeRec("thirdparty-mcp", true, true, StatusRunning, "1.0.0", "untrusted", true),
			makeRec("other-app", true, true, StatusRunning, "1.0.0", OfficialPublisher, false),
		}
		if _, err := ResolveActiveMCPServer(recs); !errors.Is(err, ErrMCPServerNotFound) {
			t.Fatalf("expected ErrMCPServerNotFound, got %v", err)
		}
	})

	t.Run("single active returns match", func(t *testing.T) {
		recs := []PluginRecord{
			makeRec("other-app", true, true, StatusRunning, "1.0.0", OfficialPublisher, false),
			makeRec("urmail-mcp", true, true, StatusRunning, "1.0.0", OfficialPublisher, true),
		}
		got, err := ResolveActiveMCPServer(recs)
		if err != nil {
			t.Fatalf("ResolveActiveMCPServer: %v", err)
		}
		if got.Plugin.ID != "urmail-mcp" || got.Decl.ID != "mcp" || got.Decl.TimeoutMS != 45000 {
			t.Fatalf("unexpected resolved server: %+v", got)
		}
	})

	t.Run("pending_reapproval with active_version still serves", func(t *testing.T) {
		recs := []PluginRecord{
			makeRec("urmail-mcp", true, true, StatusPendingReapproval, "1.0.0", OfficialPublisher, true),
		}
		got, err := ResolveActiveMCPServer(recs)
		if err != nil || got.Plugin.ID != "urmail-mcp" {
			t.Fatalf("expected pending_reapproval with active version to resolve, got %+v err=%v", got, err)
		}
	})

	t.Run("multiple active returns ErrMCPServerConflict", func(t *testing.T) {
		recs := []PluginRecord{
			makeRec("mcp-b", true, true, StatusRunning, "1.0.0", OfficialPublisher, true),
			makeRec("mcp-a", true, true, StatusRunning, "1.0.0", OfficialPublisher, true),
		}
		_, err := ResolveActiveMCPServer(recs)
		if !errors.Is(err, ErrMCPServerConflict) || !strings.Contains(err.Error(), "mcp-a, mcp-b") {
			t.Fatalf("expected ErrMCPServerConflict listing mcp-a, mcp-b, got %v", err)
		}
	})

	t.Run("nil store returns ErrMCPServerNotFound", func(t *testing.T) {
		if _, err := ResolveActiveMCPServerFromStore(context.Background(), nil); !errors.Is(err, ErrMCPServerNotFound) {
			t.Fatalf("expected ErrMCPServerNotFound, got %v", err)
		}
	})
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestProviderClientForwardsCallerScopeFields(t *testing.T) {
	var received plugingo.ProviderRequest
	client := ProviderClient{
		BaseURL:       "http://plugin-host.internal",
		ControlSecret: "ctrl-secret",
		HTTPClient: &http.Client{
			Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.URL.Path != "/_internal/providers/urmail-mcp" {
					t.Errorf("unexpected path %q", r.URL.Path)
				}
				if r.Header.Get("X-Internal-Secret") != "ctrl-secret" {
					t.Errorf("missing control secret")
				}
				if err := json.NewDecoder(r.Body).Decode(&received); err != nil {
					t.Errorf("decode request: %v", err)
				}
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": []string{"application/json"}},
					Body:       io.NopCloser(bytes.NewBufferString(`{"ok":true,"data":{"status":200,"body":"{}"}}`)),
				}, nil
			}),
		},
	}
	resp, err := client.Call(context.Background(), "urmail-mcp", plugingo.ProviderRequest{
		Contract:            plugingo.ProviderMCPServer,
		ID:                  "mcp",
		Operation:           "http",
		RequestID:           "req-9",
		MailboxID:           42,
		Payload:             json.RawMessage(`{"method":"POST"}`),
		CallerScopes:        []string{"mail:read", "tasks:read"},
		CallerAuthType:      "oauth",
		EnforceCallerScopes: true,
	})
	if err != nil {
		t.Fatalf("ProviderClient.Call: %v", err)
	}
	if !resp.OK {
		t.Fatalf("resp = %+v", resp)
	}
	if !received.EnforceCallerScopes || received.CallerAuthType != "oauth" ||
		!slices.Equal(received.CallerScopes, []string{"mail:read", "tasks:read"}) {
		t.Fatalf("forwarded ProviderRequest = %+v", received)
	}
}
