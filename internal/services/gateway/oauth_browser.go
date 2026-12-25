package gateway

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/problem"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

var (
	// ErrDeviceCodeNotFound is returned when a device authorization code does not exist.
	ErrDeviceCodeNotFound = errors.New("gateway: device code not found")
	// ErrDeviceCodeExpired is returned when a device authorization code has expired.
	ErrDeviceCodeExpired = errors.New("gateway: device code expired")
)

// DeviceCodeRecord stores an RFC 8628 device authorization session.
type DeviceCodeRecord struct {
	DeviceCode              string    `json:"device_code"`
	UserCode                string    `json:"user_code"`
	ClientID                string    `json:"client_id"`
	Scope                   string    `json:"scope,omitempty"`
	VerificationURI         string    `json:"verification_uri"`
	VerificationURIComplete string    `json:"verification_uri_complete"`
	ExpiresAt               time.Time `json:"expires_at"`
	Interval                int       `json:"interval"`
	Status                  string    `json:"status"` // pending, approved, denied
	TenantID                int64     `json:"tenant_id,omitempty"`
	UserID                  int64     `json:"user_id,omitempty"`
	MailboxID               int64     `json:"mailbox_id,omitempty"`
	SubType                 string    `json:"sub_type,omitempty"`
}

// DeviceCodeStore persists RFC 8628 device authorization codes.
type DeviceCodeStore interface {
	CreateDeviceCode(ctx context.Context, rec *DeviceCodeRecord) error
	GetByUserCode(ctx context.Context, userCode string) (*DeviceCodeRecord, error)
	UpdateDeviceCodeDecision(ctx context.Context, userCode string, approved bool, p principal.Principal) (*DeviceCodeRecord, error)
}

// OAuthServiceDeviceCodeStore adapts *oauth.Service (backed by PostgreSQL
// identity.oauth_device_codes) to DeviceCodeStore so browser device endpoints
// and RFC 8628 token polling always share the same durable PG table.
type OAuthServiceDeviceCodeStore struct {
	svc *oauth.Service
}

// NewOAuthServiceDeviceCodeStore constructs a DeviceCodeStore backed by *oauth.Service.
func NewOAuthServiceDeviceCodeStore(svc *oauth.Service) *OAuthServiceDeviceCodeStore {
	if svc == nil {
		return nil
	}
	return &OAuthServiceDeviceCodeStore{svc: svc}
}

// CreateDeviceCode creates a durable device authorization record via oauth.Service.
func (s *OAuthServiceDeviceCodeStore) CreateDeviceCode(ctx context.Context, rec *DeviceCodeRecord) error {
	if s == nil || s.svc == nil || rec == nil {
		return errors.New("gateway: oauth device store unavailable")
	}
	var scopes []string
	if strings.TrimSpace(rec.Scope) != "" {
		scopes = strings.Fields(rec.Scope)
	}
	resp, err := s.svc.StartDeviceAuthorization(ctx, oauth.DeviceAuthorizationRequest{
		ClientID:        strings.TrimSpace(rec.ClientID),
		Scopes:          scopes,
		SubType:         strings.TrimSpace(rec.SubType),
		VerificationURI: strings.TrimSpace(rec.VerificationURI),
	})
	if err != nil {
		return err
	}
	rec.DeviceCode = resp.DeviceCode
	rec.UserCode = resp.UserCode
	rec.VerificationURI = resp.VerificationURI
	rec.VerificationURIComplete = resp.VerificationURIComplete
	rec.Interval = resp.Interval
	rec.ExpiresAt = time.Now().UTC().Add(time.Duration(resp.ExpiresIn) * time.Second)
	return nil
}

// GetByUserCode looks up a pending device code record from oauth.Service.
func (s *OAuthServiceDeviceCodeStore) GetByUserCode(ctx context.Context, userCode string) (*DeviceCodeRecord, error) {
	if s == nil || s.svc == nil {
		return nil, errors.New("gateway: oauth device store unavailable")
	}
	info, err := s.svc.LookupDeviceCodeByUserCode(ctx, userCode)
	if err != nil {
		switch {
		case errors.Is(err, oauth.ErrNotFound):
			return nil, ErrDeviceCodeNotFound
		case errors.Is(err, oauth.ErrExpiredToken):
			return nil, ErrDeviceCodeExpired
		default:
			return nil, err
		}
	}
	return &DeviceCodeRecord{
		UserCode:  info.UserCode,
		ClientID:  info.ClientID,
		Scope:     strings.Join(info.Scopes, " "),
		Status:    info.Status,
		SubType:   info.SubType,
		ExpiresAt: info.ExpiresAt,
	}, nil
}

