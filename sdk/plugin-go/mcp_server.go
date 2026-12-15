package plugingo

// Singleton MCP Server provider contract (mcp.server@1) and core host_call
// capabilities used by MCP plugins (core:mail@1 and core:app_tools@1).
const (
	// ProviderMCPServer declares the singleton MCP Streamable HTTP server provider
	// under providers.ext["mcp.server@1"]. Official signed packages only.
	ProviderMCPServer = "mcp.server@1"

	// ExportOnMCPHTTP is the WASM export invoked by the core /mcp gateway for
	// mcp.server@1 requests.
	ExportOnMCPHTTP = "on_mcp_http"

	// HostCapMail is the host_call capability for member mailbox operations.
	HostCapMail = "core:mail@1"

	// HostCapAppTools is the host_call capability for discovering and invoking
	// other plugins' mcp.tool@1 declarations through the core security broker.
	HostCapAppTools = "core:app_tools@1"
)

// Operations exposed by core:mail@1 via HostCall.
const (
	MailOpFoldersList          = "folders.list"
	MailOpMessagesSearch       = "messages.search"
	MailOpMessagesGet          = "messages.get"
	MailOpThreadsGet           = "threads.get"
	MailOpLabelsList           = "labels.list"
	MailOpLabelsApply          = "labels.apply"
	MailOpMessagesMove         = "messages.move"
	MailOpDraftsCreate         = "drafts.create"
	MailOpRecipientsCheckKnown = "recipients.check_known"
	MailOpMessagesSend         = "messages.send"
	MailOpMessagesDelete       = "messages.delete"
)

// Operations exposed by core:app_tools@1 via HostCall.
const (
	AppToolsOpList = "tools.list"
	AppToolsOpCall = "tools.call"
)

// MCPServerDecl is the declaration object under providers.ext["mcp.server@1"].
type MCPServerDecl struct {
	ID               string   `json:"id"`
	ProtocolVersions []string `json:"protocol_versions,omitempty"`
	TimeoutMS        int      `json:"timeout_ms,omitempty"`
}

// MCPPrincipal describes the authenticated member principal forwarded by the
// core /mcp gateway inside MCPHTTPRequest.
type MCPPrincipal struct {
	MailboxID      int64    `json:"mailbox_id"`
	MailboxAddress string   `json:"mailbox_address"`
	AuthType       string   `json:"auth_type"`
	Scopes         []string `json:"scopes"`
}

// MCPHTTPHeaders carries the explicitly allowlisted MCP Streamable HTTP
// request headers forwarded by the core /mcp gateway.
type MCPHTTPHeaders struct {
	ContentType        string `json:"content_type,omitempty"`
	Accept             string `json:"accept,omitempty"`
	MCPSessionID       string `json:"mcp_session_id,omitempty"`
	MCPProtocolVersion string `json:"mcp_protocol_version,omitempty"`
	LastEventID        string `json:"last_event_id,omitempty"`
	Origin             string `json:"origin,omitempty"`
}

// MCPHTTPRequest is the typed ProviderRequest.Payload delivered to on_mcp_http.
type MCPHTTPRequest struct {
	Method      string         `json:"method"`
	Headers     MCPHTTPHeaders `json:"headers"`
	Body        string         `json:"body,omitempty"`
	Principal   MCPPrincipal   `json:"principal"`
	SiteBaseURL string         `json:"site_base_url,omitempty"`
}

// MCPHTTPResponse is the typed ProviderResponse.Data returned by on_mcp_http.
type MCPHTTPResponse struct {
	Status  int               `json:"status"`
	Headers map[string]string `json:"headers,omitempty"`
	Body    string            `json:"body,omitempty"`
}

// MailCall invokes a core:mail@1 operation with an auto-generated request_id.
func MailCall(op string, payload, out any) error {
	return HostCall(HostCapMail, op, payload, out)
}

// MailCallWithRequestID invokes a core:mail@1 operation using an explicit
// idempotency request_id.
func MailCallWithRequestID(requestID, op string, payload, out any) error {
	return HostCallWithRequestID(requestID, HostCapMail, op, payload, out)
}

// MailCallForMailbox invokes a core:mail@1 operation as an app-initiated call
// targeting mailboxID (for example from an authenticated mailbox RPC bridge).
func MailCallForMailbox(requestID string, mailboxID int64, op string, payload, out any) error {
	return HostCallForMailbox(requestID, mailboxID, HostCapMail, op, payload, out)
}

// AppToolsCall invokes a core:app_tools@1 operation with an auto-generated request_id.
func AppToolsCall(op string, payload, out any) error {
	return HostCall(HostCapAppTools, op, payload, out)
}

// AppToolsCallWithRequestID invokes a core:app_tools@1 operation using an
// explicit idempotency request_id.
func AppToolsCallWithRequestID(requestID, op string, payload, out any) error {
	return HostCallWithRequestID(requestID, HostCapAppTools, op, payload, out)
}

// AppToolsCallForMailbox invokes a core:app_tools@1 operation as an
// app-initiated call targeting mailboxID.
func AppToolsCallForMailbox(requestID string, mailboxID int64, op string, payload, out any) error {
	return HostCallForMailbox(requestID, mailboxID, HostCapAppTools, op, payload, out)
}
