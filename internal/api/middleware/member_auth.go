package middleware

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxprincipal"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
)

const (
	// ContextOAuthInfo stores *oauth.AccessTokenInfo when a member request
	// authenticated via an OAuth 2.1 Bearer access token.
	ContextOAuthInfo = "urmail.oauth_info"
	// ContextOAuthJTIPrefix stores a non-secret 8-hex-char SHA-256 prefix of the
	// presented OAuth token for audit correlation (never the raw token).
	ContextOAuthJTIPrefix = "urmail.oauth_jti_prefix"
	// AuthSourceOAuth marks requests authenticated with an OAuth 2.1 Bearer token.
	AuthSourceOAuth = "oauth"
	// OAuthRevokedNotifyChannel is the PostgreSQL LISTEN/NOTIFY channel used to
	// proactively purge cached OAuth access tokens upon revocation.
	OAuthRevokedNotifyChannel = "urmail_oauth_revoked"
)

// ErrMailboxInactive indicates the mailbox, domain, or tenant is not active/mail-ready.
var ErrMailboxInactive = errors.New("mailbox inactive or unavailable")

// OAuthAccessVerifier validates an OAuth 2.1 Bearer access token.
// Implemented by *oauth.Service.
type OAuthAccessVerifier interface {
	VerifyAccessToken(ctx context.Context, raw string) (*oauth.AccessTokenInfo, error)
}

// MailboxIdentity represents the live mailbox identity verified against PG.
type MailboxIdentity struct {
	TenantID         int64
	MailboxID        int64
	Address          string
	Status           string
	MailReady        bool
	AccountProfileID int64
}

// MailboxIdentityLookup verifies that a mailbox referenced by an OAuth token
// is still active and mail-ready (matching Dovecot's password_query conditions).
type MailboxIdentityLookup interface {
	GetActiveMailboxIdentity(ctx context.Context, tenantID, mailboxID int64) (MailboxIdentity, error)
}

// BrandTenantMatcher checks whether tenantID belongs to brandID.
type BrandTenantMatcher interface {
	BrandTenantMatches(ctx context.Context, tenantID, brandID int64) bool
}

// MemberAuthDeps configures RequireMemberAuth.
type MemberAuthDeps struct {
	Sessions     MailboxSessionLookup
	Vaults       []mailbox.CredentialVault
	OAuth        OAuthAccessVerifier
	Mailboxes    MailboxIdentityLookup
	BrandMatcher BrandTenantMatcher
	ScopeRules   *MemberScopeTable
	TokenCache   *OAuthTokenCache
	Now          func() time.Time
}

// GetOAuthInfo returns the verified OAuth access token metadata from context.
func GetOAuthInfo(c *gin.Context) (*oauth.AccessTokenInfo, bool) {
	if c == nil {
		return nil, false
	}
	val, ok := c.Get(ContextOAuthInfo)
	if !ok {
		return nil, false
	}
	info, ok := val.(*oauth.AccessTokenInfo)
	return info, ok && info != nil
}

// IsOAuthAuth reports whether the current request authenticated with an OAuth 2.1 Bearer token.
func IsOAuthAuth(c *gin.Context) bool {
	if c == nil {
		return false
	}
	src, ok := c.Get(ContextAuthSource)
	return ok && src == AuthSourceOAuth
}

// OAuthTokenCache is a bounded in-memory TTL cache for verified OAuth access tokens,
// keyed by sha256(rawToken). Entries expire after TTL (default 30s) or token expiry,
// and can be proactively invalidated via PostgreSQL LISTEN urmail_oauth_revoked.
type OAuthTokenCache struct {
	mu         sync.RWMutex
	ttl        time.Duration
	maxEntries int
	entries    map[string]cachedOAuthToken
}

type cachedOAuthToken struct {
	info      *oauth.AccessTokenInfo
	expiresAt time.Time
}

// NewOAuthTokenCache creates a new bounded TTL cache.
func NewOAuthTokenCache(ttl time.Duration, maxEntries int) *OAuthTokenCache {
	if ttl <= 0 {
		ttl = 30 * time.Second
	}
	if maxEntries <= 0 {
		maxEntries = 4096
	}
	return &OAuthTokenCache{
		ttl:        ttl,
		maxEntries: maxEntries,
		entries:    make(map[string]cachedOAuthToken),
	}
}

func hashRawOAuthToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// Get returns a cached verified token if still fresh.
func (c *OAuthTokenCache) Get(tokenHash string, now time.Time) (*oauth.AccessTokenInfo, bool) {
	if c == nil || tokenHash == "" {
		return nil, false
	}
	c.mu.RLock()
	ent, ok := c.entries[tokenHash]
	c.mu.RUnlock()
	if !ok || !now.Before(ent.expiresAt) || !now.Before(ent.info.ExpiresAt) {
		return nil, false
	}
	cloned := *ent.info
	cloned.Scopes = append([]string(nil), ent.info.Scopes...)
	return &cloned, true
}

// Put stores a verified token info in the cache until min(now+ttl, info.ExpiresAt).
func (c *OAuthTokenCache) Put(tokenHash string, info *oauth.AccessTokenInfo, now time.Time) {
	if c == nil || tokenHash == "" || info == nil {
		return
	}
	exp := now.Add(c.ttl)
	if info.ExpiresAt.Before(exp) {
		exp = info.ExpiresAt
	}
	if !now.Before(exp) {
		return
	}
	cloned := *info
	cloned.Scopes = append([]string(nil), info.Scopes...)

	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.entries) >= c.maxEntries {
		for k, v := range c.entries {
			if !now.Before(v.expiresAt) {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= c.maxEntries {
			// Drop oldest/arbitrary slice to keep hard bound.
			clear(c.entries)
		}
	}
	c.entries[tokenHash] = cachedOAuthToken{info: &cloned, expiresAt: exp}
}

// InvalidateTokenHash removes a single token hash from the cache.
func (c *OAuthTokenCache) InvalidateTokenHash(tokenHash string) {
	if c == nil || tokenHash == "" {
		return
	}
	c.mu.Lock()
	delete(c.entries, tokenHash)
	c.mu.Unlock()
}

// InvalidateMailbox removes all cached tokens belonging to mailboxID.
func (c *OAuthTokenCache) InvalidateMailbox(mailboxID int64) {
	if c == nil || mailboxID <= 0 {
		return
	}
	c.mu.Lock()
	for k, v := range c.entries {
		if v.info != nil && v.info.MailboxID == mailboxID {
			delete(c.entries, k)
		}
	}
	c.mu.Unlock()
}

// InvalidateAll clears all cached OAuth tokens.
func (c *OAuthTokenCache) InvalidateAll() {
	if c == nil {
		return
	}
	c.mu.Lock()
	clear(c.entries)
	c.mu.Unlock()
}

// HandleRevocationPayload processes a JSON notification from urmail_oauth_revoked.
func (c *OAuthTokenCache) HandleRevocationPayload(payload string) {
	if c == nil {
		return
	}
	var msg struct {
		Reason    string `json:"reason"`
		MailboxID int64  `json:"mailbox_id"`
	}
	if err := json.Unmarshal([]byte(payload), &msg); err == nil && msg.MailboxID > 0 {
		c.InvalidateMailbox(msg.MailboxID)
		return
	}
	c.InvalidateAll()
}

// StartOAuthRevocationListener subscribes to PostgreSQL LISTEN urmail_oauth_revoked
// and proactively invalidates cache entries when tokens are revoked.
func StartOAuthRevocationListener(ctx context.Context, connString string, cache *OAuthTokenCache) {
	if cache == nil || strings.TrimSpace(connString) == "" {
		return
	}
	go func() {
		backoff := time.Second
		for {
			if ctx.Err() != nil {
				return
			}
			conn, err := pgx.Connect(ctx, connString)
			if err != nil {
				select {
				case <-ctx.Done():
					return
				case <-time.After(backoff):
					if backoff < 15*time.Second {
						backoff *= 2
					}
				}
				continue
			}
			backoff = time.Second
			if _, err := conn.Exec(ctx, "LISTEN "+OAuthRevokedNotifyChannel); err != nil {
				closeConnWithTimeout(ctx, conn)
				continue
			}
			for {
				notif, err := conn.WaitForNotification(ctx)
				if err != nil {
					closeConnWithTimeout(ctx, conn)
					break
				}
				cache.HandleRevocationPayload(notif.Payload)
			}
		}
	}()
}

func closeConnWithTimeout(parent context.Context, conn *pgx.Conn) {
	closeCtx, cancel := context.WithTimeout(context.WithoutCancel(parent), 2*time.Second)
	defer cancel()
	_ = conn.Close(closeCtx)
}

// ScopeDecision is the outcome of evaluating an OAuth request against MemberScopeTable.
type ScopeDecision int

const (
	// ScopeDenied denies the request with 403 OAUTH_SCOPE_DENIED (default deny).
	ScopeDenied ScopeDecision = iota
	// ScopeAllowed permits the request to proceed to the handler.
	ScopeAllowed
	// ScopeSessionRequired permanently denies OAuth access with 403 OAUTH_SESSION_REQUIRED.
	ScopeSessionRequired
)

// MemberScopeTable maps member routes + HTTP methods to required OAuth 2.1 scopes.
// Any route not explicitly matched is denied by default (ScopeDenied).
type MemberScopeTable struct{}

// DefaultMemberScopeTable returns the authoritative M0-A3 default-deny scope table.
func DefaultMemberScopeTable() *MemberScopeTable {
	return &MemberScopeTable{}
}

// Evaluate checks whether an OAuth token holding tokenScopes may access (method, routePath, rawPath).
func (t *MemberScopeTable) Evaluate(method, fullPath, rawPath string, params gin.Params, tokenScopes []string) ScopeDecision {
	method = strings.ToUpper(strings.TrimSpace(method))
	p := strings.TrimSpace(fullPath)
	if p == "" {
		p = strings.TrimSpace(rawPath)
	}
	p = strings.TrimPrefix(p, "/api/v1")
	if p == "" {
		return ScopeDenied
	}

	// 1. Permanent session-only endpoints (403 OAUTH_SESSION_REQUIRED).
	if isOAuthSessionRequiredRoute(method, p) {
		return ScopeSessionRequired
	}

	// 2. Explicit allowlist of OAuth-permitted routes and required scopes.
	required, ok := requiredScopesForMemberRoute(method, p, params)
	if !ok {
		return ScopeDenied
	}
	for _, req := range required {
		if !slices.Contains(tokenScopes, req) {
			return ScopeDenied
		}
	}
	return ScopeAllowed
}

func isOAuthSessionRequiredRoute(method, p string) bool {
	switch {
	case p == "/mailbox/password",
		strings.HasPrefix(p, "/mailbox/mfa"),
		p == "/mailbox/app-passwords",
		strings.HasPrefix(p, "/mailbox/app-passwords/"),
		p == "/mailbox/forwarding-targets",
		strings.HasPrefix(p, "/mailbox/forwarding-targets/"),
		p == "/mailbox/rules/takeover",
		strings.HasPrefix(p, "/mailbox/data/import/"),
		p == "/mailbox/data/import",
		p == "/mailbox/data/imports":
		return true
	case strings.HasPrefix(p, "/mailbox/connected-apps/") && strings.HasSuffix(p, "/bind-token"):
		return true
	case p == "/mailbox/session" && (method == http.MethodDelete || method == http.MethodPost):
		return true
	case strings.HasPrefix(p, "/workspace/dav-sources/") && strings.HasSuffix(p, "/sync") && method == http.MethodPatch:
		// M5 invariant: enabling writable sync / per-source consent requires Web session + Step-Up.
		return true
	default:
		return false
	}
}

func requiredScopesForMemberRoute(method, p string, params gin.Params) ([]string, bool) {
	isRead := method == http.MethodGet || method == http.MethodHead

	// Plugin UI iframe bootstrap & assets (B-UX-01).
	if p == "/_plugin-ui" || strings.HasPrefix(p, "/_plugin-ui/") {
		if isRead {
			return []string{"apps:read"}, true
		}
		return nil, false
	}

	// Workspace AI routes (/workspace/ai/*).
	if strings.HasPrefix(p, "/workspace/ai/") || p == "/workspace/ai" {
		switch method {
		case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodDelete:
			return []string{"ai:run"}, true
		default:
			return nil, false
		}
	}

	// Workspace preferences & mailbox preferences (B-UX-02 / RC-05).
	if p == "/mailbox/preferences" || strings.HasPrefix(p, "/mailbox/preferences/") ||
		p == "/workspace/preferences" || strings.HasPrefix(p, "/workspace/preferences/") {
		if isRead {
			return []string{"workspace:read"}, true
		}
		if method == http.MethodPut || method == http.MethodPatch || method == http.MethodPost {
			return []string{"workspace:write"}, true
		}
		return nil, false
	}

	// Workspace core capabilities, widgets, search, notifications, trash.
	switch {
	case p == "/capabilities" && isRead:
		return []string{"workspace:read"}, true
	case (p == "/workspace/widgets" || strings.HasPrefix(p, "/workspace/widgets/")) && isRead:
		return []string{"workspace:read"}, true
	case p == "/workspace/search" && (isRead || method == http.MethodPost):
		return []string{"workspace:read"}, true
	case p == "/workspace/notifications" || strings.HasPrefix(p, "/workspace/notifications/"):
		if isRead {
			return []string{"workspace:read"}, true
		}
		if method == http.MethodPatch || method == http.MethodPut || method == http.MethodPost || method == http.MethodDelete {
			return []string{"workspace:write"}, true
		}
		return nil, false
	case p == "/workspace/trash" || strings.HasPrefix(p, "/workspace/trash/"):
		if isRead {
			return []string{"workspace:read"}, true
		}
		if method == http.MethodPost || method == http.MethodDelete {
			return []string{"workspace:write"}, true
		}
		return nil, false
	}

	// Workspace UI actions (B-UX-01).
	if p == "/workspace/ui-actions" || strings.HasPrefix(p, "/workspace/ui-actions/") {
		if isRead || (method == http.MethodPost && strings.HasSuffix(p, "/badges")) {
			return []string{"apps:read"}, true
		}
		if method == http.MethodPost {
			return []string{"apps:write"}, true
		}
		return nil, false
	}

	// Workspace DAV sources & sync (read-only for OAuth; calendar:read + contacts:read).
	if p == "/workspace/dav-sources" || strings.HasPrefix(p, "/workspace/dav-sources/") {
		if isRead {
			return []string{"calendar:read", "contacts:read"}, true
		}
		return nil, false
	}
	if strings.HasPrefix(p, "/workspace/sync/") {
		if isRead {
			return []string{"calendar:read", "contacts:read"}, true
		}
		if method == http.MethodPost && strings.HasSuffix(p, "/resend") {
			return []string{"calendar:write"}, true
		}
		return nil, false
	}

	// Workspace tasks (/mailbox/workspace/tasks*).
	if p == "/mailbox/workspace/tasks" || strings.HasPrefix(p, "/mailbox/workspace/tasks/") {
		return crudScopes(method, "tasks:read", "tasks:write", "tasks:delete")
	}

	// Workspace notes & note-spaces (/mailbox/workspace/note-spaces*, /mailbox/workspace/notes*).
	if p == "/mailbox/workspace/note-spaces" || strings.HasPrefix(p, "/mailbox/workspace/note-spaces/") ||
		p == "/mailbox/workspace/notes" || strings.HasPrefix(p, "/mailbox/workspace/notes/") {
		return crudScopes(method, "notes:read", "notes:write", "notes:delete")
	}

	// Workspace apps, plugins, declarative apps, and host bridge (B-UX-01).
	switch {
	case p == "/mailbox/workspace/apps" || strings.HasPrefix(p, "/mailbox/workspace/apps/") ||
		p == "/mailbox/workspace/builtin-apps":
		if isRead {
			return []string{"apps:read"}, true
		}
		if method == http.MethodPost || method == http.MethodDelete {
			return []string{"apps:write"}, true
		}
		return nil, false
	case strings.HasPrefix(p, "/mailbox/apps/"):
		if isRead || (method == http.MethodPost && strings.HasSuffix(p, "/query")) {
			return []string{"apps:read"}, true
		}
		if method == http.MethodPost || method == http.MethodPut || method == http.MethodPatch || method == http.MethodDelete {
			return []string{"apps:write"}, true
		}
		return nil, false
	case p == "/mailbox/declarative-apps" || strings.HasPrefix(p, "/mailbox/declarative-apps/"):
		if isRead || (method == http.MethodPost && strings.HasSuffix(p, "/preview")) {
			return []string{"apps:read"}, true
		}
		if method == http.MethodPost || method == http.MethodPut || method == http.MethodDelete {
			return []string{"apps:write"}, true
		}
		return nil, false
	case p == "/mailbox/plugins" || strings.HasPrefix(p, "/mailbox/plugins/"):
		if isRead {
			return []string{"apps:read"}, true
		}
		if strings.HasSuffix(p, "/bridge/data.query") && method == http.MethodPost {
			return []string{"apps:read"}, true
		}
		if strings.HasSuffix(p, "/bridge/data.write") && method == http.MethodPost {
			return []string{"apps:write"}, true
		}
		if strings.Contains(p, "/rpc/") || strings.HasSuffix(p, "/rpc") {
			return []string{"apps:write"}, true
		}
		return nil, false
	case strings.HasPrefix(p, "/mailbox/capabilities/"):
		if isRead {
			return []string{"apps:read"}, true
		}
		return []string{"apps:write"}, true
	}

	// External mail sources (/mailbox/sources/mail*).
	if p == "/mailbox/sources/mail" && isRead {
		return []string{"mail:read"}, true
	}
	if strings.HasPrefix(p, "/mailbox/sources/mail/") && method == http.MethodPost {
		op := strings.TrimSpace(params.ByName("operation"))
		if op == "" {
			if idx := strings.LastIndex(p, "/"); idx >= 0 && idx+1 < len(p) {
				op = p[idx+1:]
			}
		}
		switch op {
		case "accounts", "folders", "list", "read", "attachment":
			return []string{"mail:read"}, true
		case "mark_read", "mark_starred", "delete":
			return []string{"mail:write"}, true
		case "send":
			return []string{"mail:send"}, true
		default:
			return nil, false
		}
	}

	// Calendars (/mailbox/calendars*).
	if p == "/mailbox/calendars" || strings.HasPrefix(p, "/mailbox/calendars/") {
		return crudScopes(method, "calendar:read", "calendar:write", "calendar:delete")
	}

	// Contacts (/mailbox/contacts*).
	if p == "/mailbox/contacts" || strings.HasPrefix(p, "/mailbox/contacts/") {
		return crudScopes(method, "contacts:read", "contacts:write", "contacts:delete")
	}

	// Organization & corporate directory (read-only).
	if strings.HasPrefix(p, "/mailbox/directory/") || p == "/mailbox/directory" ||
		p == "/mailbox/corporate-directory" || strings.HasPrefix(p, "/mailbox/corporate-directory/") {
		if isRead {
			return []string{"directory:read"}, true
		}
		return nil, false
	}

	// Mail delete routes (must precede generic /mailbox/folders* write rules).
	if method == http.MethodPost && (strings.HasSuffix(p, "/messages/trash") || strings.HasSuffix(p, "/messages/delete")) {
		return []string{"mail:delete"}, true
	}

	// Mail send & scheduled send routes.
	if p == "/mailbox/send" && method == http.MethodPost {
		return []string{"mail:send"}, true
	}
	if p == "/mailbox/scheduled-sends" || strings.HasPrefix(p, "/mailbox/scheduled-sends/") {
		if isRead {
			return []string{"mail:read"}, true
		}
		if strings.HasSuffix(p, "/repair-sent-copy") || strings.HasSuffix(p, "/acknowledge-uncertain") {
			return []string{"mail:write"}, true
		}
		if method == http.MethodPost || method == http.MethodPatch || method == http.MethodDelete {
			return []string{"mail:send"}, true
		}
		return nil, false
	}

	// Mail drafts (/mailbox/drafts*).
	if p == "/mailbox/drafts" || strings.HasPrefix(p, "/mailbox/drafts/") {
		if isRead {
			return []string{"mail:read"}, true
		}
		if method == http.MethodPut || method == http.MethodDelete {
			return []string{"mail:draft"}, true
		}
		return nil, false
	}

	// Mail read & write routes.
	switch {
	case p == "/mailbox/me" && isRead,
		p == "/mailbox/search" && isRead,
		p == "/mailbox/messages" && isRead,
		p == "/mailbox/identities" && isRead,
		p == "/mailbox/quota" && isRead,
		p == "/mailbox/connected-apps" && isRead,
		p == "/mailbox/theme/bootstrap" && isRead:
		return []string{"mail:read"}, true

	case p == "/mailbox/send-receipts" || strings.HasPrefix(p, "/mailbox/send-receipts/"):
		if isRead {
			return []string{"mail:read"}, true
		}
		if method == http.MethodPost && strings.HasSuffix(p, "/repair-sent-copy") {
			return []string{"mail:write"}, true
		}
		return nil, false

	case p == "/mailbox/settings":
		if isRead {
			return []string{"mail:read"}, true
		}
		if method == http.MethodPut || method == http.MethodPatch {
			return []string{"mail:write"}, true
		}
		return nil, false

	case p == "/mailbox/rules" || p == "/mailbox/rules/apply-existing":
		if isRead {
			return []string{"mail:read"}, true
		}
		if method == http.MethodPut || method == http.MethodPost {
			return []string{"mail:write"}, true
		}
		return nil, false

	case p == "/mailbox/folders" || strings.HasPrefix(p, "/mailbox/folders/"):
		if isRead {
			return []string{"mail:read"}, true
		}
		if method == http.MethodPost || method == http.MethodPatch || method == http.MethodDelete {
			return []string{"mail:write"}, true
		}
		return nil, false

	case p == "/mailbox/labels" || strings.HasPrefix(p, "/mailbox/labels/"),
		p == "/mailbox/snoozes" || strings.HasPrefix(p, "/mailbox/snoozes/"),
		p == "/mailbox/snippets" || strings.HasPrefix(p, "/mailbox/snippets/"),
		p == "/mailbox/pipeline" || strings.HasPrefix(p, "/mailbox/pipeline/"):
		if isRead {
			return []string{"mail:read"}, true
		}
		if method == http.MethodPost || method == http.MethodPut || method == http.MethodPatch || method == http.MethodDelete {
			return []string{"mail:write"}, true
		}
		return nil, false

	case p == "/mailbox/messages/unsubscribe" && method == http.MethodPost,
		p == "/mailbox/spam/feedback" && method == http.MethodPost:
		return []string{"mail:write"}, true

	case p == "/mailbox/spam/senders" || strings.HasPrefix(p, "/mailbox/spam/senders/"):
		if isRead {
			return []string{"mail:read"}, true
		}
		if method == http.MethodPost || method == http.MethodDelete {
			return []string{"mail:write"}, true
		}
		return nil, false
	}

	// Default deny for any unregistered route.
	return nil, false
}

func crudScopes(method, readScope, writeScope, deleteScope string) ([]string, bool) {
	switch method {
	case http.MethodGet, http.MethodHead:
		return []string{readScope}, true
	case http.MethodPost, http.MethodPut, http.MethodPatch:
		return []string{writeScope}, true
	case http.MethodDelete:
		return []string{deleteScope}, true
	default:
		return nil, false
	}
}

// RequireMemberAuth validates either a native mailbox session (Bearer or Cookie)
// or an OAuth 2.1 Bearer access token (sub_type=mailbox) with default-deny scope enforcement.
// PATs (urp_) and API keys (urk_) are unconditionally rejected with 401.
func RequireMemberAuth(deps MemberAuthDeps) gin.HandlerFunc {
	scopeRules := deps.ScopeRules
	if scopeRules == nil {
		scopeRules = DefaultMemberScopeTable()
	}
	tokenCache := deps.TokenCache
	if tokenCache == nil && deps.OAuth != nil {
		tokenCache = NewOAuthTokenCache(30*time.Second, 4096)
	}
	nowFn := deps.Now
	if nowFn == nil {
		nowFn = time.Now
	}

	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if deps.Sessions == nil && deps.OAuth == nil {
			c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{
				"error": gin.H{"code": "WEBMAIL_DISABLED", "message": "error.WEBMAIL_DISABLED"},
			})
			return
		}

		authHeader := c.GetHeader("Authorization")
		if authHeader != "" {
			parts := strings.SplitN(authHeader, " ", 2)
			if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") || strings.TrimSpace(parts[1]) == "" {
				c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
					"error": gin.H{"code": "UNAUTHORIZED", "message": "error.UNAUTHORIZED"},
				})
				return
			}
			rawToken := strings.TrimSpace(parts[1])

			// PATs (urp_) and API Keys (urk_) must never enter the member surface.
			if strings.HasPrefix(rawToken, "urp_") || strings.HasPrefix(rawToken, "urk_") {
				c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
					"error": gin.H{"code": "MEMBER_CREDENTIAL_UNSUPPORTED", "message": "error.MEMBER_CREDENTIAL_UNSUPPORTED"},
				})
				return
			}

			// 1. Try existing mailbox_sessions unless token clearly has the OAuth access token prefix.
			if deps.Sessions != nil && !strings.HasPrefix(rawToken, "uro_") {
				hash := mailboxprincipal.HashToken(rawToken)
				session, err := deps.Sessions.GetMailboxSession(c.Request.Context(), hash)
				status := mailbox.ClassifySessionLookup(session, err, nowFn())
				if status == mailbox.InfrastructureUnavailable {
					c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": gin.H{"code": "DB_ERROR", "message": "error.DB_ERROR"}})
					return
				}
				if status == mailbox.SessionValid && session.Address != "" {
					if !finishMailboxSessionAuth(c, deps, session, hash, "bearer") {
						return
					}
					c.Next()
					return
				}
				// Evict stale vault entry only if OAuth won't accept this token.
				if deps.OAuth == nil {
					evictVaults(deps.Vaults, hash)
					c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
						"error": gin.H{"code": "MAILBOX_AUTHORIZATION_DENIED", "message": "error.MAILBOX_AUTHORIZATION_DENIED"},
					})
					return
				}
			}

			// 2. Try OAuth 2.1 Bearer access token verification.
			if deps.OAuth != nil {
				if finishOAuthMemberAuth(c, deps, tokenCache, scopeRules, nowFn(), rawToken) {
					c.Next()
				}
				return
			}

			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"error": gin.H{"code": "MAILBOX_AUTHORIZATION_DENIED", "message": "error.MAILBOX_AUTHORIZATION_DENIED"},
			})
			return
		}

		// 3. No Authorization header -> Cookie-backed mailbox session (identical to RequireMailboxAuth).
		if deps.Sessions == nil {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"error": gin.H{"code": "UNAUTHORIZED", "message": "error.UNAUTHORIZED"},
			})
			return
		}
		cookieToken, ok := ReadMailboxSessionCookie(c)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"error": gin.H{"code": "UNAUTHORIZED", "message": "error.UNAUTHORIZED"},
			})
			return
		}
		hash := mailboxprincipal.HashToken(cookieToken)
		session, err := deps.Sessions.GetMailboxSession(c.Request.Context(), hash)
		status := mailbox.ClassifySessionLookup(session, err, nowFn())
		if status == mailbox.InfrastructureUnavailable {
			c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": gin.H{"code": "DB_ERROR", "message": "error.DB_ERROR"}})
			return
		}
		if status == mailbox.RevokedOrInvalid || session.Address == "" {
			evictVaults(deps.Vaults, hash)
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"error": gin.H{"code": "MAILBOX_AUTHORIZATION_DENIED", "message": "error.MAILBOX_AUTHORIZATION_DENIED"},
			})
			return
		}
		if !finishMailboxSessionAuth(c, deps, session, hash, "cookie") {
			return
		}
		c.Next()
	}
}