// UpdateDeviceCodeDecision approves or denies a pending device code in oauth.Service.
func (s *OAuthServiceDeviceCodeStore) UpdateDeviceCodeDecision(ctx context.Context, userCode string, approved bool, p principal.Principal) (*DeviceCodeRecord, error) {
	if s == nil || s.svc == nil {
		return nil, errors.New("gateway: oauth device store unavailable")
	}
	norm := strings.ToUpper(strings.TrimSpace(userCode))
	lookup, err := s.svc.LookupDeviceCodeByUserCode(ctx, norm)
	if err != nil {
		switch {
		case errors.Is(err, oauth.ErrNotFound):
			return nil, ErrDeviceCodeNotFound
		case errors.Is(err, oauth.ErrExpiredToken):
			return nil, ErrDeviceCodeExpired
		default:
			return nil, err
		}
	}
	subType := p.SubType
	if subType == "" {
		if p.MailboxID > 0 {
			subType = oauth.SubTypeMailbox
		} else {
			subType = oauth.SubTypeAdmin
		}
	}
	tenantID := p.TenantID
	if tenantID <= 0 {
		tenantID = 1
	}
	err = s.svc.ApproveDeviceCode(ctx, oauth.ApproveDeviceCodeRequest{
		UserCode:         norm,
		TenantID:         tenantID,
		SubType:          subType,
		UserID:           p.UserID,
		MailboxID:        p.MailboxID,
		AccountProfileID: p.AccountProfileID,
		IsSuperAdmin:     p.IsSuperAdmin,
		DomainScope:      p.DomainScope,
		AllowedDomainIDs: p.AllowedDomainIDs,
		AdminPermissions: p.Scopes,
		Deny:             !approved,
	})
	if err != nil {
		switch {
		case errors.Is(err, oauth.ErrNotFound):
			return nil, ErrDeviceCodeNotFound
		case errors.Is(err, oauth.ErrExpiredToken):
			return nil, ErrDeviceCodeExpired
		default:
			return nil, err
		}
	}
	status := "approved"
	if !approved {
		status = "denied"
	}
	return &DeviceCodeRecord{
		UserCode:  lookup.UserCode,
		ClientID:  lookup.ClientID,
		Scope:     strings.Join(lookup.Scopes, " "),
		Status:    status,
		TenantID:  tenantID,
		UserID:    p.UserID,
		MailboxID: p.MailboxID,
		SubType:   subType,
		ExpiresAt: lookup.ExpiresAt,
	}, nil
}

// MemoryDeviceCodeStore is an in-memory DeviceCodeStore for tests and dev mode.
type MemoryDeviceCodeStore struct {
	mu         sync.RWMutex
	byUserCode map[string]*DeviceCodeRecord
}

// NewMemoryDeviceCodeStore creates a new MemoryDeviceCodeStore.
func NewMemoryDeviceCodeStore() *MemoryDeviceCodeStore {
	return &MemoryDeviceCodeStore{
		byUserCode: make(map[string]*DeviceCodeRecord),
	}
}

// CreateDeviceCode stores a new device code record.
func (m *MemoryDeviceCodeStore) CreateDeviceCode(_ context.Context, rec *DeviceCodeRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := *rec
	m.byUserCode[strings.ToUpper(strings.TrimSpace(rec.UserCode))] = &cp
	return nil
}

// GetByUserCode retrieves a device code record by user code.
func (m *MemoryDeviceCodeStore) GetByUserCode(_ context.Context, userCode string) (*DeviceCodeRecord, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	rec, ok := m.byUserCode[strings.ToUpper(strings.TrimSpace(userCode))]
	if !ok {
		return nil, ErrDeviceCodeNotFound
	}
	cp := *rec
	return &cp, nil
}

