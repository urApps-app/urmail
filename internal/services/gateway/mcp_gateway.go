package gateway

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/problem"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/store"
)

const (
	maxMCPRequestBodyBytes  = 1 << 20 // 1 MiB
	maxMCPResponseBodyBytes = 6 << 20 // 6 MiB
)

// MCPProviderCaller invokes the active mcp.server@1 plugin via pluginhost
// (plugin.ProviderClient satisfies this interface).
type MCPProviderCaller interface {
	Call(ctx context.Context, pluginID string, in plugingo.ProviderRequest) (plugingo.ProviderResponse, error)
}

// MCPMailboxAuthorizer verifies that the active mcp.server@1 plugin is enabled
// for the member's mailbox scope and that the member has an active grant.
type MCPMailboxAuthorizer interface {
	AuthorizeMCPMailbox(ctx context.Context, pluginRec plugin.PluginRecord, mailboxID int64) (bool, error)
}

// MCPHTTPAuditEvent holds metadata-only fields for mcp.http.call platform audit logs.
// It never carries request/response bodies, arguments, or credentials.
type MCPHTTPAuditEvent struct {
	PluginID  string
	MailboxID int64
	AuthType  string
	Status    int
	LatencyMS int64
}

// MCPAuditFunc persists metadata-only mcp.http.call audit events.
type MCPAuditFunc func(ctx context.Context, ev MCPHTTPAuditEvent)

// SafeModeChecker reports whether global Safe Mode / recovery mode is active.
type SafeModeChecker func(ctx context.Context) (bool, error)

type governanceMCPAuthorizer struct {
	gov PluginWorkspaceGovernanceStore
}

func (a governanceMCPAuthorizer) AuthorizeMCPMailbox(ctx context.Context, pluginRec plugin.PluginRecord, mailboxID int64) (bool, error) {
	if a.gov == nil || mailboxID <= 0 {
		return false, nil
	}
	allowedDomain, err := a.gov.IsPluginAllowedForMailbox(ctx, pluginRec.ID, mailboxID)
	if err != nil || !allowedDomain {
		return false, err
	}
	visible, err := a.gov.IsPluginVisibleToMailbox(ctx, pluginRec.ID, mailboxID)
	if err != nil || !visible {
		return false, err
	}
	grant, hasGrant, err := a.gov.GetMailboxPluginGrant(ctx, pluginRec.ID, mailboxID)
	if err != nil {
		return false, err
	}
	if !hasGrant || !grant.AddedToWorkspace || grant.RevokedAt != nil {
		return false, nil
	}
	return true, nil
}

func newPGSafeModeChecker(pool *pgxpool.Pool) SafeModeChecker {
	if pool == nil {
		return nil
	}
	return func(ctx context.Context) (bool, error) {
		var active bool
		err := pool.QueryRow(ctx, `SELECT COALESCE((SELECT active FROM ops.recovery_mode_state WHERE id = 1), false)`).Scan(&active)
		return active, err
	}
}

func newPGMCPAuditFunc(pool *pgxpool.Pool) MCPAuditFunc {
	if pool == nil {
		return nil
	}
	return func(ctx context.Context, ev MCPHTTPAuditEvent) {
		detail, _ := json.Marshal(map[string]any{
			"mailbox_id": ev.MailboxID,
			"auth_type":  ev.AuthType,
			"status":     ev.Status,
			"latency_ms": ev.LatencyMS,
		})
		_, _ = store.New(pool).CreateAuditLog(ctx, store.CreateAuditLogParams{
			TenantID:   pgtype.Int8{Int64: plugin.BuiltinTenantID, Valid: true},
			Action:     "mcp.http.call",
			TargetType: pgtype.Text{String: "plugin", Valid: true},
			TargetID:   pgtype.Text{String: ev.PluginID, Valid: ev.PluginID != ""},
			Detail:     detail,
		})
	}
}

func (s *Service) mcpServerSource() plugin.MCPServerSource {
	if s.mcpServerSourceOverride != nil {
		return s.mcpServerSourceOverride
	}
	if s.openAPI != nil && s.openAPI.Plugins != nil {
		return s.openAPI.Plugins
	}
	return nil
}