func finishMailboxSessionAuth(c *gin.Context, deps MemberAuthDeps, session mailbox.Session, hash, authSource string) bool {
	if !SessionOriginAllowed(c, session.OriginHost) {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
			"error": gin.H{"code": "SESSION_ORIGIN_MISMATCH", "message": "error.SESSION_ORIGIN_MISMATCH"},
		})
		return false
	}
	if brand, branded := c.Get(ContextBrandID); branded {
		if !checkBrandTenantMatch(c.Request.Context(), deps, session.TenantID, brand.(int64)) {
			c.AbortWithStatus(http.StatusForbidden)
			return false
		}
	}
	c.Set(ContextMailboxSession, session)
	c.Set(ContextAuthSource, authSource)
	c.Set(ContextMailboxAddress, session.Address)
	c.Set(ContextMailboxTokenHash, hash)
	c.Set(ContextTenantID, session.TenantID)
	return true
}

func finishOAuthMemberAuth(
	c *gin.Context,
	deps MemberAuthDeps,
	cache *OAuthTokenCache,
	scopeRules *MemberScopeTable,
	now time.Time,
	rawToken string,
) bool {
	cacheKey := hashRawOAuthToken(rawToken)
	info, hit := cache.Get(cacheKey, now)
	if !hit {
		verified, err := deps.OAuth.VerifyAccessToken(c.Request.Context(), rawToken)
		if err != nil || verified == nil {
			evictVaults(deps.Vaults, mailboxprincipal.HashToken(rawToken))
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"error": gin.H{"code": "MAILBOX_AUTHORIZATION_DENIED", "message": "error.MAILBOX_AUTHORIZATION_DENIED"},
			})
			return false
		}
		info = verified
		cache.Put(cacheKey, info, now)
	}

	// Only mailbox-subject tokens may enter the member surface.
	if info.SubType != oauth.SubTypeMailbox || info.MailboxID <= 0 || info.TenantID <= 0 {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
			"error": gin.H{"code": "MAILBOX_AUTHORIZATION_DENIED", "message": "error.MAILBOX_AUTHORIZATION_DENIED"},
		})
		return false
	}

	// Live verification that mailbox, domain, and tenant are active and mail-ready.
	if deps.Mailboxes == nil {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{
			"error": gin.H{"code": "WEBMAIL_DISABLED", "message": "error.WEBMAIL_DISABLED"},
		})
		return false
	}
	ident, err := deps.Mailboxes.GetActiveMailboxIdentity(c.Request.Context(), info.TenantID, info.MailboxID)
	if err != nil {
		if errors.Is(err, ErrMailboxInactive) {
			cache.InvalidateTokenHash(cacheKey)
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"error": gin.H{"code": "MAILBOX_AUTHORIZATION_DENIED", "message": "error.MAILBOX_AUTHORIZATION_DENIED"},
			})
			return false
		}
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{
			"error": gin.H{"code": "DB_ERROR", "message": "error.DB_ERROR"},
		})
		return false
	}
	if ident.Status != "active" || !ident.MailReady || ident.Address == "" || ident.TenantID != info.TenantID || ident.MailboxID != info.MailboxID {
		cache.InvalidateTokenHash(cacheKey)
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
			"error": gin.H{"code": "MAILBOX_AUTHORIZATION_DENIED", "message": "error.MAILBOX_AUTHORIZATION_DENIED"},
		})
		return false
	}

	// Brand host boundary enforcement.
	if brand, branded := c.Get(ContextBrandID); branded {
		if !checkBrandTenantMatch(c.Request.Context(), deps, info.TenantID, brand.(int64)) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"error": gin.H{"code": "BRAND_HOST_TENANT_MISMATCH", "message": "error.BRAND_HOST_TENANT_MISMATCH"},
			})
			return false
		}
	}

	// Cross-mailbox / cross-tenant / cross-profile query guard (Security Invariant #1).
	if code, msg, ok := checkOAuthIdentityQueryParams(c, info, ident); !ok {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
			"error": gin.H{"code": code, "message": msg},
		})
		return false
	}

	// Default-deny route scope & session-required check.
	switch scopeRules.Evaluate(c.Request.Method, c.FullPath(), c.Request.URL.Path, c.Params, info.Scopes) {
	case ScopeSessionRequired:
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
			"error": gin.H{"code": "OAUTH_SESSION_REQUIRED", "message": "error.OAUTH_SESSION_REQUIRED"},
		})
		return false
	case ScopeDenied:
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
			"error": gin.H{"code": "OAUTH_SCOPE_DENIED", "message": "error.OAUTH_SCOPE_DENIED"},
		})
		return false
	case ScopeAllowed:
	}

	// Construct a passwordless mailbox.Session (empty TokenHash guarantees
	// recoverSessionPassword fails and routes through Dovecot master user).
	c.Set(ContextMailboxSession, mailbox.Session{
		TenantID:  info.TenantID,
		MailboxID: info.MailboxID,
		Address:   ident.Address,
	})
	c.Set(ContextAuthSource, AuthSourceOAuth)
	c.Set(ContextOAuthInfo, info)
	if len(cacheKey) >= 8 {
		c.Set(ContextOAuthJTIPrefix, cacheKey[:8])
	}
	c.Set(ContextMailboxAddress, ident.Address)
	c.Set(ContextTenantID, info.TenantID)
	return true
}