// UpdateDeviceCodeDecision records an approval or denial for userCode.
func (m *MemoryDeviceCodeStore) UpdateDeviceCodeDecision(_ context.Context, userCode string, approved bool, p principal.Principal) (*DeviceCodeRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := strings.ToUpper(strings.TrimSpace(userCode))
	rec, ok := m.byUserCode[key]
	if !ok {
		return nil, ErrDeviceCodeNotFound
	}
	if time.Now().After(rec.ExpiresAt) {
		return nil, ErrDeviceCodeExpired
	}
	if approved {
		rec.Status = "approved"
	} else {
		rec.Status = "denied"
	}
	rec.TenantID = p.TenantID
	rec.UserID = p.UserID
	rec.MailboxID = p.MailboxID
	rec.SubType = p.SubType
	cp := *rec
	return &cp, nil
}

// OAuthBrowserOptions configures OAuthBrowserHandler.
type OAuthBrowserOptions struct {
	Issuer                     string
	DeviceStore                DeviceCodeStore
	SessionResolver            func(ctx context.Context, r *http.Request) (*principal.Principal, error)
	MCPServerSource            plugin.MCPServerSource
	DynamicRegistrationEnabled func(ctx context.Context) bool
	Now                        func() time.Time
}

// OAuthBrowserHandler implements browser-facing OAuth endpoints, RFC 8414/9728
// discovery metadata, and RFC 8628 device authorization flow skeletons.
type OAuthBrowserHandler struct {
	issuer                     string
	deviceStore                DeviceCodeStore
	sessionResolver            func(ctx context.Context, r *http.Request) (*principal.Principal, error)
	mcpServerSource            plugin.MCPServerSource
	dynamicRegistrationEnabled func(ctx context.Context) bool
	now                        func() time.Time
}

