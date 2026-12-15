package contracts

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"
)

// Singleton MCP Server provider contract (mcp.server@1) and its companion
// host_call capabilities (core:mail@1, core:app_tools@1), introduced in 2.9.0.
const (
	// ProviderMCPServer is the singleton provider contract for hosting /mcp.
	ProviderMCPServer = plugingo.ProviderMCPServer
	// MCPServerExport is the WASM export invoked for mcp.server@1 requests.
	MCPServerExport = plugingo.ExportOnMCPHTTP
	// MCPServerMinCoreVersion is the minimum core version supporting mcp.server@1,
	// core:mail@1, and core:app_tools@1.
	MCPServerMinCoreVersion = "2.9.0"

	// MCPServerDefaultTimeoutMS is the default per-request budget for on_mcp_http.
	MCPServerDefaultTimeoutMS = 30_000
	// MCPServerMinTimeoutMS is the minimum configurable timeout_ms for mcp.server@1.
	MCPServerMinTimeoutMS = 1_000
	// MCPServerMaxTimeoutMS is the hard upper bound for mcp.server@1 timeout_ms.
	MCPServerMaxTimeoutMS = 60_000
	// MaxMCPServerDeclsPerApp enforces at most one mcp.server@1 entry per manifest.
	MaxMCPServerDeclsPerApp = 1
)

// MCPServerContractIDs returns the MCP server provider contract IDs (providers.ext).
func MCPServerContractIDs() []string {
	return []string{ProviderMCPServer}
}

// MCPHostCapabilities returns the host_call capabilities added alongside mcp.server@1.
func MCPHostCapabilities() []string {
	return []string{HostCapabilityMail, HostCapabilityAppTools}
}

// IsMCPHostCapability reports whether id is one of the 2.9.0 MCP host capabilities.
func IsMCPHostCapability(id string) bool {
	return slices.Contains(MCPHostCapabilities(), id)
}

const mcpServerDeclSchema = `{
  "type": "object",
  "required": ["id"],
  "additionalProperties": false,
  "properties": {
    "id": {"type": "string", "pattern": "^[a-z][a-z0-9_]{0,39}$"},
    "protocol_versions": {
      "type": "array",
      "minItems": 1,
      "maxItems": 8,
      "items": {"type": "string", "minLength": 1, "maxLength": 32, "pattern": "^[0-9A-Za-z._-]+$"}
    },
    "timeout_ms": {"type": "integer", "minimum": 1000, "maximum": 60000}
  }
}`

// mcpServerDescriptors returns the builtin overlay descriptor for mcp.server@1.
func mcpServerDescriptors() []ContractDescriptor {
	return []ContractDescriptor{
		{
			ID:                ProviderMCPServer,
			Kind:              ContractKindProvider,
			Mode:              ContractModeCallable,
			Export:            MCPServerExport,
			TimeoutMS:         MCPServerDefaultTimeoutMS,
			DeclarationSchema: json.RawMessage(mcpServerDeclSchema),
			Status:            StateActive,
		},
	}
}

// ErrMCPServerFloor indicates a manifest uses mcp.server@1 or its 2.9.0 host
// capabilities without excluding cores older than MCPServerMinCoreVersion.
var ErrMCPServerFloor = errors.New("contracts: manifest uses mcp.server@1 / 2.9.0 capabilities newer than its urmail_version floor")

// ValidateMCPServerFloor verifies that any manifest using mcp.server@1,
// core:mail@1, or core:app_tools@1 sets compatibility.urmail_version >= 2.9.0.
func ValidateMCPServerFloor(urmailVersionRange string, used []string) error {
	if len(used) == 0 {
		return nil
	}
	list := strings.Join(used, ", ")
	if strings.TrimSpace(urmailVersionRange) == "" {
		return fmt.Errorf("%w: %s require compatibility.urmail_version \">=%s\" or higher", ErrMCPServerFloor, list, MCPServerMinCoreVersion)
	}
	ok, err := RangeExcludesBelow(urmailVersionRange, MCPServerMinCoreVersion)
	if err != nil {
		return fmt.Errorf("compatibility.urmail_version %q: %w", urmailVersionRange, err)
	}
	if !ok {
		return fmt.Errorf("%w: %s require compatibility.urmail_version to exclude cores older than %s (got %q)",
			ErrMCPServerFloor, list, MCPServerMinCoreVersion, urmailVersionRange)
	}
	return nil
}

// MCPServers parses providers.ext["mcp.server@1"]. Invalid entries are skipped
// (manifest validation rejects them at install time).
func (p Providers) MCPServers() []plugingo.MCPServerDecl {
	raws := p.Ext[ProviderMCPServer]
	out := make([]plugingo.MCPServerDecl, 0, len(raws))
	for _, raw := range raws {
		var d plugingo.MCPServerDecl
		if err := json.Unmarshal(raw, &d); err != nil || d.ID == "" {
			continue
		}
		out = append(out, d)
	}
	return out
}

// MCPServerDecl returns the declared singleton mcp.server@1 entry, if any.
func (p Providers) MCPServerDecl() (plugingo.MCPServerDecl, bool) {
	decls := p.MCPServers()
	if len(decls) == 0 {
		return plugingo.MCPServerDecl{}, false
	}
	return decls[0], true
}

// UsesMCPServer reports whether the providers block declares mcp.server@1.
func (p Providers) UsesMCPServer() bool {
	return len(p.Ext[ProviderMCPServer]) > 0
}

// MCPServerTimeout returns the effective timeout for a declared mcp.server@1
// provider, defaulting to 30s and clamped to [1s, 60s].
func MCPServerTimeout(d plugingo.MCPServerDecl) time.Duration {
	if d.TimeoutMS <= 0 {
		return time.Duration(MCPServerDefaultTimeoutMS) * time.Millisecond
	}
	ms := min(max(d.TimeoutMS, MCPServerMinTimeoutMS), MCPServerMaxTimeoutMS)
	return time.Duration(ms) * time.Millisecond
}

// mcpServerAccessEntry builds a content-sensitive permission diff entry for
// mcp.server@1 declarations so timeout or protocol changes trigger re-approval.
func mcpServerAccessEntry(contract string, raw json.RawMessage) (string, bool) {
	if contract != ProviderMCPServer {
		return "", false
	}
	var d plugingo.MCPServerDecl
	if json.Unmarshal(raw, &d) != nil || d.ID == "" {
		return "", false
	}
	vers := slices.Clone(d.ProtocolVersions)
	slices.Sort(vers)
	return "ext:" + contract + ":" + d.ID + ":" + strings.Join(vers, ",") + ":" + strconv.Itoa(d.TimeoutMS), true
}
