package handlers

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
)

var (
	discoveryAccentRe     = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	discoveryInstanceIDRe = regexp.MustCompile(`^[a-z0-9]{26}$`)
)

// ClientDiscoveryHandler serves GET /.well-known/urmail-client (M0-A4 §1.6).
// Public, unauthenticated, brand-host aware, and strictly free of sensitive fields.
type ClientDiscoveryHandler struct {
	Version          string
	MinClientVersion string
	InstanceID       string
	PrimaryHost      string
	AppName          string
	Branding         *BrandingHandler
	CalDAVEnabled    bool
	CardDAVEnabled   bool
	EASEnabled       bool
	WritableSync     bool
}

// ClientDiscoveryDocument matches https://urmail.cn/schemas/urmail-client-discovery-1.json.
type ClientDiscoveryDocument struct {
	SchemaVersion int                       `json:"schema_version"`
	Server        ClientDiscoveryServer     `json:"server"`
	Endpoints     ClientDiscoveryEndpoints  `json:"endpoints"`
	Auth          ClientDiscoveryAuth       `json:"auth"`
	Features      ClientDiscoveryFeatures   `json:"features"`
	Push          ClientDiscoveryPushConfig `json:"push"`
}

// ClientDiscoveryServer describes public server identity and active host brand.
type ClientDiscoveryServer struct {
	Product          string                `json:"product"`
	Version          string                `json:"version"`
	ClientProtocol   string                `json:"client_protocol"`
	MinClientVersion string                `json:"min_client_version"`
	InstanceID       string                `json:"instance_id,omitempty"`
	Brand            *ClientDiscoveryBrand `json:"brand,omitempty"`
}

// ClientDiscoveryBrand holds public visual branding for the requesting host.
type ClientDiscoveryBrand struct {
	Name    string `json:"name,omitempty"`
	LogoURL string `json:"logo_url,omitempty"`
	Accent  string `json:"accent,omitempty"`
}

// ClientDiscoveryHostPort describes an IMAP or SMTP submission endpoint.
type ClientDiscoveryHostPort struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Security string `json:"security"`
}

// ClientDiscoveryEndpoints lists public API, OAuth, DAV, mail, and web URLs.
type ClientDiscoveryEndpoints struct {
	APIBase        string                   `json:"api_base"`
	ClientAPI      string                   `json:"client_api"`
	OpenAPI        string                   `json:"open_api,omitempty"`
	OAuthIssuer    string                   `json:"oauth_issuer"`
	EventsSSE      string                   `json:"events_sse,omitempty"`
	EventsWS       string                   `json:"events_ws,omitempty"`
	CalDAV         string                   `json:"caldav,omitempty"`
	CardDAV        string                   `json:"carddav,omitempty"`
	EAS            string                   `json:"eas,omitempty"`
	IMAP           *ClientDiscoveryHostPort `json:"imap,omitempty"`
	SMTPSubmission *ClientDiscoveryHostPort `json:"smtp_submission,omitempty"`
	WebWorkspace   string                   `json:"web_workspace,omitempty"`
	WebConsole     string                   `json:"web_console,omitempty"`
}

// ClientDiscoveryAuth advertises OAuth 2.1 public client parameters.
type ClientDiscoveryAuth struct {
	Methods               []string `json:"methods"`
	ClientID              string   `json:"client_id"`
	Scopes                []string `json:"scopes,omitempty"`
	RedirectURIs          []string `json:"redirect_uris,omitempty"`
	MFARequiredForConsole bool     `json:"mfa_required_for_console"`
}

// ClientDiscoveryFeatures lists supported workspace apps and protocol capabilities.
type ClientDiscoveryFeatures struct {
	Apps             []string `json:"apps,omitempty"`
	SyncCollections  []string `json:"sync_collections,omitempty"`
	AITasks          bool     `json:"ai_tasks"`
	DSL              string   `json:"dsl,omitempty"`
	UIContract       int      `json:"ui_contract,omitempty"`
	PluginNativeHost bool     `json:"plugin_native_host"`
	WritableSync     bool     `json:"writable_sync"`
	WS               bool     `json:"ws"`
}