// NewOAuthBrowserHandler constructs an OAuthBrowserHandler.
func NewOAuthBrowserHandler(opts OAuthBrowserOptions) *OAuthBrowserHandler {
	store := opts.DeviceStore
	if store == nil {
		store = NewMemoryDeviceCodeStore()
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &OAuthBrowserHandler{
		issuer:                     strings.TrimRight(strings.TrimSpace(opts.Issuer), "/"),
		deviceStore:                store,
		sessionResolver:            opts.SessionResolver,
		mcpServerSource:            opts.MCPServerSource,
		dynamicRegistrationEnabled: opts.DynamicRegistrationEnabled,
		now:                        now,
	}
}

// SetMCPServerSource configures the plugin source used to determine whether the
// singleton mcp.server@1 provider is active for /.well-known/oauth-protected-resource/mcp.
func (h *OAuthBrowserHandler) SetMCPServerSource(src plugin.MCPServerSource) {
	if h != nil {
		h.mcpServerSource = src
	}
}

// SetDynamicRegistrationChecker configures the predicate controlling whether
// registration_endpoint is advertised in RFC 8414 metadata.
func (h *OAuthBrowserHandler) SetDynamicRegistrationChecker(fn func(ctx context.Context) bool) {
	if h != nil {
		h.dynamicRegistrationEnabled = fn
	}
}

// HandleAuthorize handles GET /oauth/authorize by validating standard OAuth 2.1
// authorization parameters and redirecting to either /console/oauth/authorize
// or /oauth/consent consent UI.
func (h *OAuthBrowserHandler) HandleAuthorize(c *gin.Context) {
	q := c.Request.URL.Query()
	respType := strings.TrimSpace(q.Get("response_type"))
	if respType != "code" {
		c.JSON(http.StatusBadRequest, gin.H{
			"error":             "unsupported_response_type",
			"error_description": "response_type must be code",
		})
		return
	}
	clientID := strings.TrimSpace(q.Get("client_id"))
	if clientID == "" {
		c.JSON(http.StatusBadRequest, gin.H{
			"error":             "invalid_request",
			"error_description": "client_id is required",
		})
		return
	}
	redirectURI := strings.TrimSpace(q.Get("redirect_uri"))
	if redirectURI == "" {
		c.JSON(http.StatusBadRequest, gin.H{
			"error":             "invalid_request",
			"error_description": "redirect_uri is required",
		})
		return
	}
	parsedRedirect, err := url.Parse(redirectURI)
	if err != nil || !parsedRedirect.IsAbs() || parsedRedirect.Fragment != "" {
		c.JSON(http.StatusBadRequest, gin.H{
			"error":             "invalid_request",
			"error_description": "redirect_uri must be a valid absolute URI without fragment",
		})
		return
	}
	if method := strings.TrimSpace(q.Get("code_challenge_method")); method != "" && method != "S256" {
		c.JSON(http.StatusBadRequest, gin.H{
			"error":             "invalid_request",
			"error_description": "code_challenge_method must be S256",
		})
		return
	}

	targetPath := "/console/oauth/authorize"
	if h.isMailboxConsentTarget(c, q) {
		targetPath = "/oauth/consent"
	}
	// 只转发 OAuth 协议参数：调用方可控的 client_name / logo / verified 等
	// 元数据参数会在同意页上伪装成服务端出示的客户端信息（UI 欺骗），
	// 同意页一律只从 client_id 对应的服务端记录读取客户端元数据。
	protocol := url.Values{}
	for _, key := range []string{
		"response_type", "client_id", "redirect_uri", "scope", "state",
		"code_challenge", "code_challenge_method", "subject_type", "actor",
	} {
		if vals, ok := q[key]; ok {
			protocol[key] = vals
		}
	}
	if enc := protocol.Encode(); enc != "" {
		targetPath += "?" + enc
	}
	c.Redirect(http.StatusFound, targetPath)
}

var knownMemberScopes = func() map[string]struct{} {
	scopes := oauth.SupportedMemberScopes()
	set := make(map[string]struct{}, len(scopes))
	for _, sc := range scopes {
		set[sc] = struct{}{}
	}
	return set
}()

func isAllMemberScopes(rawScope string) bool {
	scopes := strings.Fields(rawScope)
	if len(scopes) == 0 {
		return false
	}
	for _, sc := range scopes {
		if _, ok := knownMemberScopes[sc]; !ok {
			return false
		}
	}
	return true
}

func (h *OAuthBrowserHandler) isMailboxConsentTarget(c *gin.Context, q url.Values) bool {
	subjectType := strings.ToLower(strings.TrimSpace(q.Get("subject_type")))
	actor := strings.ToLower(strings.TrimSpace(q.Get("actor")))
	if subjectType == principal.SubTypeMailbox || actor == principal.SubTypeMailbox {
		return true
	}
	if subjectType == principal.SubTypeAdmin || actor == principal.SubTypeAdmin {
		return false
	}
	if strings.TrimSpace(q.Get("client_id")) == oauth.OfficialPublicClientID {
		return true
	}
	if isAllMemberScopes(q.Get("scope")) {
		return true
	}
	hasAdmin := extractCookieToken(c.Request, CookieAdminSIDHost, CookieAdminSID) != ""
	hasMail := extractCookieToken(c.Request, CookieMailSIDHost, CookieMailSID) != ""
	return hasMail && !hasAdmin
}

// HandleAuthorizationServerMetadata serves RFC 8414
// GET /.well-known/oauth-authorization-server.
func (h *OAuthBrowserHandler) HandleAuthorizationServerMetadata(c *gin.Context) {
	issuer := h.resolveIssuer(c)
	meta := gin.H{
		"issuer":                                issuer,
		"authorization_endpoint":                issuer + "/oauth/authorize",
		"token_endpoint":                        issuer + "/api/open/v1/oauth/token",
		"revocation_endpoint":                   issuer + "/api/open/v1/oauth/revoke",
		"device_authorization_endpoint":         issuer + "/api/open/v1/oauth/device/code",
		"response_types_supported":              []string{"code"},
		"grant_types_supported":                 []string{"authorization_code", "client_credentials", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"},
		"code_challenge_methods_supported":      []string{"S256"},
		"token_endpoint_auth_methods_supported": []string{"client_secret_basic", "client_secret_post", "none"},
		"scopes_supported":                      oauth.SupportedMemberScopes(),
	}
	if h.dynamicRegistrationEnabled != nil && h.dynamicRegistrationEnabled(c.Request.Context()) {
		meta["registration_endpoint"] = issuer + "/api/open/v1/oauth/register"
	}
	c.JSON(http.StatusOK, meta)
}

// HandleProtectedResourceMetadata serves RFC 9728
// GET /.well-known/oauth-protected-resource.
func (h *OAuthBrowserHandler) HandleProtectedResourceMetadata(c *gin.Context) {
	issuer := h.resolveIssuer(c)
	c.JSON(http.StatusOK, gin.H{
		"resource":                 issuer + "/api/open/v1",
		"authorization_servers":    []string{issuer},
		"bearer_methods_supported": []string{"header"},
		"scopes_supported":         oauth.SupportedMemberScopes(),
	})
}

// HandleProtectedResourceMetadataMCP serves RFC 9728 path-scoped discovery for /mcp:
// GET /.well-known/oauth-protected-resource/mcp.
// Returns 404 when no active mcp.server@1 plugin is installed/enabled.
func (h *OAuthBrowserHandler) HandleProtectedResourceMetadataMCP(c *gin.Context) {
	if _, err := plugin.ResolveActiveMCPServerFromStore(c.Request.Context(), h.mcpServerSource); err != nil {
		if errors.Is(err, plugin.ErrMCPServerNotFound) {
			problem.Write(c, problem.NotFound("MCP_NOT_ENABLED", "Not Found", "MCP server plugin is not installed or enabled"))
			return
		}
		problem.Write(c, problem.New(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Service Unavailable", "MCP server status unavailable"))
		return
	}
	issuer := h.resolveIssuer(c)
	c.JSON(http.StatusOK, gin.H{
		"resource":                 issuer + "/mcp",
		"authorization_servers":    []string{issuer},
		"bearer_methods_supported": []string{"header"},
		"scopes_supported":         oauth.SupportedMemberScopes(),
	})
}

// HandleDeviceCode handles RFC 8628 POST /api/open/v1/oauth/device/code.
func (h *OAuthBrowserHandler) HandleDeviceCode(c *gin.Context) {
	var body struct {
		ClientID string `json:"client_id" form:"client_id"`
		Scope    string `json:"scope" form:"scope"`
	}
	if err := c.ShouldBind(&body); err != nil {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Invalid Request", "invalid device authorization payload"))
		return
	}
	clientID := strings.TrimSpace(body.ClientID)
	if clientID == "" {
		problem.Write(c, problem.BadRequest("INVALID_CLIENT", "Invalid Client", "client_id is required"))
		return
	}

	deviceCode, err := randomHex(24)
	if err != nil {
		problem.Write(c, problem.New(http.StatusInternalServerError, "INTERNAL_ERROR", "Internal Error", "failed to generate device code"))
		return
	}
	userCode, err := randomUserCode()
	if err != nil {
		problem.Write(c, problem.New(http.StatusInternalServerError, "INTERNAL_ERROR", "Internal Error", "failed to generate user code"))
		return
	}

	issuer := h.resolveIssuer(c)
	verificationURI := issuer + "/oauth/device"
	expiresIn := 600
	interval := 5
	rec := &DeviceCodeRecord{
		DeviceCode:              deviceCode,
		UserCode:                userCode,
		ClientID:                clientID,
		Scope:                   strings.TrimSpace(body.Scope),
		VerificationURI:         verificationURI,
		VerificationURIComplete: verificationURI + "?user_code=" + url.QueryEscape(userCode),
		ExpiresAt:               h.now().UTC().Add(time.Duration(expiresIn) * time.Second),
		Interval:                interval,
		Status:                  "pending",
	}
	if err := h.deviceStore.CreateDeviceCode(c.Request.Context(), rec); err != nil {
		problem.Write(c, problem.New(http.StatusInternalServerError, "INTERNAL_ERROR", "Internal Error", "failed to persist device code"))
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"device_code":               rec.DeviceCode,
		"user_code":                 rec.UserCode,
		"verification_uri":          rec.VerificationURI,
		"verification_uri_complete": rec.VerificationURIComplete,
		"expires_in":                expiresIn,
		"interval":                  interval,
	})
}

// HandleDeviceApprove handles RFC 8628 POST /api/open/v1/oauth/device/approve.
func (h *OAuthBrowserHandler) HandleDeviceApprove(c *gin.Context) {
	p, ok := h.resolveActorPrincipal(c)
	if !ok {
		problem.Write(c, problem.Unauthorized("UNAUTHORIZED", "Unauthorized", "authentication required"))
		return
	}

	var body struct {
		UserCode string `json:"user_code"`
		Approved *bool  `json:"approved"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Invalid Request", "invalid JSON payload"))
		return
	}
	userCode := strings.TrimSpace(body.UserCode)
	if userCode == "" {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Invalid Request", "user_code is required"))
		return
	}
	approved := true
	if body.Approved != nil {
		approved = *body.Approved
	}

	rec, err := h.deviceStore.UpdateDeviceCodeDecision(c.Request.Context(), userCode, approved, p)
	if err != nil {
		switch {
		case errors.Is(err, ErrDeviceCodeNotFound):
			problem.Write(c, problem.NotFound("DEVICE_CODE_NOT_FOUND", "Not Found", "device code not found"))
		case errors.Is(err, ErrDeviceCodeExpired):
			problem.Write(c, problem.BadRequest("DEVICE_CODE_EXPIRED", "Expired", "device code expired"))
		default:
			problem.Write(c, problem.New(http.StatusInternalServerError, "INTERNAL_ERROR", "Internal Error", "failed to update device code"))
		}
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"status":    rec.Status,
		"user_code": rec.UserCode,
		"client_id": rec.ClientID,
	})
}

func (h *OAuthBrowserHandler) resolveActorPrincipal(c *gin.Context) (principal.Principal, bool) {
	if p, ok := principal.FromContext(c.Request.Context()); ok {
		return p, true
	}
	if h.sessionResolver != nil {
		if p, err := h.sessionResolver(c.Request.Context(), c.Request); err == nil && p != nil {
			return *p, true
		}
	}
	return principal.Principal{}, false
}

func (h *OAuthBrowserHandler) resolveIssuer(c *gin.Context) string {
	if h.issuer != "" {
		return h.issuer
	}
	scheme := "http"
	if c.Request.TLS != nil || strings.EqualFold(firstCommaToken(c.GetHeader("X-Forwarded-Proto")), "https") {
		scheme = "https"
	}
	return scheme + "://" + sanitizeRequestHost(c)
}

func firstCommaToken(v string) string {
	v = strings.TrimSpace(v)
	if idx := strings.IndexByte(v, ','); idx >= 0 {
		v = strings.TrimSpace(v[:idx])
	}
	return v
}

// sanitizeRequestHost returns a validated host[:port] from X-Forwarded-Host or
// Request.Host, rejecting whitespace, control chars, quotes, slashes, or
// embedded credentials that could corrupt WWW-Authenticate or discovery URLs.
func sanitizeRequestHost(c *gin.Context) string {
	if c != nil && c.Request != nil {
		if candidate := firstCommaToken(c.GetHeader("X-Forwarded-Host")); isSafeHTTPHost(candidate) {
			return candidate
		}
		if candidate := strings.TrimSpace(c.Request.Host); isSafeHTTPHost(candidate) {
			return candidate
		}
	}
	return "localhost"
}

func isSafeHTTPHost(raw string) bool {
	if raw == "" || len(raw) > 255 {
		return false
	}
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if ch <= 0x20 || ch >= 0x7f {
			return false
		}
		switch ch {
		case '"', '\\', '/', '@', '?', '#', ';', ',':
			return false
		}
	}
	host := raw
	if strings.HasPrefix(raw, "[") {
		if strings.HasSuffix(raw, "]") {
			return net.ParseIP(raw[1:len(raw)-1]) != nil
		}
		h, p, err := net.SplitHostPort(raw)
		if err != nil || net.ParseIP(h) == nil {
			return false
		}
		portNum, err := strconv.Atoi(p)
		return err == nil && portNum >= 1 && portNum <= 65535
	}
	if strings.ContainsRune(raw, ':') {
		h, p, err := net.SplitHostPort(raw)
		if err != nil || h == "" {
			return false
		}
		portNum, err := strconv.Atoi(p)
		if err != nil || portNum < 1 || portNum > 65535 {
			return false
		}
		host = h
	}
	if net.ParseIP(host) != nil {
		return true
	}
	for i := 0; i < len(host); i++ {
		ch := host[i]
		isValid := (ch >= 'a' && ch <= 'z') ||
			(ch >= 'A' && ch <= 'Z') ||
			(ch >= '0' && ch <= '9') ||
			ch == '.' || ch == '-'
		if !isValid {
			return false
		}
	}
	return !strings.HasPrefix(host, ".") && !strings.HasPrefix(host, "-") && !strings.HasSuffix(host, "-")
}

func randomHex(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func randomUserCode() (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	out := make([]byte, 9)
	for i := 0; i < 4; i++ {
		out[i] = alphabet[int(buf[i])%len(alphabet)]
	}
	out[4] = '-'
	for i := 0; i < 4; i++ {
		out[5+i] = alphabet[int(buf[4+i])%len(alphabet)]
	}
	return string(out), nil
}
