package gateway

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/platform/pluginsecret"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/problem"
	"github.com/bushixiucai/urmail/internal/platform/ratelimit"
	"github.com/bushixiucai/urmail/internal/services/compliance/grants"
	"github.com/bushixiucai/urmail/internal/services/identity/apikey"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
	"github.com/bushixiucai/urmail/internal/services/identity/pat"
	"github.com/bushixiucai/urmail/internal/services/identity/sso"
	"github.com/bushixiucai/urmail/internal/services/integration/catalog"
	"github.com/bushixiucai/urmail/internal/services/integration/marketplace"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/services/integration/webhook"
	"github.com/bushixiucai/urmail/internal/services/mailbox/openmail"
	"github.com/bushixiucai/urmail/internal/services/messaging/send"
	opsopenapi "github.com/bushixiucai/urmail/internal/services/ops/openapi"
	"github.com/bushixiucai/urmail/internal/services/provisioning/admin"
)

// IdempotencyBackend persists or caches idempotent POST responses.
type IdempotencyBackend interface {
	Get(ctx context.Context, key string) (status int, body []byte, ok bool)
	Put(ctx context.Context, key string, tenantID int64, status int, body []byte)
}

// PluginAuditor records append-only plugin lifecycle audit entries.
type PluginAuditor interface {
	LogPluginAction(ctx context.Context, actorUserID, tenantID int64, action, pluginID, digest, authMethod, detail string)
}

// OpenAPIDeps holds the domain services mounted under /api/open/v1.
type OpenAPIDeps struct {
	APIKeys                *apikey.Service
	PATs                   *pat.Service
	OAuth                  *oauth.Service
	Admin                  *admin.Service
	SSO                    *sso.Service
	Send                   *send.Service
	OpenMail               *openmail.Service
	Grants                 *grants.Service
	Webhooks               *webhook.Dispatcher
	pluginEvents           *webhook.PluginDispatcher
	Plugins                *plugin.Service
	Catalog                *catalog.Service
	BundledPluginsDir      string
	Marketplace            *marketplace.Service
	Ops                    *opsopenapi.Service
	RateLimiter            *ratelimit.DualLimiter
	SessionResolver        func(ctx context.Context, r *http.Request) (*principal.Principal, error)
	MailboxSessionResolver func(ctx context.Context, r *http.Request) (*principal.Principal, error)
	// AdminScopeResolver reloads an API-key owner's live RBAC state and current
	// permissions so creation-time role/scopes cannot outlive a demotion.
	AdminScopeResolver func(ctx context.Context, userID int64) (isSuperAdmin bool, domainScope string, allowedDomainIDs []int64, permissions []string, err error)
	// PATSubjectActive reports whether the mailbox (and the recorded user) that
	// owns a PAT is still active. It is re-evaluated on every PAT authentication
	// so a disabled or deleted mailbox cannot keep using an unexpired token.
	PATSubjectActive     func(ctx context.Context, tenantID, mailboxID, userID int64) (bool, error)
	StepUpVerifier       func(ctx context.Context, r *http.Request, stepUpToken string) (authMethod string, err error)
	PluginAuditor        PluginAuditor
	PluginConfigCipher   sso.ConfigCipher
	PluginConfigPepper   string
	PluginHostBaseURL    string
	PluginHostHTTPClient *http.Client
	PluginHost           *PluginHostDeps
	PluginHostControl    *PluginHostControlDeps
	// PluginExt 是 M1-C（core:jobs@1 / 自定义事件 / core:broker@1）的装配；无平台库连接池时为 nil。
	PluginExt *pluginExt
	// PluginSafeMode, when set, puts the stages protected by security_critical
	// fail-closed hooks into safe mode when an admin flow disables their plugins.
	PluginSafeMode   PluginHookSafeModeStore
	IdempotencyStore IdempotencyBackend
}

const (
	maxIdempotencyEntries = 10000
	idempotencyTTL        = 24 * time.Hour
)

type idempotencyEntry struct {
	status    int
	body      []byte
	createdAt time.Time
}

type idempotencyStore struct {
	mu      sync.Mutex
	entries map[string]idempotencyEntry
}

func newIdempotencyStore() *idempotencyStore {
	return &idempotencyStore{entries: make(map[string]idempotencyEntry)}
}

func (s *idempotencyStore) Get(_ context.Context, key string) (int, []byte, bool) {
	now := time.Now().UTC()
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.entries[key]
	if !ok {
		return 0, nil, false
	}
	if now.Sub(entry.createdAt) >= idempotencyTTL {
		delete(s.entries, key)
		return 0, nil, false
	}
	return entry.status, entry.body, true
}

func (s *idempotencyStore) Put(_ context.Context, key string, _ int64, status int, body []byte) {
	now := time.Now().UTC()
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.entries) >= maxIdempotencyEntries {
		for k, v := range s.entries {
			if now.Sub(v.createdAt) >= idempotencyTTL {
				delete(s.entries, k)
			}
		}
		if len(s.entries) >= maxIdempotencyEntries {
			for k := range s.entries {
				delete(s.entries, k)
				break
			}
		}
	}
	s.entries[key] = idempotencyEntry{
		status:    status,
		body:      append([]byte(nil), body...),
		createdAt: now,
	}
}

type responseCaptureWriter struct {
	gin.ResponseWriter
	buf    bytes.Buffer
	status int
}

