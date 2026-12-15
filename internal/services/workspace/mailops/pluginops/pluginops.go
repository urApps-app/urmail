// Package pluginops registers the forwarded core:mail@1 host_call operations
// with the plugin host process (cmd/urmail-plugin-host).
//
// The plugin host only needs op names and ReadOnly flags (for sync-hook gating
// and write request_id requirements); full authorization and IMAP/SMTP
// execution live in the gateway. This package intentionally avoids importing
// mailops or database packages so the plugin-host binary stays lean. Parity
// with mailops.OpSpecs and mailCallHandler.Op is verified by gateway tests.
package pluginops

import "github.com/bushixiucai/urmail/internal/pluginhost"

// Ops lists all core:mail@1 operations (op name -> ReadOnly).
var Ops = map[string]bool{
	"folders.list":           true,
	"messages.search":        true,
	"messages.get":           true,
	"threads.get":            true,
	"labels.list":            true,
	"labels.apply":           false,
	"messages.move":          false,
	"drafts.create":          false,
	"recipients.check_known": true,
	"messages.send":          false,
	"messages.delete":        false,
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
	pluginhost.RegisterForwardedOps(pluginhost.HostCapMail, All())
}