// ClientDiscoveryPushConfig advertises public push relay capabilities (never keys/tokens).
type ClientDiscoveryPushConfig struct {
	RelayEnabled       bool     `json:"relay_enabled"`
	RelayURL           string   `json:"relay_url,omitempty"`
	ContentModes       []string `json:"content_modes,omitempty"`
	DefaultContentMode string   `json:"default_content_mode,omitempty"`
	Providers          []string `json:"providers,omitempty"`
}

// Handle serves GET /.well-known/urmail-client with ETag and 5-minute public caching.
func (h *ClientDiscoveryHandler) Handle(c *gin.Context) {
	origin, host := h.resolveOriginAndHost(c)
	wsScheme := "wss"
	if strings.HasPrefix(origin, "http://") {
		wsScheme = "ws"
	}

	version := strings.TrimSpace(h.Version)
	if version == "" {
		version = contracts.CoreVersion()
	}
	if version == "" {
		version = "2.10.0"
	}
	minClientVer := strings.TrimSpace(h.MinClientVersion)
	if minClientVer == "" {
		minClientVer = "1.0.0"
	}

	brand := h.resolveBrand(c, origin)

	mailHost := strings.TrimSpace(h.PrimaryHost)
	if mailHost == "" {
		mailHost = stripPort(host)
	}

	official := oauth.OfficialPublicClientRecord(time.Time{})

	endpoints := ClientDiscoveryEndpoints{
		APIBase:      origin + "/api/v1",
		ClientAPI:    origin + "/api/client/v1",
		OpenAPI:      origin + "/api/open/v1",
		OAuthIssuer:  origin,
		EventsSSE:    origin + "/api/client/v1/events",
		EventsWS:     wsScheme + "://" + host + "/api/client/v1/events/ws",
		WebWorkspace: origin + "/workspace",
		WebConsole:   origin + "/console",
	}
	if h.CalDAVEnabled {
		endpoints.CalDAV = origin + "/caldav/"
	}
	if h.CardDAVEnabled {
		endpoints.CardDAV = origin + "/carddav/"
	}
	if h.EASEnabled {
		endpoints.EAS = origin + "/Microsoft-Server-ActiveSync"
	}
	if mailHost != "" {
		endpoints.IMAP = &ClientDiscoveryHostPort{Host: mailHost, Port: 993, Security: "tls"}
		endpoints.SMTPSubmission = &ClientDiscoveryHostPort{Host: mailHost, Port: 587, Security: "starttls"}
	}

	instanceID := strings.TrimSpace(h.InstanceID)
	if !discoveryInstanceIDRe.MatchString(instanceID) {
		instanceID = ""
	}

	writableSync := h.WritableSync || strings.EqualFold(strings.TrimSpace(os.Getenv("URMAIL_SYNC_WRITABLE_ENABLED")), "true") || strings.TrimSpace(os.Getenv("URMAIL_SYNC_WRITABLE_ENABLED")) == "1"

	doc := ClientDiscoveryDocument{
		SchemaVersion: 1,
		Server: ClientDiscoveryServer{
			Product:          "urmail",
			Version:          version,
			ClientProtocol:   "1.1",
			MinClientVersion: minClientVer,
			InstanceID:       instanceID,
			Brand:            brand,
		},
		Endpoints: endpoints,
		Auth: ClientDiscoveryAuth{
			Methods:               []string{"oauth2_pkce", "device_code"},
			ClientID:              oauth.OfficialPublicClientID,
			Scopes:                oauth.SupportedMemberScopes(),
			RedirectURIs:          append([]string(nil), official.RedirectURIs...),
			MFARequiredForConsole: true,
		},
		Features: ClientDiscoveryFeatures{
			Apps:             []string{"mail", "calendar", "contacts", "directory", "tasks", "notes", "ai", "plugins"},
			SyncCollections:  []string{"mail", "calendar", "contacts", "directory", "tasks", "notes", "notifications"},
			AITasks:          true,
			DSL:              contracts.CurrentDSL,
			UIContract:       contracts.CurrentUIContract,
			PluginNativeHost: true,
			WritableSync:     writableSync,
			WS:               true,
		},
		Push: ClientDiscoveryPushConfig{
			RelayEnabled:       false,
			ContentModes:       []string{"wake", "e2ee"},
			DefaultContentMode: "off",
			Providers:          []string{"apns", "hms_push_kit", "fcm", "unifiedpush"},
		},
	}

	raw, err := json.Marshal(doc)
	if err != nil {
		authError(c, http.StatusInternalServerError, "INTERNAL_ERROR")
		return
	}
	sum := sha256.Sum256(raw)
	etag := `"` + hex.EncodeToString(sum[:16]) + `"`

	c.Header("Cache-Control", "public, max-age=300")
	c.Header("Vary", "Host")
	c.Header("ETag", etag)

	if match := strings.TrimSpace(c.GetHeader("If-None-Match")); match != "" && discoveryETagMatches(match, etag) {
		c.Status(http.StatusNotModified)
		return
	}
	c.Data(http.StatusOK, "application/json; charset=utf-8", raw)
}