func checkOAuthIdentityQueryParams(c *gin.Context, info *oauth.AccessTokenInfo, ident MailboxIdentity) (code, msg string, ok bool) {
	q := c.Request.URL.Query()
	if raw := strings.TrimSpace(q.Get("mailbox_id")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed != info.MailboxID {
			return "CROSS_MAILBOX_DENIED", "error.CROSS_MAILBOX_DENIED", false
		}
	}
	if raw := strings.TrimSpace(q.Get("tenant_id")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed != info.TenantID {
			return "CROSS_MAILBOX_DENIED", "error.CROSS_MAILBOX_DENIED", false
		}
	}
	if raw := strings.TrimSpace(q.Get("account_profile_id")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		effectiveProfile := info.AccountProfileID
		if effectiveProfile <= 0 {
			effectiveProfile = ident.AccountProfileID
		}
		if err != nil || (effectiveProfile > 0 && parsed != effectiveProfile) {
			return "PROFILE_MISMATCH", "error.PROFILE_MISMATCH", false
		}
	}
	if reqDev := strings.TrimSpace(c.GetHeader("X-Urmail-Device-ID")); reqDev != "" && info.DeviceID != "" && reqDev != info.DeviceID {
		return "DEVICE_MISMATCH", "error.DEVICE_MISMATCH", false
	}
	return "", "", true
}

func checkBrandTenantMatch(ctx context.Context, deps MemberAuthDeps, tenantID, brandID int64) bool {
	if deps.BrandMatcher != nil {
		return deps.BrandMatcher.BrandTenantMatches(ctx, tenantID, brandID)
	}
	if deps.Sessions != nil {
		if bound, ok := deps.Sessions.(BrandTenantMatcher); ok {
			return bound.BrandTenantMatches(ctx, tenantID, brandID)
		}
	}
	if deps.Mailboxes != nil {
		if bound, ok := deps.Mailboxes.(BrandTenantMatcher); ok {
			return bound.BrandTenantMatches(ctx, tenantID, brandID)
		}
	}
	return false
}

func evictVaults(vaults []mailbox.CredentialVault, hash string) {
	for _, vault := range vaults {
		if vault != nil {
			vault.Delete(hash)
		}
	}
}
