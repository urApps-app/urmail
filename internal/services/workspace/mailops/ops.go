// Package mailops implements the core:mail@1 host_call capability for plugins.
//
// All IMAP access uses Dovecot master-user loopback login (mailbox.MasterUserDialer)
// scoped strictly to the authenticated member mailbox, and SMTP submission uses
// master-user SASL (mailbox.MasterSubmitter) — eliminating any dependency on
// integration.plugin_account_links.
package mailops

import "slices"

// Capability is the host_call capability identifier for member mail operations.
const Capability = "core:mail@1"

// Supported core:mail@1 operation names.
const (
	OpFoldersList          = "folders.list"
	OpMessagesSearch       = "messages.search"
	OpMessagesGet          = "messages.get"
	OpThreadsGet           = "threads.get"
	OpLabelsList           = "labels.list"
	OpLabelsApply          = "labels.apply"
	OpMessagesMove         = "messages.move"
	OpDraftsCreate         = "drafts.create"
	OpRecipientsCheckKnown = "recipients.check_known"
	OpMessagesSend         = "messages.send"
	OpMessagesDelete       = "messages.delete"
)

// Mail permission scopes used by plugins and calling tokens.
const (
	ScopeMailRead   = "mail:read"
	ScopeMailWrite  = "mail:write"
	ScopeMailDraft  = "mail:draft"
	ScopeMailSend   = "mail:send"
	ScopeMailDelete = "mail:delete"
)

// OpSpec describes authorization and execution metadata for one core:mail@1 op.
// When PluginScopes or CallerScopes contains multiple entries, holding any one
// of them satisfies that side of the scope check (e.g. mail:draft | mail:write).
type OpSpec struct {
	Name                string
	ReadOnly            bool
	HighRisk            bool
	PluginScopes        []string
	CallerScopes        []string
	NoWildcardForCaller bool
}

// OpSpecs is the canonical operation table for core:mail@1.
var OpSpecs = map[string]OpSpec{
	OpFoldersList: {
		Name:         OpFoldersList,
		ReadOnly:     true,
		PluginScopes: []string{ScopeMailRead},
		CallerScopes: []string{ScopeMailRead},
	},
	OpMessagesSearch: {
		Name:         OpMessagesSearch,
		ReadOnly:     true,
		PluginScopes: []string{ScopeMailRead},
		CallerScopes: []string{ScopeMailRead},
	},
	OpMessagesGet: {
		Name:         OpMessagesGet,
		ReadOnly:     true,
		PluginScopes: []string{ScopeMailRead},
		CallerScopes: []string{ScopeMailRead},
	},
	OpThreadsGet: {
		Name:         OpThreadsGet,
		ReadOnly:     true,
		PluginScopes: []string{ScopeMailRead},
		CallerScopes: []string{ScopeMailRead},
	},
	OpLabelsList: {
		Name:         OpLabelsList,
		ReadOnly:     true,
		PluginScopes: []string{ScopeMailRead},
		CallerScopes: []string{ScopeMailRead},
	},
	OpLabelsApply: {
		Name:         OpLabelsApply,
		ReadOnly:     false,
		PluginScopes: []string{ScopeMailWrite},
		CallerScopes: []string{ScopeMailWrite},
	},
	OpMessagesMove: {
		Name:         OpMessagesMove,
		ReadOnly:     false,
		PluginScopes: []string{ScopeMailWrite},
		CallerScopes: []string{ScopeMailWrite},
	},
	OpDraftsCreate: {
		Name:         OpDraftsCreate,
		ReadOnly:     false,
		PluginScopes: []string{ScopeMailDraft, ScopeMailWrite},
		CallerScopes: []string{ScopeMailDraft, ScopeMailWrite},
	},
	OpRecipientsCheckKnown: {
		Name:         OpRecipientsCheckKnown,
		ReadOnly:     true,
		PluginScopes: []string{ScopeMailRead, ScopeMailSend},
		CallerScopes: []string{ScopeMailRead, ScopeMailSend},
	},
	OpMessagesSend: {
		Name:         OpMessagesSend,
		ReadOnly:     false,
		HighRisk:     true,
		PluginScopes: []string{ScopeMailSend},
		CallerScopes: []string{ScopeMailSend},
	},
	OpMessagesDelete: {
		Name:                OpMessagesDelete,
		ReadOnly:            false,
		HighRisk:            true,
		PluginScopes:        []string{ScopeMailDelete},
		CallerScopes:        []string{ScopeMailDelete},
		NoWildcardForCaller: true,
	},
}

// LookupOp returns a defensive copy of the OpSpec for name.
func LookupOp(name string) (OpSpec, bool) {
	spec, ok := OpSpecs[name]
	if !ok {
		return OpSpec{}, false
	}
	spec.PluginScopes = slices.Clone(spec.PluginScopes)
	spec.CallerScopes = slices.Clone(spec.CallerScopes)
	return spec, true
}

// OpReadOnlyMap returns a lightweight op-name -> readOnly map suitable for
// registering forwarded ops in pluginhost without importing mailops's runtime
// dependencies into the plugin-host binary.
func OpReadOnlyMap() map[string]bool {
	out := make(map[string]bool, len(OpSpecs))
	for name, spec := range OpSpecs {
		out[name] = spec.ReadOnly
	}
	return out
}