func (h *ClientDiscoveryHandler) resolveOriginAndHost(c *gin.Context) (origin, host string) {
	host = strings.TrimSpace(c.GetHeader("X-Forwarded-Host"))
	if idx := strings.IndexByte(host, ','); idx >= 0 {
		host = strings.TrimSpace(host[:idx])
	}
	if host == "" {
		host = strings.TrimSpace(c.Request.Host)
	}
	if host == "" {
		host = strings.TrimSpace(h.PrimaryHost)
	}
	if host == "" {
		host = "localhost"
	}
	scheme := "https"
	if proto := strings.TrimSpace(c.GetHeader("X-Forwarded-Proto")); proto != "" {
		if idx := strings.IndexByte(proto, ','); idx >= 0 {
			proto = strings.TrimSpace(proto[:idx])
		}
		if strings.EqualFold(proto, "http") {
			scheme = "http"
		}
	} else if c.Request.TLS == nil && isLocalDiscoveryHost(host) {
		scheme = "http"
	}
	return scheme + "://" + host, host
}

func (h *ClientDiscoveryHandler) resolveBrand(c *gin.Context, origin string) *ClientDiscoveryBrand {
	defaultName := "urMail"
	if strings.TrimSpace(h.AppName) != "" {
		defaultName = strings.TrimSpace(h.AppName)
	}
	out := &ClientDiscoveryBrand{Name: defaultName}
	if h.Branding == nil {
		return out
	}
	pub, _, err := h.Branding.ResolvePublicBrand(c)
	if err != nil {
		return out
	}
	if strings.TrimSpace(pub.Name) != "" {
		out.Name = strings.TrimSpace(pub.Name)
	}
	if pub.LogoURL != nil {
		if logo := absoluteBrandURI(origin, *pub.LogoURL); logo != "" {
			out.LogoURL = logo
		}
	}
	if pub.PrimaryColor != nil {
		color := strings.TrimSpace(*pub.PrimaryColor)
		if discoveryAccentRe.MatchString(color) {
			out.Accent = color
		}
	}
	return out
}

func absoluteBrandURI(origin, raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if strings.HasPrefix(raw, "/") && !strings.HasPrefix(raw, "//") {
		return origin + raw
	}
	u, err := url.Parse(raw)
	if err != nil || !u.IsAbs() || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return ""
	}
	return u.String()
}

func stripPort(host string) string {
	if h, _, err := net.SplitHostPort(host); err == nil {
		return h
	}
	return host
}

func isLocalDiscoveryHost(host string) bool {
	h := strings.ToLower(stripPort(host))
	return h == "localhost" || h == "127.0.0.1" || h == "::1"
}

func discoveryETagMatches(headerVal, etag string) bool {
	for _, part := range strings.Split(headerVal, ",") {
		cand := strings.TrimSpace(part)
		cand = strings.TrimPrefix(cand, "W/")
		if cand == "*" || cand == etag {
			return true
		}
	}
	return false
}
