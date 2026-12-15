package plugin

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"

	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
)

// Sentinel errors for the singleton mcp.server@1 contract.
var (
	// ErrMCPServerOfficialOnly is returned when a non-official or unsigned package
	// attempts to declare mcp.server@1.
	ErrMCPServerOfficialOnly = errors.New("plugin: mcp.server@1 requires an official signed package")
	// ErrMCPServerNotFound is returned when no active plugin provides mcp.server@1.
	ErrMCPServerNotFound = errors.New("plugin: no active mcp.server@1 provider plugin")
	// ErrMCPServerConflict is returned when more than one active plugin provides mcp.server@1.
	ErrMCPServerConflict = errors.New("plugin: multiple active mcp.server@1 provider plugins")
)

// UsesMCPServer reports whether the manifest declares the singleton mcp.server@1 provider.
func (m Manifest) UsesMCPServer() bool {
	return m.Providers != nil && m.Providers.UsesMCPServer()
}

// MCPServerDecls returns all mcp.server@1 declarations in the manifest.
func (m Manifest) MCPServerDecls() []plugingo.MCPServerDecl {
	if m.Providers == nil {
		return nil
	}
	return m.Providers.MCPServers()
}

// MCPServerDecl returns the singleton mcp.server@1 declaration, if present.
func (m Manifest) MCPServerDecl() (plugingo.MCPServerDecl, bool) {
	if m.Providers == nil {
		return plugingo.MCPServerDecl{}, false
	}
	return m.Providers.MCPServerDecl()
}

func mcpServerFeaturesUsed(m *Manifest) []string {
	var used []string
	if m.UsesMCPServer() {
		used = append(used, "providers.ext "+contracts.ProviderMCPServer)
	}
	for _, capID := range m.HostCapabilities {
		if contracts.IsMCPHostCapability(capID) {
			used = append(used, "host_capabilities "+capID)
		}
	}
	return used
}

func validateMCPServerManifest(m *Manifest) error {
	urmailRange := ""
	if m.Compatibility != nil {
		urmailRange = m.Compatibility.UrmailVersion
	}
	if err := contracts.ValidateMCPServerFloor(urmailRange, mcpServerFeaturesUsed(m)); err != nil {
		return fmt.Errorf("%w: %w", ErrInvalidManifest, err)
	}
	if !m.UsesMCPServer() {
		return nil
	}
	raws := m.Providers.Ext[contracts.ProviderMCPServer]
	if len(raws) > contracts.MaxMCPServerDeclsPerApp {
		return fmt.Errorf("%w: providers.ext[%q] is a singleton contract and may declare at most %d entry (got %d)",
			ErrInvalidManifest, contracts.ProviderMCPServer, contracts.MaxMCPServerDeclsPerApp, len(raws))
	}
	if pub := strings.TrimSpace(m.Publisher); pub != "" && pub != OfficialPublisher {
		return fmt.Errorf("%w: providers.ext[%q] is restricted to publisher %q (got %q)",
			ErrInvalidManifest, contracts.ProviderMCPServer, OfficialPublisher, pub)
	}
	for _, rs := range m.RemoteServiceDecls() {
		if slices.Contains(rs.Contracts, contracts.ProviderMCPServer) {
			return fmt.Errorf("%w: remote service %q cannot bind %q (must run in WASM)",
				ErrInvalidManifest, rs.ID, contracts.ProviderMCPServer)
		}
	}
	for _, decl := range m.MCPServerDecls() {
		seen := make(map[string]struct{}, len(decl.ProtocolVersions))
		for _, v := range decl.ProtocolVersions {
			if _, dup := seen[v]; dup {
				return fmt.Errorf("%w: providers.ext[%q] (%s): duplicate protocol_version %q",
					ErrInvalidManifest, contracts.ProviderMCPServer, decl.ID, v)
			}
			seen[v] = struct{}{}
		}
	}
	return nil
}

// ActiveMCPServer identifies the single active plugin serving mcp.server@1.
type ActiveMCPServer struct {
	Plugin PluginRecord
	Decl   plugingo.MCPServerDecl
}

// MCPServerSource abstracts listing installed plugins for resolving the active
// mcp.server@1 provider. *PGStore and *Service both satisfy it.
type MCPServerSource interface {
	ListPlugins(ctx context.Context) ([]PluginRecord, error)
}

func isMCPServerStatusActive(rec PluginRecord) bool {
	if rec.Status == StatusRunning {
		return true
	}
	return rec.Status == StatusPendingReapproval && strings.TrimSpace(rec.ActiveVersion) != ""
}

// ResolveActiveMCPServer finds the single active (enabled, operator-approved,
// running, official) plugin providing mcp.server@1 among recs.
// It returns ErrMCPServerNotFound if none is active, or ErrMCPServerConflict
// if more than one active plugin declares mcp.server@1.
func ResolveActiveMCPServer(recs []PluginRecord) (ActiveMCPServer, error) {
	var matches []ActiveMCPServer
	for _, rec := range recs {
		if !rec.Enabled || !rec.ApprovedByOperator || !isMCPServerStatusActive(rec) {
			continue
		}
		if rec.Manifest.SchemaVersion != contracts.AppPlatformManifestVersion || !rec.Manifest.UsesMCPServer() {
			continue
		}
		if pub := strings.TrimSpace(rec.Publisher); pub != "" && pub != OfficialPublisher {
			continue
		}
		decl, ok := rec.Manifest.MCPServerDecl()
		if !ok {
			continue
		}
		matches = append(matches, ActiveMCPServer{Plugin: rec, Decl: decl})
	}
	switch len(matches) {
	case 0:
		return ActiveMCPServer{}, ErrMCPServerNotFound
	case 1:
		return matches[0], nil
	default:
		ids := make([]string, len(matches))
		for i, m := range matches {
			ids[i] = m.Plugin.ID
		}
		sort.Strings(ids)
		return ActiveMCPServer{}, fmt.Errorf("%w: %s", ErrMCPServerConflict, strings.Join(ids, ", "))
	}
}

// ResolveActiveMCPServerFromStore lists installed plugins from src and resolves
// the single active mcp.server@1 provider.
func ResolveActiveMCPServerFromStore(ctx context.Context, src MCPServerSource) (ActiveMCPServer, error) {
	if src == nil {
		return ActiveMCPServer{}, ErrMCPServerNotFound
	}
	recs, err := src.ListPlugins(ctx)
	if err != nil {
		return ActiveMCPServer{}, err
	}
	return ResolveActiveMCPServer(recs)
}