func (s *Service) mcpCaller() MCPProviderCaller {
	if s.mcpCallerOverride != nil {
		return s.mcpCallerOverride
	}
	if s.openAPI != nil && s.openAPI.PluginHost != nil && strings.TrimSpace(s.openAPI.PluginHost.PluginHostBaseURL) != "" {
		return plugin.ProviderClient{
			BaseURL:       s.openAPI.PluginHost.PluginHostBaseURL,
			ControlSecret: s.openAPI.PluginHost.PluginHostControlSecret,
		}
	}
	return nil
}

func (s *Service) mcpAuthorizer() MCPMailboxAuthorizer {
	if s.mcpAuthorizerOverride != nil {
		return s.mcpAuthorizerOverride
	}
	if s.openAPI != nil && s.openAPI.PluginHost != nil {
		if s.openAPI.PluginHost.Governance != nil {
			return governanceMCPAuthorizer{gov: s.openAPI.PluginHost.Governance}
		}
		if g, ok := s.openAPI.PluginHost.Store.(PluginWorkspaceGovernanceStore); ok {
			return governanceMCPAuthorizer{gov: g}
		}
	}
	return nil
}

func (s *Service) resolveMCPBaseURL(c *gin.Context) string {
	if base := strings.TrimRight(strings.TrimSpace(s.mcpResourceBaseURL), "/"); base != "" {
		return base
	}
	scheme := "http"
	if c.Request.TLS != nil || strings.EqualFold(c.GetHeader("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	host := strings.TrimSpace(c.GetHeader("X-Forwarded-Host"))
	if host == "" {
		host = strings.TrimSpace(c.Request.Host)
	}
	if host == "" {
		host = "localhost"
	}
	return scheme + "://" + host
}

func (s *Service) writeMCPUnauthorized(c *gin.Context, code, detail string) {
	base := s.resolveMCPBaseURL(c)
	c.Header("WWW-Authenticate", fmt.Sprintf(`Bearer resource_metadata="%s/.well-known/oauth-protected-resource/mcp"`, base))
	problem.Write(c, problem.Unauthorized(code, "Unauthorized", detail))
}

// handleMCP implements the thin /mcp gateway endpoint for the singleton mcp.server@1 plugin:
//  1. Resolve active mcp.server@1 plugin -> 404 if not installed/enabled;
//  2. Check Safe Mode -> 503 if active (or probe error);
//  3. Allow POST and DELETE only -> 405 (Allow: POST, DELETE) for GET and other methods;
//  4. Authenticate Authorization: Bearer <token> ONLY (OAuth 2.1 or PAT urp_);
//     reject Cookie-only requests (401 + WWW-Authenticate) and reject urk_ API keys /
//     admin principals (403);
//  5. Verify mailbox enable-scope & member plugin grant -> 403;
//  6. Limit body to 1 MiB, invoke ProviderClient.Call(ProviderMCPServer) with
//     EnforceCallerScopes: true;
//  7. Apply strict response header allowlist and emit status + body;
//  8. Record metadata-only platform audit (mcp.http.call).
func (s *Service) handleMCP(c *gin.Context) {
	ctx := c.Request.Context()
	started := time.Now()

	// 1. Resolve active mcp.server@1 plugin.
	active, err := plugin.ResolveActiveMCPServerFromStore(ctx, s.mcpServerSource())
	if err != nil {
		if errors.Is(err, plugin.ErrMCPServerNotFound) {
			problem.Write(c, problem.NotFound("MCP_NOT_ENABLED", "Not Found", "MCP server plugin is not installed or enabled"))
			return
		}
		s.logger.Warn("failed to resolve active mcp.server@1 plugin", zap.Error(err))
		problem.Write(c, problem.New(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Service Unavailable", "MCP server resolution unavailable"))
		return
	}

	// 2. Check global Safe Mode (fail closed on error).
	if s.safeModeChecker != nil {
		safe, safeErr := s.safeModeChecker(ctx)
		if safeErr != nil || safe {
			problem.Write(c, problem.New(http.StatusServiceUnavailable, "SAFE_MODE_ACTIVE", "Service Unavailable", "MCP endpoint is disabled during safe mode"))
			return
		}
	}

	// 3. Enforce Streamable HTTP methods (POST / DELETE only).
	if c.Request.Method != http.MethodPost && c.Request.Method != http.MethodDelete {
		c.Header("Allow", "POST, DELETE")
		problem.Write(c, problem.New(http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "Method Not Allowed", "only POST and DELETE are supported on /mcp"))
		return
	}

	// 4. Bearer-only authentication (OAuth 2.1 or PAT urp_). Never fall back to session Cookie.
	p, authStatus, authCode, authDetail := s.authenticateMCPBearer(c)
	if authStatus == http.StatusUnauthorized {
		s.writeMCPUnauthorized(c, authCode, authDetail)
		return
	}
	if authStatus != http.StatusOK {
		problem.Write(c, problem.New(authStatus, authCode, http.StatusText(authStatus), authDetail))
		return
	}

	audit := func(status int) {
		if s.mcpAudit != nil {
			s.mcpAudit(ctx, MCPHTTPAuditEvent{
				PluginID:  active.Plugin.ID,
				MailboxID: p.MailboxID,
				AuthType:  p.AuthType,
				Status:    status,
				LatencyMS: time.Since(started).Milliseconds(),
			})
		}
	}

	// 5. Verify mailbox enable-scope & member plugin grant.
	authz := s.mcpAuthorizer()
	if authz == nil {
		audit(http.StatusServiceUnavailable)
		problem.Write(c, problem.New(http.StatusServiceUnavailable, "GOVERNANCE_UNAVAILABLE", "Service Unavailable", "MCP authorization governance is unavailable"))
		return
	}
	allowed, authzErr := authz.AuthorizeMCPMailbox(ctx, active.Plugin, p.MailboxID)
	if authzErr != nil {
		s.logger.Warn("mcp mailbox authorization error", zap.String("plugin_id", active.Plugin.ID), zap.Error(authzErr))
		audit(http.StatusServiceUnavailable)
		problem.Write(c, problem.New(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Service Unavailable", "MCP authorization check failed"))
		return
	}
	if !allowed {
		audit(http.StatusForbidden)
		problem.Write(c, problem.Forbidden("MCP_ACCESS_DENIED", "Forbidden", "MCP server plugin is not enabled or granted for this mailbox"))
		return
	}

	// 6. Read body (1 MiB cap) and build typed MCPHTTPRequest.
	bodyBytes, readErr := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, maxMCPRequestBodyBytes))
	if readErr != nil {
		var maxErr *http.MaxBytesError
		if errors.As(readErr, &maxErr) {
			audit(http.StatusRequestEntityTooLarge)
			problem.Write(c, problem.New(http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "Payload Too Large", "request body exceeds 1 MiB limit"))
			return
		}
		audit(http.StatusBadRequest)
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "unable to read request body"))
		return
	}

	var mailboxAddr string
	if s.mailboxAddress != nil {
		addr, addrErr := s.mailboxAddress(ctx, effectiveTenantID(p), p.MailboxID)
		if addrErr != nil {
			audit(http.StatusForbidden)
			problem.Write(c, problem.Forbidden("MAILBOX_UNAVAILABLE", "Forbidden", "mailbox is unavailable or inactive"))
			return
		}
		mailboxAddr = addr
	}

	caller := s.mcpCaller()
	if caller == nil {
		audit(http.StatusServiceUnavailable)
		problem.Write(c, problem.New(http.StatusServiceUnavailable, "MCP_BACKEND_UNAVAILABLE", "Service Unavailable", "MCP plugin host is not configured"))
		return
	}

	baseURL := s.resolveMCPBaseURL(c)
	mcpReq := plugingo.MCPHTTPRequest{
		Method: c.Request.Method,
		Headers: plugingo.MCPHTTPHeaders{
			ContentType:        c.GetHeader("Content-Type"),
			Accept:             c.GetHeader("Accept"),
			MCPSessionID:       c.GetHeader("Mcp-Session-Id"),
			MCPProtocolVersion: c.GetHeader("MCP-Protocol-Version"),
			LastEventID:        c.GetHeader("Last-Event-ID"),
			Origin:             c.GetHeader("Origin"),
		},
		Body: string(bodyBytes),
		Principal: plugingo.MCPPrincipal{
			MailboxID:      p.MailboxID,
			MailboxAddress: mailboxAddr,
			AuthType:       p.AuthType,
			Scopes:         slices.Clone(p.Scopes),
		},
		SiteBaseURL: baseURL,
	}
	reqPayload, err := json.Marshal(mcpReq)
	if err != nil {
		audit(http.StatusInternalServerError)
		problem.Write(c, problem.New(http.StatusInternalServerError, "INTERNAL_ERROR", "Internal Server Error", "failed to encode MCP request"))
		return
	}

	var rid [8]byte
	_, _ = rand.Read(rid[:])
	timeout := contracts.MCPServerTimeout(active.Decl)
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	provResp, callErr := caller.Call(callCtx, active.Plugin.ID, plugingo.ProviderRequest{
		Contract:            plugingo.ProviderMCPServer,
		ID:                  active.Decl.ID,
		Operation:           "http",
		RequestID:           "mcp-" + hex.EncodeToString(rid[:]),
		MailboxID:           p.MailboxID,
		Payload:             reqPayload,
		CallerScopes:        slices.Clone(p.Scopes),
		CallerAuthType:      p.AuthType,
		EnforceCallerScopes: true,
	})
	if callErr != nil {
		status := http.StatusBadGateway
		code := "MCP_UPSTREAM_ERROR"
		if errors.Is(callErr, context.DeadlineExceeded) || errors.Is(callCtx.Err(), context.DeadlineExceeded) {
			status = http.StatusGatewayTimeout
			code = "MCP_TIMEOUT"
		}
		audit(status)
		problem.Write(c, problem.New(status, code, http.StatusText(status), "MCP server plugin call failed"))
		return
	}
	if !provResp.OK {
		audit(http.StatusBadGateway)
		problem.Write(c, problem.New(http.StatusBadGateway, "MCP_PLUGIN_ERROR", "Bad Gateway", "MCP server plugin returned an error"))
		return
	}

	var mcpResp plugingo.MCPHTTPResponse
	if err := json.Unmarshal(provResp.Data, &mcpResp); err != nil || mcpResp.Status < 100 || mcpResp.Status > 599 {
		audit(http.StatusBadGateway)
		problem.Write(c, problem.New(http.StatusBadGateway, "MCP_INVALID_RESPONSE", "Bad Gateway", "MCP server plugin returned an invalid HTTP response"))
		return
	}
	if len(mcpResp.Body) > maxMCPResponseBodyBytes {
		audit(http.StatusBadGateway)
		problem.Write(c, problem.New(http.StatusBadGateway, "MCP_RESPONSE_TOO_LARGE", "Bad Gateway", "MCP server plugin response exceeds size limit"))
		return
	}

	// 7. Apply strict response header allowlist and write response.
	contentType := writeAllowlistedMCPHeaders(c.Writer.Header(), mcpResp.Headers)
	if contentType == "" && len(mcpResp.Body) > 0 {
		contentType = "application/json; charset=utf-8"
		c.Header("Content-Type", contentType)
	}
	c.Status(mcpResp.Status)
	if len(mcpResp.Body) > 0 {
		_, _ = c.Writer.WriteString(mcpResp.Body)
	}

	// 8. Record metadata-only audit log.
	audit(mcpResp.Status)
}

// authenticateMCPBearer validates Authorization: Bearer <token> strictly for OAuth 2.1 or
// PAT (urp_) member mailbox principals. Cookies and urk_ / admin principals are rejected.
func (s *Service) authenticateMCPBearer(c *gin.Context) (principal.Principal, int, string, string) {
	if s.openAPI == nil {
		return principal.Principal{}, http.StatusUnauthorized, "UNAUTHORIZED", "authentication unavailable"
	}
	authHeader := strings.TrimSpace(c.GetHeader("Authorization"))
	if len(authHeader) < len("Bearer ") || !strings.EqualFold(authHeader[:len("Bearer ")], "Bearer ") {
		return principal.Principal{}, http.StatusUnauthorized, "UNAUTHORIZED", "bearer token required"
	}
	rawToken := strings.TrimSpace(authHeader[len("Bearer "):])
	if rawToken == "" {
		return principal.Principal{}, http.StatusUnauthorized, "UNAUTHORIZED", "empty bearer token"
	}

	// Reject admin API keys (urk_) unconditionally.
	if strings.HasPrefix(rawToken, "urk_") {
		return principal.Principal{}, http.StatusForbidden, "ADMIN_CREDENTIAL_NOT_ALLOWED", "API keys cannot access /mcp"
	}

	var p principal.Principal
	if strings.HasPrefix(rawToken, "urp_") {
		if s.openAPI.PATs == nil {
			return principal.Principal{}, http.StatusUnauthorized, "UNAUTHORIZED", "PAT authentication unavailable"
		}
		tok, err := s.openAPI.PATs.Verify(c.Request.Context(), rawToken)
		if err != nil {
			return principal.Principal{}, http.StatusUnauthorized, "INVALID_TOKEN", "invalid or expired personal access token"
		}
		// Re-check the live subject on every request: a disabled or deleted
		// mailbox must not keep MCP access through an unexpired PAT either.
		if s.openAPI.PATSubjectActive != nil {
			active, activeErr := s.openAPI.PATSubjectActive(c.Request.Context(), tok.TenantID, tok.MailboxID, tok.UserID)
			if activeErr != nil || !active {
				return principal.Principal{}, http.StatusUnauthorized, "INVALID_TOKEN", "personal access token subject is inactive"
			}
		}
		p = principal.Principal{
			TenantID:  tok.TenantID,
			UserID:    tok.UserID,
			MailboxID: tok.MailboxID,
			SubType:   principal.SubTypeMailbox,
			Role:      "mailbox_user",
			Scopes:    slices.Clone(tok.Scopes),
			AuthType:  "pat",
			JTI:       "urp:" + tok.Prefix,
		}
	} else {
		if s.openAPI.OAuth == nil {
			return principal.Principal{}, http.StatusUnauthorized, "UNAUTHORIZED", "OAuth authentication unavailable"
		}
		info, err := s.openAPI.OAuth.VerifyAccessToken(c.Request.Context(), rawToken)
		if err != nil {
			return principal.Principal{}, http.StatusUnauthorized, "INVALID_TOKEN", "invalid or expired access token"
		}
		p = principal.Principal{
			TenantID:         info.TenantID,
			UserID:           info.UserID,
			MailboxID:        info.MailboxID,
			SubType:          info.SubType,
			AccountProfileID: info.AccountProfileID,
			IsSuperAdmin:     info.IsSuperAdmin,
			DomainScope:      info.DomainScope,
			AllowedDomainIDs: info.AllowedDomainIDs,
			Role:             "oauth_app",
			Scopes:           slices.Clone(info.Scopes),
			AuthType:         "oauth",
			JTI:              "oauth:" + info.ClientID,
		}
	}

	if p.MailboxID <= 0 || p.SubType == principal.SubTypeAdmin || p.IsSuperAdmin {
		return principal.Principal{}, http.StatusForbidden, "MAILBOX_PRINCIPAL_REQUIRED", "only member mailbox credentials may access /mcp"
	}
	return p, http.StatusOK, "", ""
}

// writeAllowlistedMCPHeaders writes ONLY allowlisted MCP HTTP response headers:
//   - Content-Type (restricted to application/json or text/event-stream, optional charset=utf-8)
//   - Mcp-Session-Id
//   - MCP-Protocol-Version
//   - Cache-Control
//   - Retry-After
//
// All other headers returned by the plugin are silently dropped.
func writeAllowlistedMCPHeaders(dst http.Header, src map[string]string) string {
	var acceptedContentType string
	for k, v := range src {
		cleanVal := sanitizeHeaderValue(v)
		if cleanVal == "" {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(k)) {
		case "content-type":
			if ct, ok := allowlistedMCPContentType(cleanVal); ok {
				acceptedContentType = ct
				dst.Set("Content-Type", ct)
			}
		case "mcp-session-id":
			if len(cleanVal) <= 256 {
				dst.Set("Mcp-Session-Id", cleanVal)
			}
		case "mcp-protocol-version":
			if len(cleanVal) <= 64 {
				dst.Set("MCP-Protocol-Version", cleanVal)
			}
		case "cache-control":
			if len(cleanVal) <= 128 {
				dst.Set("Cache-Control", cleanVal)
			}
		case "retry-after":
			if len(cleanVal) <= 64 {
				dst.Set("Retry-After", cleanVal)
			}
		}
	}
	return acceptedContentType
}

func allowlistedMCPContentType(raw string) (string, bool) {
	mediaType, params, err := mime.ParseMediaType(raw)
	if err != nil {
		return "", false
	}
	mediaType = strings.ToLower(strings.TrimSpace(mediaType))
	if mediaType != "application/json" && mediaType != "text/event-stream" {
		return "", false
	}
	for pk, pv := range params {
		if !strings.EqualFold(pk, "charset") || !strings.EqualFold(strings.TrimSpace(pv), "utf-8") {
			return "", false
		}
	}
	if len(params) > 0 {
		return mediaType + "; charset=utf-8", true
	}
	return mediaType, true
}

func sanitizeHeaderValue(v string) string {
	if strings.ContainsAny(v, "\r\n\x00") {
		return ""
	}
	v = strings.TrimSpace(v)
	for i := 0; i < len(v); i++ {
		if v[i] < 0x20 || v[i] == 0x7f {
			return ""
		}
	}
	return v
}
