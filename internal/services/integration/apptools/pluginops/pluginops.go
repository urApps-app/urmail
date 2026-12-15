// Package pluginops registers the forwarded core:app_tools@1 host_call
// operations with the plugin host process (cmd/urmail-plugin-host).
//
// The plugin host only needs op names and ReadOnly flags; full 4-layer
// authorization, rate limiting, Safe Mode checks, and ProviderClient dispatch
// live in the gateway. This package intentionally avoids importing apptools or
// database packages. Parity with appToolsCallHandler.Op is verified by gateway
// tests.
package pluginops

import "github.com/bushixiucai/urmail/internal/pluginhost"

// Ops lists all core:app_tools@1 operations (op name -> ReadOnly).
var Ops = map[string]bool{
	"tools.list": true,
	"tools.call": false,
}

// All returns the HostCallOpMeta table registered with pluginhost.
func All() map[string]pluginhost.HostCallOpMeta {
	out := make(map[string]pluginhost.HostCallOpMeta, len(Ops))
	for name, readOnly := range Ops {
		out[name] = pluginhost.HostCallOpMeta{ReadOnly: readOnly}
	}
	return out
}

func init() {
	pluginhost.RegisterForwardedOps(pluginhost.HostCapAppTools, All())
}