func (w *responseCaptureWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func (w *responseCaptureWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	w.buf.Write(b)
	return w.ResponseWriter.Write(b)
}

func (s *Service) registerOpenAPI(openV1 *gin.RouterGroup, deps *OpenAPIDeps) {
	// Public OAuth 2.1 endpoints (token exchange, dynamic client registration, revoke).
	if deps.OAuth != nil {
		oauthPub := openV1.Group("/oauth")
		oauthPub.POST("/register", func(c *gin.Context) {
			var req oauth.DynamicClientRegistrationRequest
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			resp, err := deps.OAuth.RegisterDynamicClient(c.Request.Context(), req)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusCreated, resp)
		})
		oauthPub.POST("/token", func(c *gin.Context) {
			c.Header("Cache-Control", "no-store")
			c.Header("Pragma", "no-cache")
			var req struct {
				GrantType    string   `json:"grant_type" form:"grant_type"`
				Code         string   `json:"code" form:"code"`
				RedirectURI  string   `json:"redirect_uri" form:"redirect_uri"`
				ClientID     string   `json:"client_id" form:"client_id"`
				ClientSecret string   `json:"client_secret" form:"client_secret"`
				CodeVerifier string   `json:"code_verifier" form:"code_verifier"`
				RefreshToken string   `json:"refresh_token" form:"refresh_token"`
				DeviceCode   string   `json:"device_code" form:"device_code"`
				DeviceID     string   `json:"device_id" form:"device_id"`
				TenantID     int64    `json:"tenant_id" form:"tenant_id"`
				Scope        string   `json:"scope" form:"scope"`
				Scopes       []string `json:"scopes"`
			}
			if err := c.ShouldBind(&req); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{
					"error":             "invalid_request",
					"error_description": err.Error(),
				})
				return
			}
			if req.ClientID == "" || req.ClientSecret == "" {
				if basicID, basicSecret, ok := c.Request.BasicAuth(); ok {
					if req.ClientID == "" {
						req.ClientID = basicID
					}
					if req.ClientSecret == "" {
						req.ClientSecret = basicSecret
					}
				}
			}
			if len(req.Scopes) == 0 && strings.TrimSpace(req.Scope) != "" {
				req.Scopes = strings.Fields(req.Scope)
			}
			var (
				pair *oauth.TokenPair
				err  error
			)
			switch req.GrantType {
			case "authorization_code":
				pair, err = deps.OAuth.ExchangeAuthorizationCode(c.Request.Context(), oauth.AuthorizationCodeTokenRequest{
					ClientID:     req.ClientID,
					ClientSecret: req.ClientSecret,
					Code:         req.Code,
					RedirectURI:  req.RedirectURI,
					CodeVerifier: req.CodeVerifier,
				})
			case "client_credentials":
				pair, err = deps.OAuth.ClientCredentials(c.Request.Context(), oauth.ClientCredentialsRequest{
					ClientID:     req.ClientID,
					ClientSecret: req.ClientSecret,
					TenantID:     req.TenantID,
					Scopes:       req.Scopes,
				})
			case "refresh_token":
				pair, err = deps.OAuth.RefreshToken(c.Request.Context(), oauth.RefreshTokenRequest{
					ClientID:     req.ClientID,
					ClientSecret: req.ClientSecret,
					RefreshToken: req.RefreshToken,
					Scopes:       req.Scopes,
				})
			case oauth.GrantDeviceCode:
				pair, err = deps.OAuth.PollDeviceToken(c.Request.Context(), oauth.DeviceTokenRequest{
					ClientID:     req.ClientID,
					ClientSecret: req.ClientSecret,
					DeviceCode:   req.DeviceCode,
					DeviceID:     req.DeviceID,
				})
			default:
				c.JSON(http.StatusBadRequest, gin.H{
					"error":             "unsupported_grant_type",
					"error_description": "unsupported grant_type",
				})
				return
			}
			if err != nil {
				writeOAuthTokenError(c, err)
				return
			}
			c.JSON(http.StatusOK, pair)
		})
		oauthPub.POST("/revoke", func(c *gin.Context) {
			c.Header("Cache-Control", "no-store")
			c.Header("Pragma", "no-cache")
			var req struct {
				Token         string `json:"token" form:"token"`
				TokenTypeHint string `json:"token_type_hint" form:"token_type_hint"`
				ClientID      string `json:"client_id" form:"client_id"`
				ClientSecret  string `json:"client_secret" form:"client_secret"`
			}
			if err := c.ShouldBind(&req); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{
					"error":             "invalid_request",
					"error_description": err.Error(),
				})
				return
			}
			if req.ClientID == "" || req.ClientSecret == "" {
				if basicID, basicSecret, ok := c.Request.BasicAuth(); ok {
					if req.ClientID == "" {
						req.ClientID = basicID
					}
					if req.ClientSecret == "" {
						req.ClientSecret = basicSecret
					}
				}
			}
			if err := deps.OAuth.RevokeTokenForClient(c.Request.Context(), req.ClientID, req.ClientSecret, req.Token); err != nil {
				writeOAuthTokenError(c, err)
				return
			}
			c.Status(http.StatusOK)
		})
		oauthPub.POST("/device/code", func(c *gin.Context) {
			if deps.OAuth != nil {
				var req struct {
					ClientID string   `json:"client_id" form:"client_id"`
					Scope    string   `json:"scope" form:"scope"`
					Scopes   []string `json:"scopes"`
					SubType  string   `json:"sub_type" form:"sub_type"`
					DeviceID string   `json:"device_id" form:"device_id"`
				}
				if err := c.ShouldBind(&req); err != nil {
					problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
					return
				}
				scopes := req.Scopes
				if len(scopes) == 0 && strings.TrimSpace(req.Scope) != "" {
					scopes = strings.Fields(req.Scope)
				}
				verificationURI := "/oauth/device"
				if s.oauthBrowser != nil {
					verificationURI = s.oauthBrowser.resolveIssuer(c) + "/oauth/device"
				}
				resp, err := deps.OAuth.StartDeviceAuthorization(c.Request.Context(), oauth.DeviceAuthorizationRequest{
					ClientID:        strings.TrimSpace(req.ClientID),
					Scopes:          scopes,
					SubType:         strings.TrimSpace(req.SubType),
					DeviceID:        strings.TrimSpace(req.DeviceID),
					VerificationURI: verificationURI,
				})
				if err != nil {
					writeDomainError(c, err)
					return
				}
				c.JSON(http.StatusOK, resp)
				return
			}
			if s.oauthBrowser != nil {
				s.oauthBrowser.HandleDeviceCode(c)
				return
			}
			problem.Write(c, problem.New(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Service Unavailable", "device flow unavailable"))
		})
	}

	authed := openV1.Group("")
	authed.Use(s.authenticateOpenAPI(deps))
	if deps.RateLimiter != nil {
		authed.Use(deps.RateLimiter.GinMiddleware(func(c *gin.Context) (string, string) {
			p, _ := principal.FromContext(c.Request.Context())
			cred := p.JTI
			if cred == "" {
				cred = p.AuthType + ":" + strconv.FormatInt(p.UserID, 10)
			}
			tenant := strconv.FormatInt(p.TenantID, 10)
			return cred, tenant
		}))
	}
	var idemBackend IdempotencyBackend = newIdempotencyStore()
	if deps.IdempotencyStore != nil {
		idemBackend = deps.IdempotencyStore
	}
	authed.Use(idempotencyMiddleware(idemBackend))

	// Provisioning & Admin routes.
	if deps.Admin != nil {
		authed.GET("/domains", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			tenantID := p.TenantID
			if raw := strings.TrimSpace(c.Query("tenant_id")); raw != "" {
				if parsed, err := strconv.ParseInt(raw, 10, 64); err == nil && parsed > 0 {
					tenantID = parsed
				}
			}
			limit, _ := strconv.Atoi(c.Query("limit"))
			res, err := deps.Admin.ListDomains(c.Request.Context(), p, tenantID, admin.PageRequest{
				Cursor: c.Query("cursor"),
				Limit:  limit,
			})
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})
		authed.POST("/domains", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			var in admin.CreateDomainInput
			if err := c.ShouldBindJSON(&in); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			d, err := deps.Admin.CreateDomain(c.Request.Context(), p, in)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusCreated, d)
		})
		authed.GET("/mailboxes", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			tenantID := p.TenantID
			if raw := strings.TrimSpace(c.Query("tenant_id")); raw != "" {
				if parsed, err := strconv.ParseInt(raw, 10, 64); err == nil && parsed > 0 {
					tenantID = parsed
				}
			}
			limit, _ := strconv.Atoi(c.Query("limit"))
			res, err := deps.Admin.ListMailboxes(c.Request.Context(), p, tenantID, admin.PageRequest{
				Cursor: c.Query("cursor"),
				Limit:  limit,
			})
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})
		authed.POST("/mailboxes", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			var in admin.CreateMailboxInput
			if err := c.ShouldBindJSON(&in); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			m, err := deps.Admin.CreateMailbox(c.Request.Context(), p, in)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusCreated, m)
		})
		authed.GET("/aliases", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			tenantID := p.TenantID
			if raw := strings.TrimSpace(c.Query("tenant_id")); raw != "" {
				if parsed, err := strconv.ParseInt(raw, 10, 64); err == nil && parsed > 0 {
					tenantID = parsed
				}
			}
			limit, _ := strconv.Atoi(c.Query("limit"))
			res, err := deps.Admin.ListAliases(c.Request.Context(), p, tenantID, admin.PageRequest{
				Cursor: c.Query("cursor"),
				Limit:  limit,
			})
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})
		authed.POST("/aliases", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			var in admin.CreateAliasInput
			if err := c.ShouldBindJSON(&in); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			a, err := deps.Admin.CreateAlias(c.Request.Context(), p, in)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusCreated, a)
		})
		authed.POST("/directory/sync", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			var in admin.SyncDirectoryInput
			if err := c.ShouldBindJSON(&in); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			res, err := deps.Admin.SyncDirectory(c.Request.Context(), p, in)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})
	}

	// Messaging Send route.
	if deps.Send != nil {
		authed.POST("/messages/send", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			var req send.Request
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			res, err := deps.Send.Send(c.Request.Context(), p, req)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusAccepted, res)
		})
	}

	// OpenMail routes (PAT / OAuth / Compliance-granted Admin).
	if deps.OpenMail != nil {
		authed.GET("/mailboxes/:mailbox_id/folders", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			mbID, ok := parseIDParam(c, "mailbox_id")
			if !ok {
				return
			}
			folders, err := deps.OpenMail.ListFolders(c.Request.Context(), p, mbID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"folders": folders})
		})
		authed.GET("/mailboxes/:mailbox_id/messages/:message_id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			mbID, ok := parseIDParam(c, "mailbox_id")
			if !ok {
				return
			}
			msgID, ok := parseIDParam(c, "message_id")
			if !ok {
				return
			}
			msg, err := deps.OpenMail.GetMessage(c.Request.Context(), p, mbID, msgID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, msg)
		})
	}

	// Compliance read grants.
	if deps.Grants != nil {
		authed.POST("/compliance/grants", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			// 创建授权授予必须持有 compliance:write（compliance:read 只读）；
			// 只允许为调用者自己的用户自助授予，target_mailbox_id 由服务层
			// 从授予者解析，不能指定他人邮箱（跨域越权读）。
			if !isAdminRole(p) || !p.HasScope("compliance:write") {
				writeForbidden(c)
				return
			}
			if p.AuthType == principal.AuthTypeAPIKey || p.AuthType == principal.AuthTypePAT || p.AuthType == principal.AuthTypeOAuth {
				writeForbidden(c)
				return
			}
			var req grants.RequestAndApproveParams
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			// target_mailbox_id 允许指定（合规取证跨邮箱），但必须是调用者
			// 租户内的邮箱：授予强制落在调用者租户（下方 TenantID 覆盖），
			// 域受限管理员不可创建租户级合规授予。
			if !p.IsSuperAdmin && p.DomainScope == "selected" {
				writeForbidden(c)
				return
			}
			req.TenantID = effectiveTenantID(p)
			req.ApprovedByUserID = p.UserID
			req.GrantedToUserID = p.UserID
			g, err := deps.Grants.RequestAndApprove(c.Request.Context(), req)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusCreated, g)
		})
	}

	// API Keys & PATs management.
	if deps.APIKeys != nil {
		authed.GET("/api-keys", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("api_keys:read") {
				writeForbidden(c)
				return
			}
			var tid *int64
			if p.Role != "platform_admin" {
				t := effectiveTenantID(p)
				tid = &t
			} else if raw := strings.TrimSpace(c.Query("tenant_id")); raw != "" {
				parsed, err := strconv.ParseInt(raw, 10, 64)
				if err != nil || parsed <= 0 {
					problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid tenant_id"))
					return
				}
				tid = &parsed
			}
			items, err := deps.APIKeys.List(c.Request.Context(), tid)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"api_keys": mapAPIKeysJSON(items)})
		})
		authed.POST("/api-keys", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("api_keys:write") {
				writeForbidden(c)
				return
			}
			var req struct {
				Name          string   `json:"name"`
				ScopeLevel    string   `json:"scope_level"`
				TenantID      *int64   `json:"tenant_id"`
				Scopes        []string `json:"scopes"`
				IPAllowlist   []string `json:"ip_allowlist"`
				ExpiresAt     string   `json:"expires_at"`
				ExpiresInDays int      `json:"expires_in_days"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			for _, rawScope := range req.Scopes {
				s := strings.TrimSpace(rawScope)
				if s == "tenants:read" || s == "tenants:write" || !p.HasScope(s) {
					writeForbidden(c)
					return
				}
			}
			scopeLevel := apikey.ScopeLevel(strings.TrimSpace(req.ScopeLevel))
			tenantID := req.TenantID
			if p.Role != "platform_admin" {
				scopeLevel = apikey.ScopeLevelTenant
				t := effectiveTenantID(p)
				tenantID = &t
			} else {
				if scopeLevel == "" {
					if tenantID != nil && *tenantID > 0 {
						scopeLevel = apikey.ScopeLevelTenant
					} else {
						scopeLevel = apikey.ScopeLevelPlatform
					}
				}
				switch scopeLevel {
				case apikey.ScopeLevelPlatform:
					tenantID = nil
				case apikey.ScopeLevelTenant:
					if tenantID == nil || *tenantID <= 0 {
						t := effectiveTenantID(p)
						tenantID = &t
					}
				}
			}
			var allowlist []netip.Prefix
			for _, raw := range req.IPAllowlist {
				pfx, err := netip.ParsePrefix(strings.TrimSpace(raw))
				if err != nil {
					problem.Write(c, problem.BadRequest("INVALID_CIDR", "Bad Request", err.Error()))
					return
				}
				allowlist = append(allowlist, pfx)
			}
			expiresAt, err := parseExpiration(req.ExpiresAt, req.ExpiresInDays)
			if err != nil {
				problem.Write(c, problem.BadRequest("INVALID_EXPIRES_AT", "Bad Request", err.Error()))
				return
			}
			createdBy := p.UserID
			if createdBy <= 0 {
				createdBy = 1
			}
			res, err := deps.APIKeys.Create(c.Request.Context(), apikey.CreateParams{
				TenantID:        tenantID,
				CreatedByUserID: createdBy,
				Name:            req.Name,
				ScopeLevel:      scopeLevel,
				Scopes:          req.Scopes,
				IPAllowlist:     allowlist,
				ExpiresAt:       expiresAt,
			})
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusCreated, gin.H{
				"api_key": mapAPIKeyJSON(res.Key),
				"token":   res.Plaintext,
			})
		})
		authed.DELETE("/api-keys/:id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("api_keys:write") {
				writeForbidden(c)
				return
			}
			id, ok := parseIDParam(c, "id")
			if !ok {
				return
			}
			var err error
			if p.Role == "platform_admin" {
				err = deps.APIKeys.Revoke(c.Request.Context(), id)
			} else {
				err = deps.APIKeys.RevokeForTenant(c.Request.Context(), effectiveTenantID(p), id)
			}
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.Status(http.StatusNoContent)
		})
	}

	if deps.PATs != nil {
		authed.GET("/pats", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !p.HasScope("pats:read") {
				writeForbidden(c)
				return
			}
			var tenantID int64
			switch p.Role {
			case "mailbox_user":
				if p.TenantID <= 0 || p.MailboxID <= 0 {
					writeForbidden(c)
					return
				}
				tenantID = p.TenantID
			case "admin":
				if p.TenantID <= 0 {
					writeForbidden(c)
					return
				}
				tenantID = p.TenantID
			case "platform_admin":
				tenantID = p.TenantID
				if raw := strings.TrimSpace(c.Query("tenant_id")); raw != "" {
					parsed, err := strconv.ParseInt(raw, 10, 64)
					if err != nil || parsed <= 0 {
						problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid tenant_id"))
						return
					}
					tenantID = parsed
				}
			default:
				writeForbidden(c)
				return
			}
			items, err := deps.PATs.List(c.Request.Context(), tenantID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if p.Role == "mailbox_user" {
				filtered := make([]*pat.PAT, 0, len(items))
				for _, item := range items {
					if item != nil && item.MailboxID == p.MailboxID {
						filtered = append(filtered, item)
					}
				}
				items = filtered
			} else if isSelectedDomainAdmin(p) {
				allowedMailboxes, err := allowedMailboxSetForPrincipal(c.Request.Context(), deps.Admin, p, tenantID)
				if err != nil {
					writeDomainError(c, err)
					return
				}
				filtered := make([]*pat.PAT, 0, len(items))
				for _, item := range items {
					if item != nil && allowedMailboxes[item.MailboxID] {
						filtered = append(filtered, item)
					}
				}
				items = filtered
			}
			c.JSON(http.StatusOK, gin.H{"pats": mapPATsJSON(items)})
		})
		authed.POST("/pats", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !p.HasScope("pats:write") {
				writeForbidden(c)
				return
			}
			if p.Role != "platform_admin" && p.Role != "admin" && p.Role != "mailbox_user" {
				writeForbidden(c)
				return
			}
			var req struct {
				TenantID      int64    `json:"tenant_id"`
				MailboxID     int64    `json:"mailbox_id"`
				Name          string   `json:"name"`
				Scopes        []string `json:"scopes"`
				ExpiresAt     string   `json:"expires_at"`
				ExpiresInDays int      `json:"expires_in_days"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			if len(req.Scopes) == 0 {
				problem.Write(c, problem.BadRequest("INVALID_SCOPES", "Bad Request", "scopes must not be empty"))
				return
			}
			cleanScopes := make([]string, 0, len(req.Scopes))
			for _, rawScope := range req.Scopes {
				s := strings.TrimSpace(rawScope)
				if s == "" || s == "*" {
					problem.Write(c, problem.BadRequest("INVALID_SCOPES", "Bad Request", "invalid or wildcard scope"))
					return
				}
				if !p.HasScope(s) {
					problem.Write(c, problem.Forbidden("FORBIDDEN_SCOPE", "Forbidden", "cannot grant scope not held by caller"))
					return
				}
				if p.Role == "mailbox_user" && !isMailboxSafePATScope(s) {
					problem.Write(c, problem.Forbidden("FORBIDDEN_SCOPE", "Forbidden", "scope not allowed for mailbox_user"))
					return
				}
				cleanScopes = append(cleanScopes, s)
			}
			req.Scopes = cleanScopes
			var tenantID, mailboxID, userID int64
			switch p.Role {
			case "mailbox_user":
				if p.TenantID <= 0 || p.MailboxID <= 0 {
					writeForbidden(c)
					return
				}
				tenantID = p.TenantID
				mailboxID = p.MailboxID
				userID = p.UserID
			case "admin":
				if p.TenantID <= 0 {
					writeForbidden(c)
					return
				}
				tenantID = p.TenantID
				mailboxID = p.MailboxID
				if mailboxID <= 0 {
					mailboxID = req.MailboxID
				}
				userID = p.UserID
			case "platform_admin":
				tenantID = p.TenantID
				if tenantID <= 0 {
					tenantID = req.TenantID
				}
				mailboxID = p.MailboxID
				if mailboxID <= 0 {
					mailboxID = req.MailboxID
				}
				userID = p.UserID
			}
			if userID <= 0 {
				userID = 1
			}
			if isSelectedDomainAdmin(p) {
				allowedMailboxes, err := allowedMailboxSetForPrincipal(c.Request.Context(), deps.Admin, p, tenantID)
				if err != nil {
					writeDomainError(c, err)
					return
				}
				if mailboxID <= 0 || !allowedMailboxes[mailboxID] {
					writeForbidden(c)
					return
				}
			}
			expiresAt, err := parseExpiration(req.ExpiresAt, req.ExpiresInDays)
			if err != nil {
				problem.Write(c, problem.BadRequest("INVALID_EXPIRES_AT", "Bad Request", err.Error()))
				return
			}
			res, err := deps.PATs.Create(c.Request.Context(), pat.CreateParams{
				TenantID:  tenantID,
				MailboxID: mailboxID,
				UserID:    userID,
				Name:      req.Name,
				Scopes:    req.Scopes,
				ExpiresAt: expiresAt,
			})
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusCreated, gin.H{
				"pat":   mapPATJSON(res.Token),
				"token": res.Plaintext,
			})
		})
		authed.DELETE("/pats/:id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !p.HasScope("pats:write") {
				writeForbidden(c)
				return
			}
			id, ok := parseIDParam(c, "id")
			if !ok {
				return
			}
			var err error
			switch p.Role {
			case "mailbox_user":
				if p.TenantID <= 0 || p.MailboxID <= 0 {
					writeForbidden(c)
					return
				}
				err = deps.PATs.RevokeForMailbox(c.Request.Context(), p.TenantID, p.MailboxID, id)
			case "admin":
				if p.TenantID <= 0 {
					writeForbidden(c)
					return
				}
				if isSelectedDomainAdmin(p) {
					allowedMailboxes, listErr := allowedMailboxSetForPrincipal(c.Request.Context(), deps.Admin, p, p.TenantID)
					if listErr != nil {
						writeDomainError(c, listErr)
						return
					}
					items, listErr := deps.PATs.List(c.Request.Context(), p.TenantID)
					if listErr != nil {
						writeDomainError(c, listErr)
						return
					}
					var target *pat.PAT
					for _, item := range items {
						if item != nil && item.ID == id {
							target = item
							break
						}
					}
					if target == nil {
						writeDomainError(c, pat.ErrNotFound)
						return
					}
					if !allowedMailboxes[target.MailboxID] {
						writeForbidden(c)
						return
					}
				}
				err = deps.PATs.RevokeForTenant(c.Request.Context(), p.TenantID, id)
			case "platform_admin":
				err = deps.PATs.Revoke(c.Request.Context(), id)
			default:
				writeForbidden(c)
				return
			}
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.Status(http.StatusNoContent)
		})
	}

	// Webhook endpoints & replay (tenant-wide resources; selected-domain admins are forbidden).
	if deps.Webhooks != nil {
		authed.GET("/webhooks", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "webhooks:read")
			if !ok {
				return
			}
			items, err := deps.Webhooks.ListEndpoints(c.Request.Context(), tenantID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"webhooks": mapWebhooksJSON(items)})
		})
		authed.POST("/webhooks", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "webhooks:write")
			if !ok {
				return
			}
			var req struct {
				URL        string   `json:"url"`
				EventTypes []string `json:"event_types"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			secret := randomWebhookSecret()
			ep, err := deps.Webhooks.CreateEndpoint(c.Request.Context(), tenantID, req.URL, req.EventTypes, secret)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusCreated, gin.H{
				"endpoint": mapWebhookJSON(ep),
				"secret":   secret,
			})
		})
		authed.PATCH("/webhooks/:id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "webhooks:write")
			if !ok {
				return
			}
			id, ok := parseIDParam(c, "id")
			if !ok {
				return
			}
			var req struct {
				Enabled *bool `json:"enabled"`
			}
			if err := c.ShouldBindJSON(&req); err != nil || req.Enabled == nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "enabled boolean is required"))
				return
			}
			ep, err := deps.Webhooks.UpdateEndpointEnabled(c.Request.Context(), tenantID, id, *req.Enabled)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"endpoint": mapWebhookJSON(ep)})
		})
		authed.DELETE("/webhooks/:id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "webhooks:write")
			if !ok {
				return
			}
			id, ok := parseIDParam(c, "id")
			if !ok {
				return
			}
			if err := deps.Webhooks.DeleteEndpoint(c.Request.Context(), tenantID, id); err != nil {
				writeDomainError(c, err)
				return
			}
			c.Status(http.StatusNoContent)
		})
		replay := func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "webhooks:write")
			if !ok {
				return
			}
			delID, ok := parseIDParam(c, "delivery_id")
			if !ok {
				return
			}
			var endpoint int64
			if raw, exists := c.GetQuery("endpoint_id"); exists {
				var err error
				if endpoint, err = strconv.ParseInt(raw, 10, 64); err != nil || endpoint <= 0 {
					problem.Write(c, problem.New(400, "INVALID_PARAMS", "Bad Request", "invalid endpoint"))
					return
				}
			}
			key := strings.TrimSpace(c.GetHeader("Idempotency-Key"))
			if key != "" {
				key = fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%d/%d/%s", tenantID, p.UserID, key))))
			}
			var id int64
			var err error
			if c.Request.Method == http.MethodGet {
				id, err = deps.Webhooks.ReplayReceipt(c.Request.Context(), tenantID, delID, endpoint, key)
				if errors.Is(err, webhook.ErrDeliveryNotFound) {
					c.Header("Cache-Control", "no-store")
					problem.Write(c, problem.New(404, "REPLAY_RECEIPT_NOT_FOUND", "Not Found", "no receipt for this replay request"))
					return
				}
			} else {
				id, err = deps.Webhooks.ReplayOnce(c.Request.Context(), tenantID, delID, endpoint, key)
			}
			if id == 0 {
				if errors.Is(err, webhook.ErrReplayConflict) {
					problem.Write(c, problem.New(409, "REPLAY_CONFLICT", "Conflict", "replay target changed"))
					return
				}
				writeDomainError(c, err)
				return
			}
			c.Header("Cache-Control", "no-store")
			if c.Request.Method == http.MethodGet {
				c.JSON(http.StatusOK, gin.H{"delivery_id": id})
				return
			}
			c.Header("X-UrMail-Delivery-ID", strconv.FormatInt(id, 10))
			c.Status(http.StatusAccepted)
		}
		authed.POST("/webhooks/deliveries/:delivery_id/replay", replay)
		authed.GET("/webhooks/deliveries/:delivery_id/replay", replay)
		authed.GET("/webhooks/:id/deliveries", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "webhooks:read")
			if !ok {
				return
			}
			endpointID, ok := parseIDParam(c, "id")
			if !ok {
				return
			}
			limit, _ := strconv.Atoi(c.Query("limit"))
			items, nextCursor, hasMore, err := deps.Webhooks.ListDeliveries(c.Request.Context(), tenantID, endpointID, c.Query("cursor"), limit)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			out := make([]gin.H, 0, len(items))
			for _, d := range items {
				out = append(out, gin.H{
					"id":              d.ID,
					"tenant_id":       d.TenantID,
					"endpoint_id":     d.EndpointID,
					"replay_of":       d.ReplayOf,
					"event_id":        d.EventID,
					"event_type":      d.EventType,
					"attempt":         d.Attempt,
					"status":          d.Status,
					"http_status":     d.HTTPStatus,
					"error":           d.Error,
					"next_retry_at":   d.NextRetryAt,
					"first_failed_at": d.FirstFailedAt,
					"created_at":      d.CreatedAt,
					"delivered_at":    d.DeliveredAt,
				})
			}
			c.JSON(http.StatusOK, gin.H{
				"items": out,
				"page_info": gin.H{
					"next_cursor": nextCursor,
					"has_more":    hasMore,
				},
			})
		})
	}

	// SSO metadata / LDAP sync.
	if deps.SSO != nil {
		authed.GET("/sso/providers", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			// SSO/LDAP 提供方是租户级配置：域受限管理员不可读写。
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "sso:read")
			if !ok {
				return
			}
			items, err := deps.SSO.ListProviders(c.Request.Context(), tenantID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"providers": mapSSOProvidersJSON(items)})
		})
		authed.GET("/sso/saml/metadata", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "sso:read")
			if !ok {
				return
			}
			providerID, ok := parseIDQuery(c, "provider_id")
			if !ok {
				return
			}
			meta, err := deps.SSO.GenerateSPMetadata(c.Request.Context(), tenantID, providerID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.Data(http.StatusOK, "application/samlmetadata+xml", meta)
		})
		authed.POST("/sso/providers", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "sso:write")
			if !ok {
				return
			}
			var req struct {
				Name     string          `json:"name"`
				Protocol sso.Protocol    `json:"protocol"`
				Enabled  *bool           `json:"enabled"`
				Config   json.RawMessage `json:"config"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			enabled := true
			if req.Enabled != nil {
				enabled = *req.Enabled
			}
			var cfg any = map[string]any{}
			if len(req.Config) > 0 {
				var parsed any
				if err := json.Unmarshal(req.Config, &parsed); err != nil {
					problem.Write(c, problem.BadRequest("INVALID_CONFIG", "Bad Request", err.Error()))
					return
				}
				cfg = parsed
			}
			prov, err := deps.SSO.RegisterProvider(c.Request.Context(), tenantID, req.Name, req.Protocol, enabled, cfg)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusCreated, gin.H{"provider": mapSSOProviderJSON(*prov)})
		})
		authed.PATCH("/sso/providers/:id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "sso:write")
			if !ok {
				return
			}
			id, ok := parseIDParam(c, "id")
			if !ok {
				return
			}
			var req struct {
				Name    string          `json:"name"`
				Enabled *bool           `json:"enabled"`
				Config  json.RawMessage `json:"config"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			var cfg any
			if len(req.Config) > 0 {
				var parsed any
				if err := json.Unmarshal(req.Config, &parsed); err != nil {
					problem.Write(c, problem.BadRequest("INVALID_CONFIG", "Bad Request", err.Error()))
					return
				}
				cfg = parsed
			}
			prov, err := deps.SSO.UpdateProviderConfig(c.Request.Context(), tenantID, id, req.Name, req.Enabled, cfg)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"provider": mapSSOProviderJSON(*prov)})
		})
		authed.DELETE("/sso/providers/:id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "sso:write")
			if !ok {
				return
			}
			id, ok := parseIDParam(c, "id")
			if !ok {
				return
			}
			if err := deps.SSO.DeleteProvider(c.Request.Context(), tenantID, id); err != nil {
				writeDomainError(c, err)
				return
			}
			c.Status(http.StatusNoContent)
		})
		authed.POST("/sso/providers/:id/sync", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "sso:write")
			if !ok {
				return
			}
			id, ok := parseIDParam(c, "id")
			if !ok {
				return
			}
			run, err := deps.SSO.SyncDirectory(c.Request.Context(), tenantID, id)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"run": run})
		})
		authed.GET("/sso/providers/:id/sync-runs", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if isSelectedDomainAdmin(p) {
				writeForbidden(c)
				return
			}
			tenantID, ok := resolveAdminTenantID(c, p, "sso:read")
			if !ok {
				return
			}
			id, ok := parseIDParam(c, "id")
			if !ok {
				return
			}
			limit, _ := strconv.Atoi(c.Query("limit"))
			runs, err := deps.SSO.ListLDAPSyncRuns(c.Request.Context(), tenantID, id, limit)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"runs": runs})
		})
	}

	// OAuth 2.1 management (platform settings, client approval, user authorizations).
	if deps.OAuth != nil {
		authed.GET("/oauth/settings", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			// Dynamic registration and operator-approval policy is platform-wide
			// state, so only a live platform administrator (super admin) may read it.
			if !requirePlatformAdminScope(c, p, "oauth:read") {
				return
			}
			cfg, err := deps.OAuth.GetSettings(c.Request.Context())
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, cfg)
		})
		authed.PATCH("/oauth/settings", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			// This mutates the single platform OAuthSettings row for every tenant; a
			// tenant admin holding oauth:write must not be able to relax it.
			if !requirePlatformAdminScope(c, p, "oauth:write") {
				return
			}
			var req struct {
				DynamicRegistrationEnabled bool `json:"dynamic_registration_enabled"`
				RequireOperatorApproval    bool `json:"require_operator_approval"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			cfg, err := deps.OAuth.UpdateSettings(c.Request.Context(), req.DynamicRegistrationEnabled, req.RequireOperatorApproval)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, cfg)
		})
		authed.GET("/oauth/clients", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("oauth:read") {
				writeForbidden(c)
				return
			}
			var tid *int64
			if p.Role != "platform_admin" {
				t := effectiveTenantID(p)
				tid = &t
			} else if raw := strings.TrimSpace(c.Query("tenant_id")); raw != "" {
				parsed, err := strconv.ParseInt(raw, 10, 64)
				if err != nil || parsed <= 0 {
					problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid tenant_id"))
					return
				}
				tid = &parsed
			}
			clients, err := deps.OAuth.ListClients(c.Request.Context(), tid)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"clients": clients})
		})
		authed.PATCH("/oauth/clients/:client_id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			// Approving a client is the platform operator gate for
			// require_operator_approval; a tenant admin must not self-approve.
			if !requirePlatformAdminScope(c, p, "oauth:write") {
				return
			}
			clientID := strings.TrimSpace(c.Param("client_id"))
			var req struct {
				Approved bool `json:"approved"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			client, err := deps.OAuth.SetClientApproved(c.Request.Context(), clientID, req.Approved)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"client": client})
		})
		authed.DELETE("/oauth/clients/:client_id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("oauth:write") {
				writeForbidden(c)
				return
			}
			clientID := strings.TrimSpace(c.Param("client_id"))
			client, err := findOAuthClientForPrincipal(c.Request.Context(), deps, p, clientID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			// Tenant admins may revoke only a client owned by their own tenant;
			// tenant-less platform clients stay operator-only.
			if !isSuperAdmin(p) {
				if client.TenantID == nil || *client.TenantID != effectiveTenantID(p) {
					writeForbidden(c)
					return
				}
			}
			if err := deps.OAuth.RevokeClient(c.Request.Context(), clientID); err != nil {
				writeDomainError(c, err)
				return
			}
			c.Status(http.StatusNoContent)
		})
		authed.POST("/oauth/authorize", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if p.TenantID <= 0 {
				writeForbidden(c)
				return
			}
			// OAuth 2.1 authorization code issuance MUST come from an interactive
			// session (admin or mailbox): non-interactive credentials (urk_ API key,
			// urp_ PAT, or OAuth bearer token) must never mint authorization codes
			// or escalate across scopes / RBAC roles.
			if p.AuthType != principal.AuthTypeSession {
				writeForbidden(c)
				return
			}
			var body struct {
				oauth.AuthorizeRequest
				SubjectType string `json:"subject_type,omitempty"`
			}
			if err := c.ShouldBindJSON(&body); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			req := body.AuthorizeRequest
			if strings.TrimSpace(req.SubType) == "" && strings.TrimSpace(body.SubjectType) != "" {
				req.SubType = strings.TrimSpace(body.SubjectType)
			}
			req.TenantID = p.TenantID
			if strings.TrimSpace(req.SubType) == "" {
				switch {
				case strings.TrimSpace(req.ClientID) == oauth.OfficialPublicClientID || isAllMemberScopes(strings.Join(req.Scopes, " ")):
					req.SubType = oauth.SubTypeMailbox
				case p.SubType != "":
					req.SubType = p.SubType
				case isAdminRole(p) && p.UserID > 0 && p.MailboxID <= 0:
					req.SubType = oauth.SubTypeAdmin
				default:
					req.SubType = oauth.SubTypeMailbox
				}
			}
			if req.SubType == oauth.SubTypeAdmin {
				if !isAdminRole(p) || p.UserID <= 0 {
					writeForbidden(c)
					return
				}
				req.UserID = p.UserID
				req.MailboxID = 0
				req.AdminPermissions = p.Scopes
				req.IsSuperAdmin = p.IsSuperAdmin
				req.DomainScope = p.DomainScope
				req.AllowedDomainIDs = p.AllowedDomainIDs
			} else {
				if p.AuthType == principal.AuthTypeSession && p.MailboxID <= 0 && deps.MailboxSessionResolver != nil {
					if mbP, err := deps.MailboxSessionResolver(c.Request.Context(), c.Request); err == nil && mbP != nil && mbP.MailboxID > 0 && mbP.TenantID == p.TenantID {
						p = *mbP
					}
				}
				if p.SubType == principal.SubTypeAdmin || (p.MailboxID <= 0 && p.AccountProfileID <= 0) {
					writeForbidden(c)
					return
				}
				if req.DeviceID != "" && !isValidOAuthDeviceID(req.DeviceID) {
					problem.Write(c, problem.BadRequest("INVALID_DEVICE_ID", "Invalid Device ID", "device_id must be 1..128 characters from [A-Za-z0-9._-]"))
					return
				}
				req.MailboxID = p.MailboxID
				req.AccountProfileID = p.AccountProfileID
				if req.AccountProfileID <= 0 && req.MailboxID > 0 && s.platformPool != nil {
					var profID int64
					if err := s.platformPool.QueryRow(c.Request.Context(),
						`SELECT id FROM mailbox.account_profiles WHERE tenant_id = $1 AND primary_mailbox_id = $2`,
						req.TenantID, req.MailboxID,
					).Scan(&profID); err == nil && profID > 0 {
						req.AccountProfileID = profID
					}
				}
				req.UserID = 0
			}
			res, err := deps.OAuth.Authorize(c.Request.Context(), req)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})
		authed.GET("/oauth/device/lookup", func(c *gin.Context) {
			if deps.OAuth == nil {
				problem.Write(c, problem.New(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Service Unavailable", "device flow unavailable"))
				return
			}
			p, _ := principal.FromContext(c.Request.Context())
			if p.AuthType != principal.AuthTypeSession {
				writeForbidden(c)
				return
			}
			userCode := strings.ToUpper(strings.TrimSpace(c.Query("user_code")))
			if userCode == "" {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "user_code is required"))
				return
			}
			info, err := deps.OAuth.LookupDeviceCodeByUserCode(c.Request.Context(), userCode)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, info)
		})
		authed.POST("/oauth/device/approve", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			// 设备授权批准只接受交互会话主体（无论走 deps.OAuth 还是 oauthBrowser 兜底）。
			if p.AuthType != principal.AuthTypeSession {
				writeForbidden(c)
				return
			}
			if deps.OAuth != nil {
				var req struct {
					UserCode string `json:"user_code"`
					Approved *bool  `json:"approved"`
					Deny     bool   `json:"deny"`
					DeviceID string `json:"device_id"`
				}
				if err := c.ShouldBindJSON(&req); err != nil {
					problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
					return
				}
				userCode := strings.ToUpper(strings.TrimSpace(req.UserCode))
				if userCode == "" {
					problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "user_code is required"))
					return
				}
				deviceID := strings.TrimSpace(req.DeviceID)
				if deviceID != "" && !isValidOAuthDeviceID(deviceID) {
					problem.Write(c, problem.BadRequest("INVALID_DEVICE_ID", "Invalid Device ID", "device_id must be 1..128 characters from [A-Za-z0-9._-]"))
					return
				}
				deny := req.Deny || (req.Approved != nil && !*req.Approved)
				wantsMailbox := false
				if info, lookupErr := deps.OAuth.LookupDeviceCodeByUserCode(c.Request.Context(), userCode); lookupErr == nil && info != nil {
					switch strings.TrimSpace(info.SubType) {
					case oauth.SubTypeMailbox:
						wantsMailbox = true
					case oauth.SubTypeAdmin:
						wantsMailbox = false
					default:
						wantsMailbox = strings.TrimSpace(info.ClientID) == oauth.OfficialPublicClientID ||
							isAllMemberScopes(strings.Join(info.Scopes, " "))
					}
				}
				if wantsMailbox && p.AuthType == principal.AuthTypeSession && p.MailboxID <= 0 {
					if deps.MailboxSessionResolver != nil {
						if mbP, err := deps.MailboxSessionResolver(c.Request.Context(), c.Request); err == nil && mbP != nil && mbP.MailboxID > 0 && mbP.TenantID == effectiveTenantID(p) {
							p = *mbP
						}
					}
					if p.SubType == principal.SubTypeAdmin || (p.MailboxID <= 0 && p.AccountProfileID <= 0) {
						writeForbidden(c)
						return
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
				tenantID := effectiveTenantID(p)
				accountProfileID := p.AccountProfileID
				if subType == oauth.SubTypeMailbox && accountProfileID <= 0 && p.MailboxID > 0 && s.platformPool != nil {
					var profID int64
					if err := s.platformPool.QueryRow(c.Request.Context(),
						`SELECT id FROM mailbox.account_profiles WHERE tenant_id = $1 AND primary_mailbox_id = $2`,
						tenantID, p.MailboxID,
					).Scan(&profID); err == nil && profID > 0 {
						accountProfileID = profID
					}
				}
				err := deps.OAuth.ApproveDeviceCode(c.Request.Context(), oauth.ApproveDeviceCodeRequest{
					UserCode:         userCode,
					TenantID:         tenantID,
					SubType:          subType,
					UserID:           p.UserID,
					MailboxID:        p.MailboxID,
					AccountProfileID: accountProfileID,
					DeviceID:         deviceID,
					IsSuperAdmin:     p.IsSuperAdmin,
					DomainScope:      p.DomainScope,
					AllowedDomainIDs: p.AllowedDomainIDs,
					AdminPermissions: p.Scopes,
					Deny:             deny,
				})
				if err != nil {
					writeDomainError(c, err)
					return
				}
				status := "approved"
				if deny {
					status = "denied"
				}
				c.JSON(http.StatusOK, gin.H{
					"status":    status,
					"user_code": userCode,
				})
				return
			}
			if s.oauthBrowser != nil {
				s.oauthBrowser.HandleDeviceApprove(c)
				return
			}
			problem.Write(c, problem.New(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Service Unavailable", "device flow unavailable"))
		})
		authed.DELETE("/oauth/devices/:device_id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if p.TenantID <= 0 {
				writeForbidden(c)
				return
			}
			deviceID := strings.TrimSpace(c.Param("device_id"))
			if deviceID == "" {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "device_id is required"))
				return
			}
			var (
				revoked int64
				err     error
			)
			if isPlatformAdmin(p) && p.HasScope("oauth:write") && !isSelectedDomainAdmin(p) {
				revoked, err = deps.OAuth.RevokeDeviceTokens(c.Request.Context(), effectiveTenantID(p), deviceID)
			} else {
				// Non-platform self-revocation strictly requires either an interactive
				// session or an OAuth token bound to this exact device_id (an unbound
				// OAuth token with DeviceID == "", a PAT, or an API key must never
				// revoke user devices).
				if p.AuthType != principal.AuthTypeSession && (p.AuthType != principal.AuthTypeOAuth || p.DeviceID != deviceID) {
					writeForbidden(c)
					return
				}
				subType := p.SubType
				if subType == "" {
					if p.MailboxID > 0 || p.AccountProfileID > 0 {
						subType = oauth.SubTypeMailbox
					} else {
						subType = oauth.SubTypeAdmin
					}
				}
				accountProfileID := p.AccountProfileID
				if subType == oauth.SubTypeMailbox && accountProfileID <= 0 && p.MailboxID > 0 && s.platformPool != nil {
					var profID int64
					if scanErr := s.platformPool.QueryRow(c.Request.Context(),
						`SELECT id FROM mailbox.account_profiles WHERE tenant_id = $1 AND primary_mailbox_id = $2`,
						p.TenantID, p.MailboxID,
					).Scan(&profID); scanErr == nil && profID > 0 {
						accountProfileID = profID
					}
				}
				revoked, err = deps.OAuth.RevokeDeviceTokensForSubject(
					c.Request.Context(), p.TenantID, subType, p.UserID, p.MailboxID, accountProfileID, deviceID,
				)
			}
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"device_id": deviceID, "revoked": revoked})
		})
		authed.GET("/oauth/authorizations", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if p.TenantID <= 0 {
				writeForbidden(c)
				return
			}
			var mbPtr *int64
			if p.MailboxID > 0 {
				mb := p.MailboxID
				mbPtr = &mb
			}
			items, err := deps.OAuth.ListUserAuthorizations(c.Request.Context(), p.TenantID, p.UserID, mbPtr)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"authorizations": items})
		})
		authed.DELETE("/oauth/authorizations/:client_id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if p.TenantID <= 0 {
				writeForbidden(c)
				return
			}
			clientID := strings.TrimSpace(c.Param("client_id"))
			// Mailbox subjects store user_id NULL; revoke by the actual subject
			// columns (admin user vs mailbox/account profile) instead of p.UserID only.
			subType := p.SubType
			if subType == "" {
				if p.MailboxID > 0 || p.AccountProfileID > 0 {
					subType = oauth.SubTypeMailbox
				} else {
					subType = oauth.SubTypeAdmin
				}
			}
			if err := deps.OAuth.RevokeUserAuthorizationForSubject(c.Request.Context(), p.TenantID, subType, p.UserID, p.MailboxID, p.AccountProfileID, clientID); err != nil {
				writeDomainError(c, err)
				return
			}
			c.Status(http.StatusNoContent)
		})
	}

	// Plugins & Marketplace (WASM v2 generic endpoints).
	if deps.Plugins != nil {
		authed.GET("/plugins", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:read") {
				writeForbidden(c)
				return
			}
			allPlugins, err := deps.Plugins.ListPlugins(c.Request.Context())
			if err != nil {
				writeDomainError(c, err)
				return
			}
			out := make([]gin.H, 0, len(allPlugins))
			for _, pl := range allPlugins {
				if v2, err := deps.Plugins.GetPlugin(c.Request.Context(), pl.ID); err == nil {
					pl = v2
				}
				var maskedCfg map[string]any
				if plain, decErr := deps.Plugins.GetPluginConfigDecrypted(c.Request.Context(), pl.ID, deps.PluginConfigPepper); decErr == nil && len(plain) > 0 {
					if maskedRaw, _, mErr := plugin.MaskConfigSecrets(pl.Manifest.ConfigSchema, plain); mErr == nil {
						_ = json.Unmarshal(maskedRaw, &maskedCfg)
					}
				} else if deps.PluginHost != nil && deps.PluginHost.Store != nil {
					if selfCfg, sErr := deps.PluginHost.Store.GetPluginConfig(c.Request.Context(), pl.ID); sErr == nil && selfCfg.Config != nil {
						if raw, mErr := json.Marshal(selfCfg.Config); mErr == nil {
							if maskedRaw, _, maskErr := plugin.MaskConfigSecrets(pl.Manifest.ConfigSchema, raw); maskErr == nil {
								_ = json.Unmarshal(maskedRaw, &maskedCfg)
							}
						}
					}
				}
				if maskedCfg == nil {
					maskedCfg = map[string]any{}
				}
				item := gin.H{
					"id":                          pl.ID,
					"plugin_id":                   pl.ID,
					"version":                     pl.Version,
					"active_version":              pl.ActiveVersion,
					"staged_version":              pl.StagedVersion,
					"publisher":                   pl.Publisher,
					"image_digest":                pl.ImageDigest,
					"manifest":                    pl.Manifest,
					"config":                      maskedCfg,
					"approved_by_operator":        pl.ApprovedByOperator,
					"enabled":                     pl.Enabled,
					"approved_scopes":             pl.ApprovedScopes,
					"approved_hosts":              pl.ApprovedHosts,
					"approved_host_capabilities":  pl.ApprovedHostCapabilities,
					"status":                      pl.Status,
					"last_error":                  pl.LastError,
					"incompatible_reason":         pl.IncompatibleReason,
					"checked_core_version":        pl.CheckedCoreVersion,
					"was_enabled_before_incompat": pl.WasEnabledBeforeIncompat,
					"domain_scope":                pl.DomainScope,
					"auto_update":                 pl.AutoUpdate,
					"install_source":              pl.InstallSource,
					"warning_untested":            pl.WarningUntested,
					"installed_at":                pl.InstalledAt,
					"updated_at":                  pl.UpdatedAt,
				}
				item["catalog_source_id"] = pl.CatalogSourceID
				if pl.StagedVersion != "" {
					if pkg, err := deps.Plugins.GetPackage(c.Request.Context(), pl.ID, pl.StagedVersion); err == nil {
						item["staged_manifest"] = pkg.Manifest
						item["staged_digest"] = pkg.Digest
					}
				}
				if len(pl.Manifest.UserSettingsSchema) > 0 {
					item["user_settings_schema"] = pl.Manifest.UserSettingsSchema
				}
				if len(pl.Manifest.ConsoleMenus) > 0 {
					item["console_menus"] = pl.Manifest.ConsoleMenus
				}
				if pl.PendingPermissionDiff != nil {
					item["permission_diff"] = pl.PendingPermissionDiff
				}
				out = append(out, item)
			}
			c.JSON(http.StatusOK, gin.H{"plugins": out, "dev_mode": plugin.IsExtensionDevMode()})
		})

		authed.POST("/plugins/inspect", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:write") {
				writeForbidden(c)
				return
			}
			if deps.Plugins == nil {
				problem.Write(c, problem.New(http.StatusServiceUnavailable, "PLUGIN_UNAVAILABLE", "Service Unavailable", "plugin service is not configured"))
				return
			}
			var req struct {
				PackageB64 string `json:"package_b64"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			if strings.TrimSpace(req.PackageB64) == "" {
				problem.Write(c, problem.BadRequest("PACKAGE_REQUIRED", "Bad Request", "package_b64 is required"))
				return
			}
			archiveBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(req.PackageB64))
			if err != nil {
				problem.Write(c, problem.BadRequest("INVALID_PACKAGE", "Bad Request", "invalid base64 package_b64"))
				return
			}
			res, err := deps.Plugins.InspectPackage(c.Request.Context(), archiveBytes)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})

		authed.POST("/plugins", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !isSuperAdmin(p) || !p.HasScope("plugins:write") {
				writeForbidden(c)
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			var req struct {
				PackageB64           string   `json:"package_b64"`
				AllowUnsigned        bool     `json:"allow_unsigned"`
				ForceInstallDisabled bool     `json:"force_install_disabled"`
				AutoEnable           bool     `json:"auto_enable"`
				ApprovedScopes       []string `json:"approved_scopes"`
				ApprovedHosts        []string `json:"approved_hosts"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			if req.AllowUnsigned {
				problem.Write(c, problem.Forbidden("FORBIDDEN", "Forbidden", "unsigned packages are not permitted via web console upload; use urmailctl plugin install --allow-unsigned in development mode"))
				return
			}
			if strings.TrimSpace(req.PackageB64) == "" {
				problem.Write(c, problem.BadRequest("PACKAGE_REQUIRED", "Bad Request", "package_b64 is required"))
				return
			}
			archiveBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(req.PackageB64))
			if err != nil {
				problem.Write(c, problem.BadRequest("INVALID_PACKAGE", "Bad Request", "invalid base64 package_b64"))
				return
			}
			pkg, err := deps.Plugins.InstallPackageWithOptions(c.Request.Context(), archiveBytes, plugin.InstallPackageOptions{
				AllowUnsigned:        req.AllowUnsigned,
				ForceInstallDisabled: req.ForceInstallDisabled,
				InstallSource:        "upload",
			})
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "install", pkg.PluginID, pkg.Digest, authMethod, "")
				if pkg.PublisherClaimed {
					// A legacy plugin without a recorded publisher was claimed by the
					// publisher whose signature verified; keep an audit trail of it.
					deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "publisher_claim", pkg.PluginID, pkg.Publisher, authMethod, "")
				}
			}
			if req.AutoEnable {
				rec, enabled, enableErr := autoEnableInstalledPlugin(c.Request.Context(), deps, p, pkg, req.ApprovedScopes, req.ApprovedHosts, authMethod)
				resp := gin.H{"plugin": rec, "package": pkg, "enabled": enabled}
				if enableErr != "" {
					resp["enable_error"] = enableErr
				}
				c.JSON(http.StatusCreated, resp)
				return
			}
			c.JSON(http.StatusCreated, gin.H{"package": pkg})
		})

		authed.POST("/plugins/:id/enable", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			if pluginID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
				return
			}
			var req struct {
				Version string `json:"version"`
				Digest  string `json:"digest"`

				ApprovedScopes           []string              `json:"approved_scopes"`
				ApprovedHosts            []string              `json:"approved_hosts"`
				ApprovedHostCapabilities []string              `json:"approved_host_capabilities"`
				ApprovedHooks            []plugin.HookManifest `json:"approved_hooks"`
				// ApprovedBackendHooks is optional: absent keeps the previous approval (or all
				// declared hooks on the first approval); [] approves none.
				ApprovedBackendHooks []plugin.BackendHookManifest `json:"approved_backend_hooks"`
			}
			if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "invalid approval"))
				return
			}
			pl, err := deps.Plugins.GetPlugin(c.Request.Context(), pluginID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if !checkInstalledApproval(c, pl, req.Version, req.Digest, req.ApprovedScopes, req.ApprovedHosts, req.ApprovedHostCapabilities) {
				return
			}
			rec, err := deps.Plugins.EnablePluginWithOptions(c.Request.Context(), pluginID, plugin.EnablePluginOptions{
				ExpectedVersion: req.Version, ExpectedDigest: req.Digest,
				ApprovedScopes:           req.ApprovedScopes,
				ApprovedHosts:            req.ApprovedHosts,
				ApprovedHostCapabilities: req.ApprovedHostCapabilities,
				ApprovedHooks:            req.ApprovedHooks,
				ApprovedBackendHooks:     req.ApprovedBackendHooks,
			})
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "enable", rec.ID, rec.ActiveVersion, authMethod, "")
			}
			c.JSON(http.StatusOK, gin.H{"plugin": rec})
		})

		authed.POST("/plugins/:id/restore", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			if pluginID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
				return
			}
			pl, err := deps.Plugins.GetPlugin(c.Request.Context(), pluginID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			var req struct {
				Version string `json:"version"`
				Digest  string `json:"digest"`

				ApproveExpanded          bool     `json:"approve_expanded"`
				ApprovedScopes           []string `json:"approved_scopes"`
				ApprovedHosts            []string `json:"approved_hosts"`
				ApprovedHostCapabilities []string `json:"approved_host_capabilities"`
			}
			if c.Request.Body != nil && c.Request.ContentLength != 0 {
				if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
					problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
					return
				}
			}
			if !checkInstalledApproval(c, pl, req.Version, req.Digest, req.ApprovedScopes, req.ApprovedHosts, req.ApprovedHostCapabilities) {
				return
			}
			// A staged upgrade is approved against the staged manifest: the stored one
			// still describes the running version and would silently drop every
			// permission the new version adds.
			restoreManifest := pl.Manifest
			if sm, ok := deps.Plugins.StagedManifest(c.Request.Context(), pl); ok {
				restoreManifest = sm
			}
			var authMethod string
			// Step-Up is required whenever the request asks to approve expanded
			// permissions (approve_expanded=true, regardless of the plugin's current
			// status), when the target manifest actually expands permissions, while a
			// re-approval/staged upgrade is pending, and for any plugin that runs code
			// in the browser or serves content under the platform origin. Only a plain
			// restore of an already approved, headless plugin without expansion skips it.
			expansion := contracts.ComputePermissionDiff(
				plugin.ApprovedPermissionSnapshot(pl),
				restoreManifest.PermissionSnapshot(),
			).HasExpansion()
			needsStepUp := pl.CatalogSourceID != 0 || pl.InstallSource == "catalog" || req.ApproveExpanded ||
				expansion ||
				pl.Status == plugin.StatusPendingReapproval ||
				strings.TrimSpace(pl.StagedVersion) != "" ||
				pluginNeedsExtraStepUp(restoreManifest)
			if needsStepUp {
				var ok bool
				authMethod, ok = requireStepUp(c, deps)
				if !ok {
					return
				}
			}
			if pl.Status == plugin.StatusPendingReapproval && !req.ApproveExpanded {
				problem.Write(c, problem.BadRequest("REAPPROVAL_REQUIRED", "Bad Request", "approve_expanded=true is required to restore plugin with expanded permissions"))
				return
			}
			var rec plugin.PluginRecord
			if req.Version == "" && req.Digest == "" {
				rec, err = deps.Plugins.RestorePlugin(c.Request.Context(), pluginID, req.ApproveExpanded, req.ApprovedScopes, req.ApprovedHosts, req.ApprovedHostCapabilities)
			} else {
				rec, err = deps.Plugins.RestorePluginWithOptions(c.Request.Context(), pluginID, plugin.RestorePluginOptions{ExpectedVersion: req.Version, ExpectedDigest: req.Digest, ApproveExpanded: req.ApproveExpanded, ApprovedScopes: req.ApprovedScopes, ApprovedHosts: req.ApprovedHosts, ApprovedHostCapabilities: req.ApprovedHostCapabilities})
			}
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "restore", rec.ID, rec.ActiveVersion, authMethod, "")
			}
			c.JSON(http.StatusOK, gin.H{"plugin": rec})
		})

		authed.GET("/plugins/safe-mode", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:read") {
				writeForbidden(c)
				return
			}
			stages, err := deps.Plugins.ListHookStageSafeModes(c.Request.Context())
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if stages == nil {
				stages = []plugin.HookStageSafeModeRecord{}
			}
			c.JSON(http.StatusOK, gin.H{"stages": stages})
		})

		authed.POST("/plugins/safe-mode/:stage/ack", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:write") {
				writeForbidden(c)
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			stage := strings.TrimSpace(c.Param("stage"))
			if stage == "" {
				problem.Write(c, problem.BadRequest("INVALID_STAGE", "Bad Request", "stage is required"))
				return
			}
			if err := deps.Plugins.AckHookStageSafeMode(c.Request.Context(), stage, p.UserID); err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "safe_mode_ack", stage, "", authMethod, "")
			}
			c.JSON(http.StatusOK, gin.H{"stage": stage, "acked": true})
		})

		authed.POST("/plugins/:id/disable", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			// Disabling a platform-global plugin also revokes its OAuth client and
			// stored credentials for every tenant, so it is a platform lifecycle
			// mutation like install/enable/restore/delete: super admins only.
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			if pluginID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
				return
			}
			rec, err := deps.Plugins.DisablePlugin(c.Request.Context(), pluginID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "disable", rec.ID, rec.ActiveVersion, "", "")
			}
			c.JSON(http.StatusOK, gin.H{"plugin": rec})
		})

		authed.POST("/plugins/:id/approve", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			if pluginID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
				return
			}
			var req struct {
				Version              string                       `json:"version"`
				Digest               string                       `json:"digest"`
				Enabled              *bool                        `json:"enabled"`
				ApprovedScopes       []string                     `json:"approved_scopes"`
				ApprovedHosts        []string                     `json:"approved_hosts"`
				ApprovedHostCaps     []string                     `json:"approved_host_capabilities"`
				ApprovedHooks        []plugin.HookManifest        `json:"approved_hooks"`
				ApprovedBackendHooks []plugin.BackendHookManifest `json:"approved_backend_hooks"`
			}
			if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "invalid approval"))
				return
			}
			enable := true
			if req.Enabled != nil {
				enable = *req.Enabled
			}
			var (
				rec plugin.PluginRecord
				err error
			)
			if enable {
				pl, loadErr := deps.Plugins.GetPlugin(c.Request.Context(), pluginID)
				if loadErr != nil {
					writeDomainError(c, loadErr)
					return
				}
				if !checkInstalledApproval(c, pl, req.Version, req.Digest, req.ApprovedScopes, req.ApprovedHosts, req.ApprovedHostCaps) {
					return
				}

				// 审批端点不得隐式批准全部声明能力/钩子：批准清单必须显式给出
				// （空数组 = 不批准任何能力/钩子；省略字段时不再默认全量批准）。
				caps := req.ApprovedHostCaps
				if caps == nil {
					caps = []string{}
				}
				hooks := req.ApprovedHooks
				if hooks == nil {
					hooks = []plugin.HookManifest{}
				}
				backendHooks := req.ApprovedBackendHooks
				if backendHooks == nil {
					backendHooks = []plugin.BackendHookManifest{}
				}
				rec, err = deps.Plugins.EnablePluginWithOptions(c.Request.Context(), pluginID, plugin.EnablePluginOptions{ExpectedVersion: req.Version, ExpectedDigest: req.Digest,
					ApprovedScopes:           req.ApprovedScopes,
					ApprovedHosts:            req.ApprovedHosts,
					ApprovedHostCapabilities: caps,
					ApprovedHooks:            hooks,
					ApprovedBackendHooks:     backendHooks,
				})
			} else {
				rec, err = deps.Plugins.DisablePlugin(c.Request.Context(), pluginID)
			}
			if errors.Is(err, plugin.ErrV2StoreUnsupported) {
				rec, err = deps.Plugins.ApprovePlugin(c.Request.Context(), pluginID, enable)
			}
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "approve", rec.ID, rec.ImageDigest, authMethod, "")
			}
			c.JSON(http.StatusOK, gin.H{"plugin": rec})
		})

		authed.GET("/plugins/:id/packages", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:read") {
				writeForbidden(c)
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			if pluginID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
				return
			}
			pkgs, err := deps.Plugins.ListPackages(c.Request.Context(), pluginID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"packages": pkgs})
		})

		authed.POST("/plugins/:id/rollback", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			if pluginID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
				return
			}
			var req struct {
				Version string `json:"version" binding:"required"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			rec, err := deps.Plugins.RollbackPlugin(c.Request.Context(), pluginID, strings.TrimSpace(req.Version))
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "rollback", rec.ID, rec.ActiveVersion, authMethod, "")
			}
			c.JSON(http.StatusOK, gin.H{"plugin": rec})
		})

		authed.GET("/plugins/:id/status", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:read") {
				writeForbidden(c)
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			if pluginID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
				return
			}
			rec, err := deps.Plugins.GetPlugin(c.Request.Context(), pluginID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{
				"plugin_id":       rec.ID,
				"active_version":  rec.ActiveVersion,
				"enabled":         rec.Enabled,
				"status":          rec.Status,
				"last_error":      rec.LastError,
				"approved_scopes": rec.ApprovedScopes,
				"approved_hosts":  rec.ApprovedHosts,
			})
		})

		authed.GET("/plugins/:id/config", pluginConfigHandler(deps, false))
		authed.PUT("/plugins/:id/config", pluginConfigHandler(deps, true))

		authed.POST("/plugins/:id/actions/:action_id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:write") {
				writeForbidden(c)
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			actionID := strings.TrimSpace(c.Param("action_id"))
			if pluginID == "" || actionID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin or action id"))
				return
			}
			rec, err := deps.Plugins.GetPlugin(c.Request.Context(), pluginID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			actionDeclared := false
			for _, act := range rec.Manifest.Actions {
				if act.ID == actionID {
					actionDeclared = true
					break
				}
			}
			if !actionDeclared {
				problem.Write(c, problem.NotFound("ACTION_NOT_FOUND", "Not Found", "plugin action not declared in manifest"))
				return
			}
			rawBody, _ := io.ReadAll(io.LimitReader(c.Request.Body, 256<<10))
			if len(bytes.TrimSpace(rawBody)) == 0 {
				rawBody = []byte(`{}`)
			}
			result, statusCode, err := forwardPluginActionToHost(c.Request.Context(), deps, pluginID, actionID, rawBody)
			if err != nil {
				problem.Write(c, problem.New(http.StatusBadGateway, "PLUGIN_HOST_ERROR", "Bad Gateway", err.Error()))
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "action:"+actionID, pluginID, "", "", "")
			}
			c.Data(statusCode, "application/json; charset=utf-8", result)
		})

		authed.DELETE("/plugins/:id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			if pluginID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			purgeData := parseBoolQuery(c.Query("purge_data"))
			if err := deps.Plugins.UninstallPluginWithOptions(c.Request.Context(), pluginID, plugin.UninstallOptions{PurgeData: purgeData}); err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "uninstall", pluginID, "", authMethod, "")
			}
			c.Status(http.StatusNoContent)
		})

		authed.GET("/plugins/trusted-publishers", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:read") {
				writeForbidden(c)
				return
			}
			pubs, err := deps.Plugins.ListTrustedPublishers(c.Request.Context())
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if pubs == nil {
				pubs = []plugin.TrustedPublisherRecord{}
			}
			c.JSON(http.StatusOK, gin.H{"publishers": pubs})
		})

		authed.POST("/plugins/trusted-publishers", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !isSuperAdmin(p) || !p.HasScope("plugins:write") {
				writeForbidden(c)
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			var req struct {
				Publisher    string `json:"publisher" binding:"required"`
				PublicKeyB64 string `json:"public_key_b64" binding:"required"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			rec, err := deps.Plugins.AddTrustedPublisherWithActor(c.Request.Context(), req.Publisher, req.PublicKeyB64, false, &p.UserID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "trusted_publisher_add", rec.Publisher, rec.PublicKeyB64, authMethod, "")
			}
			c.JSON(http.StatusCreated, gin.H{"publisher": rec})
		})

		authed.POST("/plugins/trusted-publishers/:publisher/revoke", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !isSuperAdmin(p) || !p.HasScope("plugins:write") {
				writeForbidden(c)
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			publisher := strings.TrimSpace(c.Param("publisher"))
			if publisher == "" {
				problem.Write(c, problem.BadRequest("INVALID_PUBLISHER", "Bad Request", "publisher is required"))
				return
			}
			// Revocation disables the publisher's plugins and clears their hook rows, so
			// the protected stages must be read first. A lookup failure never blocks
			// the revocation itself (a security action); it is logged instead.
			var criticalStages map[string][]string
			if deps.PluginSafeMode != nil {
				var lookupErr error
				criticalStages, lookupErr = deps.PluginSafeMode.CriticalStagesByPublisher(c.Request.Context(), publisher)
				if lookupErr != nil {
					zap.L().Error("failed to read security_critical hook stages before publisher revocation",
						zap.String("publisher", publisher), zap.Error(lookupErr))
				}
			}
			disabledIDs, err := deps.Plugins.RevokeTrustedPublisher(c.Request.Context(), publisher)
			if err != nil && len(disabledIDs) == 0 {
				writeDomainError(c, err)
				return
			}
			if err != nil {
				// 撤销已部分提交（有插件被停用）：即使 OAuth 撤销等后续步骤
				// 失败，也必须先激活安全模式并写审计，再报告错误。
				zap.L().Error("publisher revocation partially committed", zap.String("publisher", publisher),
					zap.Strings("disabled", disabledIDs), zap.Error(err))
			}
			if disabledIDs == nil {
				disabledIDs = []string{}
			}
			safeModeStages := activatePublisherRevocationSafeMode(c.Request.Context(), deps.PluginSafeMode, zap.L(), publisher, disabledIDs, criticalStages)
			if safeModeStages == nil {
				safeModeStages = []string{}
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "trusted_publisher_revoke", publisher, "", authMethod, "")
			}
			c.JSON(http.StatusOK, gin.H{"publisher": publisher, "revoked": true, "disabled_plugins": disabledIDs, "safe_mode_stages": safeModeStages})
		})

		authed.GET("/catalog/entries", s.catalogEntries(deps))
		authed.GET("/catalog/entries/:id", s.catalogEntries(deps))
		authed.POST("/catalog/preview", s.catalogAction(deps, "preview"))
		authed.POST("/plugins/:id/restore-from-catalog", s.catalogAction(deps, "restore"))
		authed.POST("/catalog/sync-all", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || (!p.HasScope("plugins:write") && !p.HasScope("appearance:write")) {
				writeForbidden(c)
				return
			}
			if deps.Catalog == nil {
				problem.Write(c, problem.New(http.StatusServiceUnavailable, "CATALOG_UNAVAILABLE", "Service Unavailable", "catalog service is not configured"))
				return
			}
			sources, err := deps.Catalog.ListSources(c.Request.Context())
			if err != nil {
				writeDomainError(c, err)
				return
			}
			synced := 0
			failed := 0
			syncErrors := make([]gin.H, 0)
			for _, src := range sources {
				if !src.Enabled {
					continue
				}
				if _, syncErr := deps.Catalog.SyncSource(c.Request.Context(), src.ID); syncErr != nil {
					failed++
					syncErrors = append(syncErrors, gin.H{
						"source_id": src.ID,
						"name":      src.Name,
						"error":     syncErr.Error(),
					})
					continue
				}
				synced++
			}
			updatedSources, listErr := deps.Catalog.ListSources(c.Request.Context())
			lastSynced := ""
			if listErr == nil {
				lastSynced = latestCatalogSyncedAt(updatedSources)
			} else {
				lastSynced = latestCatalogSyncedAt(sources)
			}
			c.JSON(http.StatusOK, gin.H{
				"synced":         synced,
				"failed":         failed,
				"errors":         syncErrors,
				"last_synced_at": lastSynced,
			})
		})

		authed.POST("/plugins/install-from-catalog", s.catalogAction(deps, "install"))
		authed.GET("/plugins/catalog-sources", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:read") {
				writeForbidden(c)
				return
			}
			if deps.Catalog == nil {
				problem.Write(c, problem.New(http.StatusServiceUnavailable, "CATALOG_UNAVAILABLE", "Service Unavailable", "catalog service is not configured"))
				return
			}
			sources, err := deps.Catalog.ListSources(c.Request.Context())
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if sources == nil {
				sources = []catalog.SourceRecord{}
			}
			c.JSON(http.StatusOK, gin.H{"sources": sources})
		})

		authed.POST("/plugins/catalog-sources", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			if deps.Catalog == nil {
				problem.Write(c, problem.New(http.StatusServiceUnavailable, "CATALOG_UNAVAILABLE", "Service Unavailable", "catalog service is not configured"))
				return
			}
			var req struct {
				Name         string `json:"name" binding:"required"`
				IndexURL     string `json:"index_url" binding:"required"`
				Publisher    string `json:"publisher" binding:"required"`
				PublicKeyB64 string `json:"public_key_b64" binding:"required"`
				Enabled      *bool  `json:"enabled"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			enabled := true
			if req.Enabled != nil {
				enabled = *req.Enabled
			}
			src, err := deps.Catalog.AddSource(c.Request.Context(), catalog.SourceRecord{
				Name:         req.Name,
				IndexURL:     req.IndexURL,
				Publisher:    req.Publisher,
				PublicKeyB64: req.PublicKeyB64,
				Enabled:      enabled,
			})
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "catalog_source_add", strconv.FormatInt(src.ID, 10), "", authMethod, src.Name)
			}
			c.JSON(http.StatusCreated, gin.H{"source": src})
		})

		authed.DELETE("/plugins/catalog-sources/:id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			if deps.Catalog == nil {
				problem.Write(c, problem.New(http.StatusServiceUnavailable, "CATALOG_UNAVAILABLE", "Service Unavailable", "catalog service is not configured"))
				return
			}
			id, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
			if err != nil || id <= 0 {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid catalog source id"))
				return
			}
			if err := deps.Catalog.DeleteSource(c.Request.Context(), id); err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "catalog_source_delete", strconv.FormatInt(id, 10), "", authMethod, "")
			}
			c.Status(http.StatusNoContent)
		})

		registerPluginBrokerAdminRoutes(authed, deps)
		registerDeclarativeAppRoutes(authed, deps) // 声明式应用（M2-B，EX-30）

		authed.POST("/plugins/catalog-sources/:id/sync", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || (!p.HasScope("plugins:write") && !p.HasScope("appearance:write")) {
				writeForbidden(c)
				return
			}
			if deps.Catalog == nil {
				problem.Write(c, problem.New(http.StatusServiceUnavailable, "CATALOG_UNAVAILABLE", "Service Unavailable", "catalog service is not configured"))
				return
			}
			id, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
			if err != nil || id <= 0 {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid catalog source id"))
				return
			}
			idx, err := deps.Catalog.SyncSource(c.Request.Context(), id)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"source_id": id, "index": idx})
		})

		authed.GET("/plugins/catalog-updates", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:read") {
				writeForbidden(c)
				return
			}
			if deps.Catalog == nil {
				problem.Write(c, problem.New(http.StatusServiceUnavailable, "CATALOG_UNAVAILABLE", "Service Unavailable", "catalog service is not configured"))
				return
			}
			allPlugins, err := deps.Plugins.ListPlugins(c.Request.Context())
			if err != nil {
				writeDomainError(c, err)
				return
			}
			installed := make([]catalog.InstalledSummary, 0, len(allPlugins))
			for _, pl := range allPlugins {
				if pl.StagedVersion == "" {
					installed = append(installed, catalog.SummaryFor(pl))
				}
			}
			bundledDir := strings.TrimSpace(deps.BundledPluginsDir)
			if bundledDir == "" {
				bundledDir = catalog.DefaultBundledDir
			}
			core := deps.Plugins.ContractsFor(c.Request.Context(), contracts.NormalizeCoreVersion(s.coreVersion)) // 含注册表快照（EX-29）；Plugins 为 nil 时降级为仅内建
			updates, err := deps.Catalog.AvailableUpdates(c.Request.Context(), installed, core, bundledDir)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if updates == nil {
				updates = []catalog.AvailableUpdate{}
			}
			c.JSON(http.StatusOK, gin.H{"updates": updates})
		})

		authed.POST("/plugins/:id/auto-update", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			if _, ok := requireStepUp(c, deps); !ok {
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			if pluginID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
				return
			}
			var req struct {
				AutoUpdate bool `json:"auto_update"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			if req.AutoUpdate && !plugin.IsLocalAppID(pluginID) {
				pl, err := deps.Plugins.GetPlugin(c.Request.Context(), pluginID)
				if err != nil {
					writeDomainError(c, err)
					return
				}
				if pl.CatalogSourceID == 0 {
					writeDomainError(c, catalog.ErrSourceMismatch)
					return
				}
			}
			rec, err := deps.Plugins.SetPluginAutoUpdate(c.Request.Context(), pluginID, req.AutoUpdate)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"plugin": rec})
		})

		authed.POST("/plugins/:id/upgrade-from-catalog", s.catalogAction(deps, "upgrade"))
		authed.PUT("/plugins/:id/domain-scope", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			authMethod, ok := requireStepUp(c, deps)
			if !ok {
				return
			}
			pluginID := strings.TrimSpace(c.Param("id"))
			if pluginID == "" {
				problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
				return
			}
			var req struct {
				DomainScope string  `json:"domain_scope"`
				DomainIDs   []int64 `json:"domain_ids"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			rec, err := deps.Plugins.SetPluginDomainScope(c.Request.Context(), pluginID, strings.TrimSpace(req.DomainScope), req.DomainIDs)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "domain_scope_update", rec.ID, rec.ActiveVersion, authMethod, rec.DomainScope)
			}
			c.JSON(http.StatusOK, gin.H{"plugin": rec})
		})

		authed.GET("/plugins/capabilities", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:read") {
				writeForbidden(c)
				return
			}
			var domainID int64
			if rawDom := strings.TrimSpace(c.Query("domain_id")); rawDom != "" {
				parsed, err := strconv.ParseInt(rawDom, 10, 64)
				if err != nil || parsed < 0 {
					problem.Write(c, problem.BadRequest("INVALID_DOMAIN_ID", "Bad Request", "invalid domain_id"))
					return
				}
				domainID = parsed
			}
			providers, err := deps.Plugins.ListCapabilityProviders(c.Request.Context(), strings.TrimSpace(c.Query("capability")), domainID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			if providers == nil {
				providers = []plugin.CapabilityProviderRecord{}
			}
			c.JSON(http.StatusOK, gin.H{"providers": providers})
		})

		authed.PUT("/plugins/capabilities/:capability/default", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			// 平台级默认提供方覆盖所有租户：仅超管可写（与其它平台级插件设置一致）。
			if !requirePluginSuperAdmin(c, p) {
				return
			}
			if !isAdminRole(p) || !p.HasScope("plugins:write") {
				writeForbidden(c)
				return
			}
			capability := strings.TrimSpace(c.Param("capability"))
			if capability == "" {
				problem.Write(c, problem.BadRequest("INVALID_CAPABILITY", "Bad Request", "capability is required"))
				return
			}
			var req struct {
				PluginID string `json:"plugin_id"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			pluginID := strings.TrimSpace(req.PluginID)
			if err := deps.Plugins.SetDefaultCapabilityProvider(c.Request.Context(), capability, pluginID); err != nil {
				writeDomainError(c, err)
				return
			}
			if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "capability_default_set", pluginID, "", "", capability)
			}
			c.JSON(http.StatusOK, gin.H{"capability": capability, "plugin_id": pluginID})
		})
	}
	if deps.Marketplace != nil {
		authed.GET("/marketplace/catalog", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("plugins:read") {
				writeForbidden(c)
				return
			}
			items, err := deps.Marketplace.ListCatalog(c.Request.Context(), strconv.FormatInt(effectiveTenantID(p), 10))
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, gin.H{"items": items})
		})
	}

	// Ops & Migration Open API.
	if deps.Ops != nil {
		authed.GET("/ops/health", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("ops:read") {
				writeForbidden(c)
				return
			}
			res, err := deps.Ops.GetHealthAndQueues(c.Request.Context(), p)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})
		authed.POST("/ops/backups", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("ops:write") {
				writeForbidden(c)
				return
			}
			var in opsopenapi.TriggerBackupInput
			_ = c.ShouldBindJSON(&in)
			res, err := deps.Ops.TriggerBackup(c.Request.Context(), p, in)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusAccepted, res)
		})
		authed.GET("/ops/backups/:backup_id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("ops:read") {
				writeForbidden(c)
				return
			}
			id, ok := parseIDParam(c, "backup_id")
			if !ok {
				return
			}
			res, err := deps.Ops.GetBackupStatus(c.Request.Context(), p, id)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})
		authed.GET("/ops/alerts", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("ops:read") {
				writeForbidden(c)
				return
			}
			limit, _ := strconv.Atoi(c.Query("limit"))
			res, err := deps.Ops.ListAlerts(c.Request.Context(), p, opsopenapi.ListAlertsFilter{
				Cursor: c.Query("cursor"),
				Limit:  limit,
			})
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})
		authed.POST("/migrations", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("ops:write") {
				writeForbidden(c)
				return
			}
			var in opsopenapi.CreateMigrationJobInput
			if err := c.ShouldBindJSON(&in); err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", err.Error()))
				return
			}
			res, err := deps.Ops.CreateMigrationJob(c.Request.Context(), p, in)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusAccepted, res)
		})
		authed.GET("/migrations/:job_id", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("ops:read") {
				writeForbidden(c)
				return
			}
			id, ok := parseIDParam(c, "job_id")
			if !ok {
				return
			}
			res, err := deps.Ops.GetMigrationJob(c.Request.Context(), p, effectiveTenantID(p), id)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})
		authed.POST("/migrations/:job_id/cancel", func(c *gin.Context) {
			p, _ := principal.FromContext(c.Request.Context())
			if !isAdminRole(p) || !p.HasScope("ops:write") {
				writeForbidden(c)
				return
			}
			id, ok := parseIDParam(c, "job_id")
			if !ok {
				return
			}
			res, err := deps.Ops.CancelMigrationJob(c.Request.Context(), p, effectiveTenantID(p), id)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			c.JSON(http.StatusOK, res)
		})
	}
}

func (s *Service) authenticateOpenAPI(deps *OpenAPIDeps) gin.HandlerFunc {
	return func(c *gin.Context) {
		p, prob := resolveOpenAPIPrincipal(c, deps)
		if prob != nil {
			problem.Write(c, *prob)
			c.Abort()
			return
		}

		now := time.Now().UTC()
		if p.IssuedAt == 0 {
			p.IssuedAt = now.Unix()
		}
		if p.ExpiresAt == 0 {
			p.ExpiresAt = now.Add(principal.DefaultTTL).Unix()
		}
		if p.JTI == "" {
			// 会话主体使用稳定的限流键：每请求随机 JTI 会让基于凭据的
			// 速率限制对会话流量完全失效。
			switch {
			case p.AuthType == principal.AuthTypeSession && p.MailboxID > 0:
				p.JTI = "sess-mb:" + strconv.FormatInt(p.MailboxID, 10)
			case p.AuthType == principal.AuthTypeSession && p.UserID > 0:
				p.JTI = "sess:" + strconv.FormatInt(p.UserID, 10) + ":" + strconv.FormatInt(effectiveTenantID(p), 10)
			default:
				p.JTI = uuid.NewString()
			}
		}
		if s.signer != nil {
			if signed, err := s.signer.Sign(p); err == nil {
				c.Request.Header.Set("X-UrMail-Principal", signed)
			}
		}
		ctx := principal.WithContext(c.Request.Context(), p)
		c.Request = c.Request.WithContext(ctx)
		c.Next()
	}
}

func resolveOpenAPIPrincipal(c *gin.Context, deps *OpenAPIDeps) (principal.Principal, *problem.Problem) {
	if deps == nil {
		prob := problem.Unauthorized("UNAUTHORIZED", "Unauthorized", "authentication unavailable")
		return principal.Principal{}, &prob
	}
	authHeader := strings.TrimSpace(c.GetHeader("Authorization"))
	const bearerPrefix = "Bearer "
	if authHeader == "" && deps.SessionResolver != nil && strings.TrimSpace(c.GetHeader("Cookie")) != "" {
		sp, err := deps.SessionResolver(c.Request.Context(), c.Request)
		if err != nil || sp == nil {
			prob := problem.Unauthorized("UNAUTHORIZED", "Unauthorized", "invalid or expired session")
			return principal.Principal{}, &prob
		}
		if csrfProb := validateGatewayCSRF(c); csrfProb != nil {
			return principal.Principal{}, csrfProb
		}
		return *sp, nil
	}
	if !strings.HasPrefix(authHeader, bearerPrefix) {
		prob := problem.Unauthorized("UNAUTHORIZED", "Unauthorized", "missing bearer token")
		return principal.Principal{}, &prob
	}
	rawToken := strings.TrimSpace(strings.TrimPrefix(authHeader, bearerPrefix))
	if rawToken == "" {
		prob := problem.Unauthorized("UNAUTHORIZED", "Unauthorized", "empty bearer token")
		return principal.Principal{}, &prob
	}

	switch {
	case strings.HasPrefix(rawToken, "urk_"):
		if deps.APIKeys == nil {
			prob := problem.Unauthorized("UNAUTHORIZED", "Unauthorized", "api key auth unavailable")
			return principal.Principal{}, &prob
		}
		key, err := deps.APIKeys.Verify(c.Request.Context(), rawToken)
		if err != nil {
			prob := problem.Unauthorized("INVALID_API_KEY", "Unauthorized", err.Error())
			return principal.Principal{}, &prob
		}
		if clientIP, parseErr := netip.ParseAddr(c.ClientIP()); parseErr == nil {
			if !key.IsIPAllowed(clientIP) {
				prob := problem.Forbidden("IP_NOT_ALLOWED", "Forbidden", "client IP not in API key allowlist")
				return principal.Principal{}, &prob
			}
		}
		var tenantID int64
		role := "platform_admin"
		if key.TenantID != nil {
			tenantID = *key.TenantID
			role = "admin"
		}
		p := principal.Principal{
			TenantID: tenantID,
			UserID:   key.CreatedByUserID,
			Role:     role,
			Scopes:   key.Scopes,
			AuthType: "api_key",
			JTI:      "urk:" + key.Prefix,
		}
		if deps.AdminScopeResolver != nil && key.CreatedByUserID > 0 {
			isSuperAdmin, domainScope, allowedIDs, permissions, resErr := deps.AdminScopeResolver(c.Request.Context(), key.CreatedByUserID)
			if resErr != nil {
				prob := problem.Unauthorized("INVALID_API_KEY", "Unauthorized", "api key owner inactive or unavailable")
				return principal.Principal{}, &prob
			}
			p.IsSuperAdmin = isSuperAdmin
			p.DomainScope = domainScope
			p.AllowedDomainIDs = allowedIDs
			// Live RBAC re-evaluation: a demoted admin's key must not keep the
			// platform role or scopes it was issued with at creation time.
			if key.TenantID == nil && !isSuperAdmin {
				prob := problem.Forbidden("API_KEY_SCOPE_REVOKED", "Forbidden", "api key owner is no longer a platform administrator")
				return principal.Principal{}, &prob
			}
			if key.TenantID != nil {
				p.Role = "admin"
			} else {
				p.Role = "platform_admin"
			}
			p.Scopes = filterAPIKeyScopes(key.Scopes, liveAllowedAdminScopes(isSuperAdmin, permissions))
		}
		return p, nil

	case strings.HasPrefix(rawToken, "urp_"):
		if deps.PATs == nil {
			prob := problem.Unauthorized("UNAUTHORIZED", "Unauthorized", "PAT auth unavailable")
			return principal.Principal{}, &prob
		}
		tok, err := deps.PATs.Verify(c.Request.Context(), rawToken)
		if err != nil {
			prob := problem.Unauthorized("INVALID_PAT", "Unauthorized", err.Error())
			return principal.Principal{}, &prob
		}
		if deps.PATSubjectActive != nil {
			active, activeErr := deps.PATSubjectActive(c.Request.Context(), tok.TenantID, tok.MailboxID, tok.UserID)
			if activeErr != nil || !active {
				prob := problem.Unauthorized("INVALID_PAT", "Unauthorized", "pat subject is inactive or unavailable")
				return principal.Principal{}, &prob
			}
		}
		pat := principal.Principal{
			TenantID:  tok.TenantID,
			UserID:    tok.UserID,
			MailboxID: tok.MailboxID,
			Role:      "mailbox_user",
			Scopes:    tok.Scopes,
			AuthType:  "pat",
			JTI:       "urp:" + tok.Prefix,
		}
		// PAT 所有者本身是管理员时，实时解析其 RBAC 范围（与 urk_ 分支一致）：
		// 域受限管理员保持其域范围，凭据类型不得成为丢失范围、绕过域名
		// 隔离检查的途径。
		if deps.AdminScopeResolver != nil && tok.UserID > 0 {
			if ownerSuper, ownerScope, ownerIDs, _, resErr := deps.AdminScopeResolver(c.Request.Context(), tok.UserID); resErr == nil {
				if ownerSuper || len(ownerIDs) > 0 || ownerScope != "" {
					pat.IsSuperAdmin = ownerSuper
					pat.DomainScope = ownerScope
					pat.AllowedDomainIDs = ownerIDs
				}
			}
		}
		return pat, nil

	default:
		var oauthErr error
		if deps.OAuth != nil {
			info, err := deps.OAuth.VerifyAccessToken(c.Request.Context(), rawToken)
			if err == nil {
				return principal.Principal{
					TenantID:         info.TenantID,
					UserID:           info.UserID,
					MailboxID:        info.MailboxID,
					SubType:          info.SubType,
					AccountProfileID: info.AccountProfileID,
					ClientID:         info.ClientID,
					DeviceID:         info.DeviceID,
					IsSuperAdmin:     info.IsSuperAdmin,
					DomainScope:      info.DomainScope,
					AllowedDomainIDs: info.AllowedDomainIDs,
					Role:             "oauth_app",
					Scopes:           info.Scopes,
					AuthType:         "oauth",
					JTI:              "oauth:" + info.ClientID,
				}, nil
			}
			oauthErr = err
		}
		if deps.SessionResolver != nil {
			// When an Authorization: Bearer header is present, never allow the
			// session resolver to fall back to cookies (which would bypass
			// CSRF validation for an invalid Bearer token + valid Cookie).
			reqNoCookie := c.Request.Clone(c.Request.Context())
			reqNoCookie.Header.Del("Cookie")
			sp, serr := deps.SessionResolver(c.Request.Context(), reqNoCookie)
			if serr == nil && sp != nil {
				return *sp, nil
			}
		}
		if oauthErr != nil {
			prob := problem.Unauthorized("INVALID_TOKEN", "Unauthorized", "invalid or expired token")
			return principal.Principal{}, &prob
		}
		prob := problem.Unauthorized("UNAUTHORIZED", "Unauthorized", "invalid or expired token")
		return principal.Principal{}, &prob
	}
}

func validateGatewayCSRF(c *gin.Context) *problem.Problem {
	switch c.Request.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return nil
	}
	if strings.EqualFold(strings.TrimSpace(c.GetHeader("Sec-Fetch-Site")), "cross-site") {
		prob := problem.Forbidden("CSRF_CROSS_SITE_DENIED", "Forbidden", "cross-site request denied")
		return &prob
	}
	reqHost := c.Request.Host
	if origin := strings.TrimSpace(c.GetHeader("Origin")); origin != "" {
		u, err := url.Parse(origin)
		if err != nil || !strings.EqualFold(u.Host, reqHost) {
			prob := problem.Forbidden("CSRF_INVALID_ORIGIN", "Forbidden", "invalid request origin")
			return &prob
		}
	} else if referer := strings.TrimSpace(c.GetHeader("Referer")); referer != "" {
		u, err := url.Parse(referer)
		if err != nil || !strings.EqualFold(u.Host, reqHost) {
			prob := problem.Forbidden("CSRF_INVALID_ORIGIN", "Forbidden", "invalid request referer")
			return &prob
		}
	}
	csrfCookie, err := c.Cookie("urmail_csrf")
	if err != nil || strings.TrimSpace(csrfCookie) == "" {
		prob := problem.Forbidden("CSRF_ERROR", "Forbidden", "missing csrf cookie")
		return &prob
	}
	inboundToken := strings.TrimSpace(c.GetHeader("X-CSRF-Token"))
	if inboundToken == "" || subtle.ConstantTimeCompare([]byte(inboundToken), []byte(csrfCookie)) != 1 {
		prob := problem.Forbidden("CSRF_INVALID", "Forbidden", "invalid csrf token")
		return &prob
	}
	return nil
}

// isSelectedDomainAdmin reports whether the principal is restricted to an allow-list
// of domains. It is the single definition of "domain-restricted" shared by every
// domain-scoped handler and by themeAssignAllowed: a super admin (flag or role,
// see isSuperAdmin) is never restricted, an empty or "all" DomainScope means every
// domain, and any other value (including unknown ones) fails closed as restricted.
func isSelectedDomainAdmin(p principal.Principal) bool {
	if isSuperAdmin(p) {
		return false
	}
	ds := strings.ToLower(strings.TrimSpace(p.DomainScope))
	return ds != "" && ds != "all"
}

func allowedMailboxSetForPrincipal(ctx context.Context, adminSvc *admin.Service, p principal.Principal, tenantID int64) (map[int64]bool, error) {
	if adminSvc == nil {
		return nil, admin.ErrForbidden
	}
	lookupP := p
	lookupP.Scopes = append(append([]string(nil), p.Scopes...), admin.ScopeMailboxesRead)
	allowed := make(map[int64]bool)
	var cursor string
	for {
		res, err := adminSvc.ListMailboxes(ctx, lookupP, tenantID, admin.PageRequest{Cursor: cursor, Limit: 200})
		if err != nil {
			return nil, err
		}
		for _, mb := range res.Items {
			allowed[mb.ID] = true
		}
		if !res.Page.HasMore || res.Page.NextCursor == "" {
			break
		}
		cursor = res.Page.NextCursor
	}
	return allowed, nil
}

func idempotencyMiddleware(store IdempotencyBackend) gin.HandlerFunc {
	return func(c *gin.Context) {
		// Replay has transactional deduplication after current authorization.
		if c.Request.Method != http.MethodPost || strings.HasSuffix(c.FullPath(), "/webhooks/deliveries/:delivery_id/replay") {
			c.Next()
			return
		}
		key := strings.TrimSpace(c.GetHeader("Idempotency-Key"))
		if key == "" {
			c.Next()
			return
		}
		p, _ := principal.FromContext(c.Request.Context())
		cacheKey := strconv.FormatInt(p.TenantID, 10) + "|" + strconv.FormatInt(p.UserID, 10) + "|" + c.FullPath() + "|" + key

		if status, body, ok := store.Get(c.Request.Context(), cacheKey); ok {
			c.Data(status, "application/json; charset=utf-8", body)
			c.Abort()
			return
		}

		cw := &responseCaptureWriter{ResponseWriter: c.Writer}
		c.Writer = cw
		c.Next()

		if cw.status >= 200 && cw.status < 300 {
			store.Put(c.Request.Context(), cacheKey, p.TenantID, cw.status, cw.buf.Bytes())
		}
	}
}

func (s *Service) tryResolvePrincipal(c *gin.Context) (principal.Principal, bool) {
	if s.openAPI == nil {
		return principal.Principal{}, false
	}
	p, prob := resolveOpenAPIPrincipal(c, s.openAPI)
	if prob != nil {
		return principal.Principal{}, false
	}
	return p, true
}

func parseExpiration(expiresAtRaw string, expiresInDays int) (*time.Time, error) {
	trimmed := strings.TrimSpace(expiresAtRaw)
	if trimmed != "" {
		t, err := time.Parse(time.RFC3339, trimmed)
		if err != nil {
			return nil, err
		}
		return &t, nil
	}
	if expiresInDays > 0 {
		t := time.Now().UTC().Add(time.Duration(expiresInDays) * 24 * time.Hour)
		return &t, nil
	}
	//nolint:nilnil // nil time and nil error indicates no expiration was requested
	return nil, nil
}

func isAdminRole(p principal.Principal) bool {
	return p.Role == "platform_admin" || p.Role == "admin"
}

func isSuperAdmin(p principal.Principal) bool {
	return p.IsSuperAdmin || p.Role == "super_admin"
}

// isPlatformAdmin reports whether p is a live platform administrator (super
// admin) rather than a tenant-scoped admin that merely holds a scope.
func isPlatformAdmin(p principal.Principal) bool {
	return isAdminRole(p) && isSuperAdmin(p)
}

// requirePlatformAdminScope is the shared gate for platform-wide Open API
// management endpoints (OAuth policy/approval, plugin lifecycle): only a
// platform administrator holding requiredScope passes.
func requirePlatformAdminScope(c *gin.Context, p principal.Principal, requiredScope string) bool {
	if !isPlatformAdmin(p) || !p.HasScope(requiredScope) {
		writeForbidden(c)
		return false
	}
	return true
}

// findOAuthClientForPrincipal loads a registered OAuth client, restricting the
// lookup to the caller's tenant unless the caller is a platform super admin.
func findOAuthClientForPrincipal(ctx context.Context, deps *OpenAPIDeps, p principal.Principal, clientID string) (*oauth.Client, error) {
	if deps == nil || deps.OAuth == nil {
		return nil, oauth.ErrNotFound
	}
	var tenantFilter *int64
	if !isSuperAdmin(p) {
		tid := effectiveTenantID(p)
		tenantFilter = &tid
	}
	clients, err := deps.OAuth.ListClients(ctx, tenantFilter)
	if err != nil {
		return nil, err
	}
	for _, cl := range clients {
		if cl != nil && cl.ClientID == clientID {
			return cl, nil
		}
	}
	return nil, oauth.ErrNotFound
}

// liveAllowedAdminScopes mirrors OAuth's live admin scope filter: an admin may
// exercise the Open API scopes and granular permissions implied by the current
// RBAC profile, never those captured when an API key was created.
func liveAllowedAdminScopes(isSuperAdmin bool, permissions []string) map[string]struct{} {
	allowed := make(map[string]struct{})
	for _, scope := range rbac.AllowedOpenAPIScopes(isSuperAdmin, permissions) {
		allowed[scope] = struct{}{}
	}
	for _, perm := range rbac.EffectivePermissions(isSuperAdmin, permissions) {
		allowed[perm] = struct{}{}
	}
	return allowed
}

// filterAPIKeyScopes intersects stored key scopes with the owner's live
// effective scopes while preserving the key's order.
func filterAPIKeyScopes(stored []string, allowed map[string]struct{}) []string {
	out := make([]string, 0, len(stored))
	for _, raw := range stored {
		scope := strings.TrimSpace(raw)
		if scope == "" {
			continue
		}
		if _, ok := allowed[scope]; ok {
			out = append(out, scope)
		}
	}
	return out
}

func effectiveTenantID(p principal.Principal) int64 {
	if p.TenantID > 0 {
		return p.TenantID
	}
	return 1
}

// requirePluginSuperAdmin gates plugin lifecycle mutations that change what code or
// permissions run on the platform: only a super admin holding plugins:write passes.
// It writes the 403 response and returns false otherwise.
func requirePluginSuperAdmin(c *gin.Context, p principal.Principal) bool {
	return requirePlatformAdminScope(c, p, "plugins:write")
}

// pluginNeedsExtraStepUp reports whether a plugin exposes a surface that executes in
// the browser or serves content under the platform origin: static routes, route
// script origins, or an embedded application page. Enabling, approving or restoring
// such a plugin always requires Step-Up verification.
func pluginNeedsExtraStepUp(m plugin.Manifest) bool {
	for _, r := range m.Routes {
		if r.Kind == plugin.RouteKindStatic || len(r.AllowedScriptOrigins) > 0 {
			return true
		}
	}
	if m.Providers != nil {
		if len(m.Providers.Navigation) > 0 {
			return true
		}
		for _, action := range m.Providers.UIActions {
			if action.Page != "" {
				return true
			}
		}
	}
	// Older installed manifests retain the original Step-Up requirement on restore.
	return m.Frontend != nil && strings.TrimSpace(m.Frontend.Entry) != ""
}

func writeForbidden(c *gin.Context) {
	problem.Write(c, problem.Forbidden("FORBIDDEN", "Forbidden", "insufficient permissions"))
}

func resolveAdminTenantID(c *gin.Context, p principal.Principal, requiredScope string) (int64, bool) {
	if !isAdminRole(p) || !p.HasScope(requiredScope) {
		writeForbidden(c)
		return 0, false
	}
	tenantID := effectiveTenantID(p)
	if raw := strings.TrimSpace(c.Query("tenant_id")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed <= 0 {
			problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid tenant_id"))
			return 0, false
		}
		if p.Role != "platform_admin" && p.TenantID > 0 && parsed != p.TenantID {
			writeForbidden(c)
			return 0, false
		}
		tenantID = parsed
	}
	return tenantID, true
}

func parseIDParam(c *gin.Context, name string) (int64, bool) {
	v, err := strconv.ParseInt(c.Param(name), 10, 64)
	if err != nil || v <= 0 {
		problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid "+name))
		return 0, false
	}
	return v, true
}

func parseIDQuery(c *gin.Context, name string) (int64, bool) {
	v, err := strconv.ParseInt(c.Query(name), 10, 64)
	if err != nil || v <= 0 {
		problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid "+name))
		return 0, false
	}
	return v, true
}

type catalogEntryItem struct {
	StagedReleaseStatus    string                `json:"staged_release_status,omitempty"`
	Release                *catalog.ReleaseEntry `json:"release,omitempty"`
	LatestVersion          string                `json:"latest_version,omitempty"`
	AutoVersion            string                `json:"auto_update_version,omitempty"`
	InstalledStatus        string                `json:"installed_status,omitempty"`
	InstalledReleaseStatus string                `json:"installed_release_status,omitempty"`
	Reason                 string                `json:"compatibility_reason,omitempty"`

	catalog.CatalogItem
	SourceID         int64  `json:"source_id"`
	SourceName       string `json:"source_name"`
	Installed        bool   `json:"installed"`
	InstalledVersion string `json:"installed_version,omitempty"`
	UpdateAvailable  bool   `json:"update_available"`
	Compatible       bool   `json:"compatible"`
}

type catalogInstallRequest struct {
	SourceID int64  `json:"source_id" binding:"required"`
	ID       string `json:"id" binding:"required"`
	Version  string `json:"version" binding:"required"`
}

func latestCatalogSyncedAt(sources []catalog.SourceRecord) string {
	var latest time.Time
	for _, src := range sources {
		if !src.Enabled || src.LastSyncedAt == nil || src.LastSyncedAt.IsZero() {
			continue
		}
		if latest.IsZero() || src.LastSyncedAt.After(latest) {
			latest = *src.LastSyncedAt
		}
	}
	if latest.IsZero() {
		return ""
	}
	return latest.UTC().Format(time.RFC3339)
}

func loadVerifiedCatalogIndex(ctx context.Context, cat *catalog.Service, src catalog.SourceRecord) (*catalog.Index, error) {
	if len(bytes.TrimSpace(src.CachedIndex)) == 0 || (src.IndexSignature == "" && src.Publisher == plugin.OfficialPublisher && src.PublicKeyB64 == plugin.OfficialPublicKeyB64) {
		return cat.SyncSource(ctx, src.ID)
	}
	return cat.VerifiedIndex(ctx, src)
}

func writeOAuthTokenError(c *gin.Context, err error) {
	status := http.StatusBadRequest
	var code string
	desc := err.Error()

	switch {
	case errors.Is(err, oauth.ErrInvalidClient):
		code = "invalid_client"
		if _, _, hasBasic := c.Request.BasicAuth(); hasBasic {
			status = http.StatusUnauthorized
			c.Header("WWW-Authenticate", `Basic realm="oauth"`)
		}
	case errors.Is(err, oauth.ErrClientRevoked),
		errors.Is(err, oauth.ErrClientNotApproved):
		code = "unauthorized_client"
	case errors.Is(err, oauth.ErrUnsupportedGrantType):
		code = "unsupported_grant_type"
	case errors.Is(err, oauth.ErrInvalidScope):
		code = "invalid_scope"
	case errors.Is(err, oauth.ErrInvalidInput),
		errors.Is(err, oauth.ErrInvalidRedirectURI),
		errors.Is(err, oauth.ErrPKCERequired),
		errors.Is(err, oauth.ErrUnsupportedChallengeMethod):
		code = "invalid_request"
	case errors.Is(err, oauth.ErrInvalidGrant),
		errors.Is(err, oauth.ErrRefreshTokenReuse),
		errors.Is(err, oauth.ErrTokenRevoked),
		errors.Is(err, oauth.ErrTokenExpired),
		errors.Is(err, oauth.ErrInvalidToken):
		code = "invalid_grant"
	case errors.Is(err, oauth.ErrAuthorizationPending),
		errors.Is(err, oauth.ErrSlowDown),
		errors.Is(err, oauth.ErrAccessDenied),
		errors.Is(err, oauth.ErrExpiredToken):
		code = err.Error()
	default:
		status = http.StatusInternalServerError
		code = "server_error"
		desc = "internal server error"
	}

	c.JSON(status, gin.H{
		"error":             code,
		"error_description": desc,
	})
}

func writeDomainError(c *gin.Context, err error) {
	var compatErr *plugin.CompatibilityError
	if errors.As(err, &compatErr) {
		problem.Write(c, problem.New(
			http.StatusUnprocessableEntity,
			"PLUGIN_INCOMPATIBLE",
			"Unprocessable Entity",
			compatErr.Error(),
		).WithI18n("plugin.incompatible", map[string]any{
			"plugin_id":            compatErr.PluginID,
			"compatibility_report": compatErr.Report,
		}))
		return
	}
	switch {
	case errors.Is(err, principal.ErrTenantMismatch),
		errors.Is(err, principal.ErrPlatformRequired),
		errors.Is(err, admin.ErrForbidden),
		errors.Is(err, admin.ErrForbiddenScope),
		errors.Is(err, opsopenapi.ErrForbiddenScope),
		errors.Is(err, apikey.ErrForbiddenScope),
		errors.Is(err, oauth.ErrInvalidScope),
		errors.Is(err, oauth.ErrClientNotApproved),
		errors.Is(err, oauth.ErrClientRevoked),
		errors.Is(err, openmail.ErrForbiddenMailboxAccess),
		errors.Is(err, openmail.ErrComplianceGrantRequired),
		errors.Is(err, openmail.ErrWriteDeniedForAPIKey),
		errors.Is(err, send.ErrUnauthorized),
		errors.Is(err, grants.ErrGrantNotFound),
		errors.Is(err, plugin.ErrBuiltinPublisherImmutable):
		problem.Write(c, problem.Forbidden("FORBIDDEN", "Forbidden", err.Error()))
	case errors.Is(err, admin.ErrNotFound),
		errors.Is(err, openmail.ErrNotFound),
		errors.Is(err, apikey.ErrNotFound),
		errors.Is(err, pat.ErrNotFound),
		errors.Is(err, oauth.ErrNotFound),
		errors.Is(err, opsopenapi.ErrNotFound),
		errors.Is(err, plugin.ErrPluginNotFound),
		errors.Is(err, plugin.ErrSafeModeStageNotFound),
		errors.Is(err, catalog.ErrSourceNotFound),
		errors.Is(err, webhook.ErrEndpointNotFound),
		errors.Is(err, webhook.ErrDeliveryNotFound):
		problem.Write(c, problem.NotFound("NOT_FOUND", "Not Found", err.Error()))
	case errors.Is(err, plugin.ErrDeclarativeManaged):
		problem.Write(c, problem.Conflict("DECLARATIVE_MANAGED", "Conflict", err.Error()))
	case errors.Is(err, plugin.ErrDowngradeNotAllowed):
		problem.Write(c, problem.New(http.StatusConflict, "DOWNGRADE_NOT_ALLOWED", "Conflict", err.Error()))
	case errors.Is(err, admin.ErrETagMismatch),
		errors.Is(err, admin.ErrConflict),
		errors.Is(err, opsopenapi.ErrConflict),
		errors.Is(err, plugin.ErrTenantNotEnabled):
		problem.Write(c, problem.Conflict("CONFLICT", "Conflict", err.Error()))
	case errors.Is(err, admin.ErrInvalidInput),
		errors.Is(err, opsopenapi.ErrInvalidInput),
		errors.Is(err, apikey.ErrInvalidInput),
		errors.Is(err, pat.ErrInvalidInput),
		errors.Is(err, oauth.ErrInvalidInput),
		errors.Is(err, oauth.ErrInvalidClient),
		errors.Is(err, oauth.ErrInvalidGrant),
		errors.Is(err, oauth.ErrInvalidRedirectURI),
		errors.Is(err, oauth.ErrUnsupportedGrantType),
		errors.Is(err, oauth.ErrPKCERequired),
		errors.Is(err, oauth.ErrUnsupportedChallengeMethod),
		errors.Is(err, oauth.ErrAuthorizationPending),
		errors.Is(err, oauth.ErrSlowDown),
		errors.Is(err, oauth.ErrAccessDenied),
		errors.Is(err, oauth.ErrExpiredToken),
		errors.Is(err, grants.ErrInvalidInput),
		errors.Is(err, openmail.ErrInvalidInput),
		errors.Is(err, send.ErrInvalidRequest),
		errors.Is(err, send.ErrSuppressedRecipient),
		errors.Is(err, send.ErrDailyQuotaExceeded),
		errors.Is(err, send.ErrRateLimitExceeded),
		errors.Is(err, send.ErrUnauthorizedSender),
		errors.Is(err, plugin.ErrInvalidManifest),
		errors.Is(err, plugin.ErrInvalidDigest),
		errors.Is(err, plugin.ErrInvalidConfig),
		errors.Is(err, plugin.ErrInvalidTenantID),
		errors.Is(err, plugin.ErrPluginNotApproved),
		errors.Is(err, plugin.ErrPluginNotEnabled),
		errors.Is(err, plugin.ErrPackageNotFound),
		errors.Is(err, plugin.ErrInvalidApprovalDecision),
		errors.Is(err, plugin.ErrInvalidDomainScope),
		errors.Is(err, plugin.ErrUntrustedPublisher),
		errors.Is(err, plugin.ErrPackageSignatureInvalid),
		errors.Is(err, catalog.ErrInvalidSource),
		errors.Is(err, catalog.ErrInvalidPublicKey),
		errors.Is(err, catalog.ErrInvalidSignature),
		errors.Is(err, catalog.ErrDigestMismatch),
		errors.Is(err, marketplace.ErrInvalidTenantID),
		errors.Is(err, marketplace.ErrInvalidIndex),
		errors.Is(err, marketplace.ErrInvalidPublicKey),
		errors.Is(err, marketplace.ErrInvalidSignature),
		errors.Is(err, marketplace.ErrIndexExpired):
		problem.Write(c, problem.BadRequest("BAD_REQUEST", "Bad Request", err.Error()))
	case errors.Is(err, plugin.ErrCatalogTargetChanged), errors.Is(err, catalog.ErrSourceMismatch), errors.Is(err, plugin.ErrUnsafeRestore):
		problem.Write(c, problem.Conflict("CATALOG_REVIEW_CHANGED", "Conflict", err.Error()))
	case errors.Is(err, catalog.ErrPublisherRevoked):
		problem.Write(c, problem.Forbidden("PUBLISHER_REVOKED", "Forbidden", err.Error()))
	case errors.Is(err, catalog.ErrFetchFailed):
		problem.Write(c, problem.New(http.StatusBadGateway, "CATALOG_FETCH_FAILED", "Bad Gateway", err.Error()))
	default:
		problem.Write(c, problem.New(http.StatusInternalServerError, "INTERNAL_ERROR", "Internal Server Error", "internal server error"))
	}
}

func randomWebhookSecret() string {
	var buf [24]byte
	_, _ = rand.Read(buf[:])
	return "whsec_" + hex.EncodeToString(buf[:])
}

func mapAPIKeyJSON(k *apikey.APIKey) gin.H {
	if k == nil {
		return gin.H{}
	}
	allowlist := make([]string, 0, len(k.IPAllowlist))
	for _, pfx := range k.IPAllowlist {
		allowlist = append(allowlist, pfx.String())
	}
	return gin.H{
		"id":                 k.ID,
		"tenant_id":          k.TenantID,
		"created_by_user_id": k.CreatedByUserID,
		"name":               k.Name,
		"prefix":             k.Prefix,
		"scope_level":        k.ScopeLevel,
		"scopes":             k.Scopes,
		"ip_allowlist":       allowlist,
		"expires_at":         k.ExpiresAt,
		"revoked_at":         k.RevokedAt,
		"last_used_at":       k.LastUsedAt,
		"created_at":         k.CreatedAt,
	}
}

func mapAPIKeysJSON(items []*apikey.APIKey) []gin.H {
	out := make([]gin.H, 0, len(items))
	for _, k := range items {
		out = append(out, mapAPIKeyJSON(k))
	}
	return out
}

func mapPATJSON(p *pat.PAT) gin.H {
	if p == nil {
		return gin.H{}
	}
	return gin.H{
		"id":           p.ID,
		"tenant_id":    p.TenantID,
		"mailbox_id":   p.MailboxID,
		"user_id":      p.UserID,
		"name":         p.Name,
		"prefix":       p.Prefix,
		"scopes":       p.Scopes,
		"expires_at":   p.ExpiresAt,
		"revoked_at":   p.RevokedAt,
		"last_used_at": p.LastUsedAt,
		"created_at":   p.CreatedAt,
	}
}

func mapPATsJSON(items []*pat.PAT) []gin.H {
	out := make([]gin.H, 0, len(items))
	for _, p := range items {
		out = append(out, mapPATJSON(p))
	}
	return out
}

func mapWebhookJSON(ep webhook.Endpoint) gin.H {
	return gin.H{
		"id":                   ep.ID,
		"tenant_id":            ep.TenantID,
		"url":                  ep.URL,
		"event_types":          ep.EventTypes,
		"enabled":              ep.Enabled,
		"consecutive_failures": ep.ConsecutiveFailures,
		"disabled_reason":      ep.DisabledReason,
		"created_at":           ep.CreatedAt,
		"updated_at":           ep.UpdatedAt,
	}
}

func mapWebhooksJSON(items []webhook.Endpoint) []gin.H {
	out := make([]gin.H, 0, len(items))
	for _, ep := range items {
		out = append(out, mapWebhookJSON(ep))
	}
	return out
}

func requireStepUp(c *gin.Context, deps *OpenAPIDeps) (string, bool) {
	if deps == nil || deps.StepUpVerifier == nil {
		problem.Write(c, problem.New(http.StatusServiceUnavailable, "STEP_UP_UNAVAILABLE", "Service Unavailable", "step-up verifier is not configured"))
		return "", false
	}
	tok := strings.TrimSpace(c.GetHeader("X-UrMail-Step-Up"))
	if tok == "" {
		problem.Write(c, problem.Unauthorized("STEP_UP_REQUIRED", "Unauthorized", "step-up verification is required"))
		return "", false
	}
	authMethod, err := deps.StepUpVerifier(c.Request.Context(), c.Request, tok)
	if err != nil {
		problem.Write(c, problem.Unauthorized("STEP_UP_INVALID", "Unauthorized", err.Error()))
		return "", false
	}
	return authMethod, true
}

func mapSSOProviderJSON(p sso.Provider) gin.H {
	return gin.H{
		"id":         p.ID,
		"tenant_id":  p.TenantID,
		"name":       p.Name,
		"protocol":   p.Protocol,
		"enabled":    p.Enabled,
		"created_at": p.CreatedAt,
		"updated_at": p.UpdatedAt,
	}
}

func mapSSOProvidersJSON(items []sso.Provider) []gin.H {
	out := make([]gin.H, 0, len(items))
	for _, p := range items {
		out = append(out, mapSSOProviderJSON(p))
	}
	return out
}

const defaultPluginHostBaseURL = "http://127.0.0.1:18082"

func forwardPluginActionToHost(ctx context.Context, deps *OpenAPIDeps, pluginID, actionID string, params []byte) ([]byte, int, error) {
	baseURL := strings.TrimRight(strings.TrimSpace(deps.PluginHostBaseURL), "/")
	if baseURL == "" {
		baseURL = defaultPluginHostBaseURL
	}
	client := deps.PluginHostHTTPClient
	if client == nil {
		client = &http.Client{Timeout: 65 * time.Second}
	}
	payload, err := json.Marshal(map[string]any{
		"action_id": actionID,
		"params":    json.RawMessage(params),
	})
	if err != nil {
		return nil, 0, err
	}
	reqCtx, cancel := context.WithTimeout(ctx, 65*time.Second)
	defer cancel()
	endpoint := fmt.Sprintf("%s/_internal/actions/%s/%s", baseURL, url.PathEscape(pluginID), url.PathEscape(actionID))
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	// /_internal/actions is a control endpoint: it takes the CONTROL secret,
	// never the milter-shared HOOK secret.
	if sec := pluginsecret.HostControl(os.Getenv, nil); sec != "" {
		req.Header.Set("X-Internal-Secret", sec)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, 0, err
	}
	return body, resp.StatusCode, nil
}

func isMailboxSafePATScope(scope string) bool {
	return oauth.IsMailboxSafePATScope(scope)
}

func isValidOAuthDeviceID(id string) bool {
	if len(id) < 1 || len(id) > 128 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		ok := (c >= 'A' && c <= 'Z') ||
			(c >= 'a' && c <= 'z') ||
			(c >= '0' && c <= '9') ||
			c == '.' || c == '_' || c == '-'
		if !ok {
			return false
		}
	}
	return true
}

func parseBoolQuery(v string) bool {
	s := strings.TrimSpace(v)
	return strings.EqualFold(s, "true") || s == "1"
}

func autoEnableInstalledPlugin(
	ctx context.Context,
	deps *OpenAPIDeps,
	p principal.Principal,
	pkg plugin.PackageRecord,
	approvedScopes []string,
	approvedHosts []string,
	authMethod string,
) (plugin.PluginRecord, bool, string) {
	scopes := approvedScopes
	if scopes == nil {
		scopes = append(append([]string(nil), pkg.Manifest.Scopes...), pkg.Manifest.DelegatedScopes...)
	}
	hosts := approvedHosts
	if hosts == nil {
		hosts = pkg.Manifest.AllowedHosts
	}
	rec, err := deps.Plugins.EnablePluginWithOptions(ctx, pkg.PluginID, plugin.EnablePluginOptions{
		ApprovedScopes: scopes,
		ApprovedHosts:  hosts,
	})
	if errors.Is(err, plugin.ErrV2StoreUnsupported) {
		rec, err = deps.Plugins.ApprovePlugin(ctx, pkg.PluginID, true)
	}
	if err != nil {
		existing, getErr := deps.Plugins.GetPlugin(ctx, pkg.PluginID)
		if getErr == nil {
			rec = existing
		}
		return rec, false, err.Error()
	}
	if deps.PluginAuditor != nil {
		deps.PluginAuditor.LogPluginAction(ctx, p.UserID, p.TenantID, "enable", rec.ID, rec.ActiveVersion, authMethod, "")
	}
	return rec, true, ""
}

func pluginConfigHandler(deps *OpenAPIDeps, write bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		p, _ := principal.FromContext(c.Request.Context())
		if !isAdminRole(p) || !p.HasScope("plugins:read") || (write && !p.HasScope("plugins:write")) {
			writeForbidden(c)
			return
		}
		id := strings.TrimSpace(c.Param("id"))
		if id == "" {
			problem.Write(c, problem.BadRequest("INVALID_ID", "Bad Request", "invalid plugin id"))
			return
		}
		if plugin.IsLocalAppID(id) {
			writeDomainError(c, plugin.ErrDeclarativeManaged)
			return
		}
		var edit *plugin.ConfigEdit
		if write {
			match := strings.TrimSpace(c.GetHeader("If-Match"))
			if match == "" {
				problem.Write(c, problem.New(http.StatusPreconditionRequired, "PLUGIN_CONFIG_VERSION_REQUIRED", "Precondition Required", "read configuration before saving"))
				return
			}
			body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20))
			if err != nil {
				problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "invalid request body"))
				return
			}
			edit = &plugin.ConfigEdit{IfMatch: match, Intent: c.GetHeader("X-UrMail-Config-Intent"), Body: body}
		}
		var legacy func(string) ([]byte, error)
		if deps.PluginHost != nil {
			if host, ok := deps.PluginHost.Store.(*pgPluginHostStore); ok && host.cipher != nil {
				legacy = func(enc string) ([]byte, error) { v, err := host.cipher.Decrypt(enc); return v, err }
			}
		}
		view, err := deps.Plugins.VersionedConfig(c.Request.Context(), id, deps.PluginConfigPepper, legacy, edit)
		switch {
		case errors.Is(err, plugin.ErrConfigChanged):
			problem.Write(c, problem.New(http.StatusPreconditionFailed, "PLUGIN_CONFIG_CHANGED", "Precondition Failed", "reload the configuration and review changes"))
			return
		case errors.Is(err, plugin.ErrConfigIntentRequired):
			problem.Write(c, problem.New(http.StatusConflict, "PLUGIN_CONFIG_INTENT_REQUIRED", "Conflict", "confirm clearing or resetting the configuration"))
			return
		case err != nil:
			writeDomainError(c, err)
			return
		}
		if write && deps.PluginAuditor != nil {
			deps.PluginAuditor.LogPluginAction(c.Request.Context(), p.UserID, p.TenantID, "config_update", id, "", "", "")
		}
		c.Header("Cache-Control", "no-store")
		c.Header("ETag", view.Version)
		c.JSON(http.StatusOK, view)
	}
}
