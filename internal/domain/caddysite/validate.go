// Package caddysite contains pure-domain validation rules for Caddy custom
// sites, routes, controlled directives, and Cloudflare proxy eligibility.
package caddysite

import (
	"errors"
	"net"
	"net/url"
	"path"
	"regexp"
	"strings"

	"github.com/bushixiucai/urmail/internal/dnsprovider"
)

// SitesRoot is the read-only container mount point for custom static sites.
const SitesRoot = "/srv/urmail/sites"

var (
	siteKeyPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)
	fqdnPattern    = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)
)

// BlockedLoopbackPorts lists urMail internal service ports that must never be
// exposed through custom reverse_proxy rules.
var BlockedLoopbackPorts = map[string]struct{}{
	"25":    {},
	"110":   {},
	"143":   {},
	"465":   {},
	"587":   {},
	"993":   {},
	"995":   {},
	"3000":  {},
	"4190":  {},
	"5432":  {},
	"8080":  {},
	"8081":  {},
	"9090":  {},
	"9091":  {},
	"9093":  {},
	"9100":  {},
	"11334": {},
	"11339": {},
	"12301": {},
	"12303": {},
	"18082": {},
}

// SiteRoute models an ordered path override rule inside a custom site.
type SiteRoute struct {
	PathPattern string `json:"path_pattern"`
	StripPrefix bool   `json:"strip_prefix"`
	RouteType   string `json:"route_type"` // reverse_proxy | static | redirect
	Target      string `json:"target"`
}

// ValidateSiteKey checks that siteKey is a safe single-directory slug.
func ValidateSiteKey(key string) error {
	if !siteKeyPattern.MatchString(key) {
		return errors.New("CADDY_SITE_KEY_INVALID")
	}
	return nil
}

// NormalizeFQDN normalizes a domain name to lowercase without trailing dot.
func NormalizeFQDN(raw string) string {
	return strings.ToLower(strings.TrimSuffix(strings.TrimSpace(raw), "."))
}

// ValidateFQDN checks basic DNS hostname syntax. The raw value must equal its
// normalization up to case and one trailing dot: leading/trailing whitespace,
// doubled dots or any Caddyfile-significant characters are refused so the
// raw value can always be rendered verbatim.
func ValidateFQDN(raw string) error {
	fqdn := NormalizeFQDN(raw)
	if len(fqdn) > 253 || !fqdnPattern.MatchString(fqdn) {
		return errors.New("CADDY_SITE_DOMAIN_INVALID")
	}
	if raw != fqdn && strings.ToLower(strings.TrimSuffix(raw, ".")) != fqdn {
		return errors.New("CADDY_SITE_DOMAIN_INVALID")
	}
	if strings.ContainsAny(raw, " \t\r\n\\{}\"'") {
		return errors.New("CADDY_SITE_DOMAIN_INVALID")
	}
	return nil
}

// ValidateDomainAndAliases validates the primary domain and optional aliases against
// reserved panel/webmail/brand hostnames. It returns whether the primary domain
// matches a TransportOnly mail root domain (allowed, auto-preserves MTA-STS/ACME).
func ValidateDomainAndAliases(
	domain string,
	aliases []string,
	reservedWebHosts []string,
	transportOnlyDomains []string,
) (isMailRoot bool, err error) {
	primary := NormalizeFQDN(domain)
	if err := ValidateFQDN(primary); err != nil {
		return false, err
	}

	reserved := make(map[string]struct{}, len(reservedWebHosts))
	for _, h := range reservedWebHosts {
		if nh := NormalizeFQDN(h); nh != "" {
			reserved[nh] = struct{}{}
		}
	}
	transport := make(map[string]struct{}, len(transportOnlyDomains))
	for _, d := range transportOnlyDomains {
		if nd := NormalizeFQDN(d); nd != "" {
			transport[nd] = struct{}{}
		}
	}

	if _, bad := reserved[primary]; bad {
		return false, errors.New("CADDY_SITE_DOMAIN_CONFLICTS_WITH_URMAIL")
	}
	_, isMailRoot = transport[primary]

	seen := map[string]struct{}{primary: {}}
	for _, rawAlias := range aliases {
		alias := NormalizeFQDN(rawAlias)
		if alias == "" {
			continue
		}
		if err := ValidateFQDN(alias); err != nil {
			return false, err
		}
		if _, dup := seen[alias]; dup {
			return false, errors.New("CADDY_SITE_ALIAS_DUPLICATE")
		}
		if _, bad := reserved[alias]; bad {
			return false, errors.New("CADDY_SITE_DOMAIN_CONFLICTS_WITH_URMAIL")
		}
		if _, isTransport := transport[alias]; isTransport {
			return false, errors.New("CADDY_SITE_ALIAS_CONFLICTS_WITH_MAIL_DOMAIN")
		}
		seen[alias] = struct{}{}
	}
	return isMailRoot, nil
}

// ValidateUpstreamURL validates a reverse_proxy upstream target, blocking unix
// sockets and urMail internal loopback ports.
func ValidateUpstreamURL(raw string) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return errors.New("CADDY_SITE_UPSTREAM_REQUIRED")
	}
	lower := strings.ToLower(trimmed)
	if hasForbiddenUpstreamNetworkPrefix(lower) {
		return errors.New("CADDY_SITE_UPSTREAM_FORBIDDEN")
	}
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("CADDY_SITE_UPSTREAM_INVALID")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("CADDY_SITE_UPSTREAM_INVALID")
	}
	host := strings.ToLower(u.Hostname())
	if host == "" {
		return errors.New("CADDY_SITE_UPSTREAM_INVALID")
	}
	port := u.Port()
	if port == "" {
		if u.Scheme == "https" {
			port = "443"
		} else {
			port = "80"
		}
	}
	if isLoopbackOrWildcardHost(host) {
		if _, blocked := BlockedLoopbackPorts[port]; blocked {
			return errors.New("CADDY_SITE_UPSTREAM_INTERNAL_PORT_FORBIDDEN")
		}
	}
	return nil
}

func hasForbiddenUpstreamNetworkPrefix(lower string) bool {
	if strings.Contains(lower, "unix:") {
		return true
	}
	for _, prefix := range []string{
		"unix/", "unix+",
		"unixgram/", "unixgram+",
		"unixpacket/", "unixpacket+",
		"fd/", "fd+", "fdgram/", "fdgram+",
		"udp/", "udp4/", "udp6/", "udp+", "udp4+", "udp6+",
		"ip/", "ip4/", "ip6/",
		"srv://", "srv+",
	} {
		if strings.HasPrefix(lower, prefix) {
			return true
		}
	}
	return false
}

func isLoopbackOrWildcardHost(host string) bool {
	// Normalize case and trailing dots first: "localhost." and "0.0.0.0.."
	// resolve to the same loopback destinations and must not bypass the
	// literal-host guard.
	h := strings.ToLower(strings.TrimRight(host, "."))
	if h == "localhost" || h == "0.0.0.0" || h == "::" || h == "::1" {
		return true
	}
	if strings.HasSuffix(h, ".localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && (ip.IsLoopback() || ip.IsUnspecified())
}

// ValidateRoute validates a per-site ordered path override rule.
func ValidateRoute(r SiteRoute, _ string) error {
	p := strings.TrimSpace(r.PathPattern)
	if !strings.HasPrefix(p, "/") || strings.ContainsAny(p, " \t\r\n{}") {
		return errors.New("CADDY_SITE_ROUTE_PATH_INVALID")
	}
	if strings.HasPrefix(strings.ToLower(p), "/.well-known") {
		return errors.New("CADDY_SITE_ROUTE_WELLKNOWN_RESERVED")
	}
	switch r.RouteType {
	case "reverse_proxy":
		return ValidateUpstreamURL(r.Target)
	case "static":
		rel := strings.TrimSpace(r.Target)
		if rel == "" || rel == "." {
			return nil
		}
		if strings.HasPrefix(rel, "/") || strings.Contains(rel, "..") || strings.ContainsAny(rel, "\\\r\n{}") {
			return errors.New("CADDY_SITE_ROUTE_STATIC_TARGET_INVALID")
		}
		cleaned := path.Clean(rel)
		if cleaned == ".." || strings.HasPrefix(cleaned, "../") {
			return errors.New("CADDY_SITE_ROUTE_STATIC_TARGET_INVALID")
		}
		return nil
	case "redirect":
		target := strings.TrimSpace(r.Target)
		if target == "" || strings.ContainsAny(target, " \t\r\n{}") {
			return errors.New("CADDY_SITE_ROUTE_REDIRECT_INVALID")
		}
		if strings.HasPrefix(target, "/") {
			return nil
		}
		u, err := url.Parse(target)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return errors.New("CADDY_SITE_ROUTE_REDIRECT_INVALID")
		}
		return nil
	default:
		return errors.New("CADDY_SITE_ROUTE_TYPE_INVALID")
	}
}

// ValidateCustomDirectives enforces controlled in-block Caddyfile directive rules:
// - Balanced braces (cannot escape current site block)
// - No import, admin, log file output, or unix-socket fastcgi
// - No root escaping /srv/urmail/sites/<siteKey>
// - No reverse_proxy targeting blocked internal ports or unix/ sockets
func ValidateCustomDirectives(raw string, siteKey string) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	if len(trimmed) > 16384 {
		return errors.New("CADDY_SITE_DIRECTIVES_TOO_LARGE")
	}

	var blockStack []string
	lines := strings.Split(trimmed, "\n")
	allowedSiteRoot := path.Join(SitesRoot, siteKey)

	for _, line := range lines {
		tokens, err := scanCaddyLine(line)
		if err != nil {
			return err
		}
		if len(tokens) == 0 {
			continue
		}

		// Handle standalone closing brace at start of line before evaluating
		// directives. Reject any extra tokens on a closing-brace line, bare
		// opening braces, heredoc markers (<<MARKER), or tokens after `{` so
		// blocks/subdirectives cannot be smuggled or escaped across lines.
		if tokens[0] == "}" {
			if len(blockStack) == 0 {
				return errors.New("CADDY_SITE_DIRECTIVES_BRACE_ESCAPE")
			}
			if len(tokens) != 1 {
				return errors.New("CADDY_SITE_DIRECTIVES_FORBIDDEN")
			}
			blockStack = blockStack[:len(blockStack)-1]
			continue
		}
		if tokens[0] == "{" || tokens[0] == "" {
			return errors.New("CADDY_SITE_DIRECTIVES_FORBIDDEN")
		}

		opensBlock := false
		for i, tok := range tokens {
			if strings.HasPrefix(tok, "<<") {
				return errors.New("CADDY_SITE_DIRECTIVES_FORBIDDEN")
			}
			switch tok {
			case "}":
				if len(blockStack) == 0 {
					return errors.New("CADDY_SITE_DIRECTIVES_BRACE_ESCAPE")
				}
				return errors.New("CADDY_SITE_DIRECTIVES_FORBIDDEN")
			case "{":
				if i == 0 || i != len(tokens)-1 {
					return errors.New("CADDY_SITE_DIRECTIVES_FORBIDDEN")
				}
				opensBlock = true
			}
		}

		dir := strings.ToLower(tokens[0])
		args := tokens[1:]
		if opensBlock {
			args = args[:len(args)-1]
		}

		if len(blockStack) > 0 && isProxyDirective(blockStack[len(blockStack)-1]) {
			switch dir {
			case "to":
				if err := validateDirectiveReverseProxy(args, false); err != nil {
					return err
				}
			case "dynamic":
				return errors.New("CADDY_SITE_UPSTREAM_FORBIDDEN")
			}
		}

		switch dir {
		case "import", "admin":
			return errors.New("CADDY_SITE_DIRECTIVES_FORBIDDEN")
		case "log":
			return errors.New("CADDY_SITE_DIRECTIVES_FORBIDDEN")
		case "php_fastcgi":
			if err := validateDirectiveReverseProxy(args, true); err != nil {
				return err
			}
		case "root":
			if err := validateDirectiveRoot(args, allowedSiteRoot); err != nil {
				return err
			}
		case "reverse_proxy":
			if err := validateDirectiveReverseProxy(args, true); err != nil {
				return err
			}
		case "forward_auth":
			// forward_auth dials the same upstream class as reverse_proxy and
			// must pass the identical checks (unix sockets, loopback ports).
			if err := validateDirectiveReverseProxy(args, true); err != nil {
				return err
			}
		case "tls":
			// Certificates are managed by the core; a site-level tls directive
			// could load arbitrary key material.
			return errors.New("CADDY_SITE_DIRECTIVES_FORBIDDEN")
		}

		if opensBlock {
			blockStack = append(blockStack, dir)
		}
	}

	if len(blockStack) != 0 {
		return errors.New("CADDY_SITE_DIRECTIVES_UNBALANCED_BRACES")
	}
	return nil
}

func isProxyDirective(dir string) bool {
	switch dir {
	case "reverse_proxy", "php_fastcgi", "forward_auth":
		return true
	default:
		return false
	}
}

// scanCaddyLine strips comments and tokenizes a single Caddyfile line while
// rejecting line-continuation backslashes and unclosed quotes/backticks that
// could smuggle directives or braces across lines.
func scanCaddyLine(line string) ([]string, error) {
	raw := strings.TrimRight(line, "\r")
	var tokens []string
	var cur strings.Builder
	inQuote, inBacktick := false, false
	escaped := false
	tokenStarted := false
	flush := func() {
		if tokenStarted {
			tokens = append(tokens, cur.String())
			cur.Reset()
			tokenStarted = false
		}
	}
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if escaped {
			cur.WriteByte(ch)
			tokenStarted = true
			escaped = false
			continue
		}
		if ch == '\\' && !inBacktick {
			if inQuote {
				escaped = true
				tokenStarted = true
				continue
			}
			// A backslash followed only by optional whitespace at end-of-line is
			// Caddyfile line continuation, which would defeat per-line scanning.
			if strings.TrimSpace(raw[i+1:]) == "" {
				return nil, errors.New("CADDY_SITE_DIRECTIVES_FORBIDDEN")
			}
			escaped = true
			tokenStarted = true
			continue
		}
		if ch == '"' && !inBacktick {
			inQuote = !inQuote
			tokenStarted = true
			continue
		}
		if ch == '`' && !inQuote {
			inBacktick = !inBacktick
			tokenStarted = true
			continue
		}
		// In Caddy's lexer, `#` only starts a comment at the start of a token
		// (start of line or immediately following whitespace), never mid-token.
		if !inQuote && !inBacktick && !tokenStarted && ch == '#' {
			break
		}
		if !inQuote && !inBacktick && (ch == ' ' || ch == '\t') {
			flush()
			continue
		}
		cur.WriteByte(ch)
		tokenStarted = true
	}
	if escaped || inQuote || inBacktick {
		return nil, errors.New("CADDY_SITE_DIRECTIVES_FORBIDDEN")
	}
	flush()
	return tokens, nil
}

func validateDirectiveRoot(args []string, allowedSiteRoot string) error {
	for _, arg := range args {
		if arg == "{" || arg == "}" || strings.HasPrefix(arg, "@") || arg == "*" {
			continue
		}
		cleaned := path.Clean(arg)
		if cleaned != allowedSiteRoot && !strings.HasPrefix(cleaned, allowedSiteRoot+"/") {
			return errors.New("CADDY_SITE_DIRECTIVES_ROOT_OUT_OF_SCOPE")
		}
	}
	return nil
}

func validateDirectiveReverseProxy(args []string, allowMatcher bool) error {
	for idx, arg := range args {
		if arg == "{" || arg == "}" {
			continue
		}
		if allowMatcher && idx == 0 && (strings.HasPrefix(arg, "@") || arg == "*" || strings.HasPrefix(arg, "/")) {
			continue
		}
		lower := strings.ToLower(arg)
		if hasForbiddenUpstreamNetworkPrefix(lower) {
			return errors.New("CADDY_SITE_UPSTREAM_FORBIDDEN")
		}
		candidate := arg
		hasScheme := strings.Contains(candidate, "://")
		if !hasScheme {
			if slash := strings.IndexByte(candidate, '/'); slash >= 0 {
				network := strings.ToLower(candidate[:slash])
				addr := candidate[slash+1:]
				switch network {
				case "tcp", "tcp4", "tcp6", "tcp+h2c", "tcp4+h2c", "tcp6+h2c":
					candidate = "http://" + addr
				default:
					return errors.New("CADDY_SITE_UPSTREAM_FORBIDDEN")
				}
			} else {
				candidate = "http://" + candidate
			}
		}
		u, err := url.Parse(candidate)
		if err != nil {
			// An argument the URL parser cannot understand could still be a
			// valid Caddy dial address; fail closed instead of skipping it.
			return errors.New("CADDY_SITE_UPSTREAM_INVALID")
		}
		if hasScheme {
			switch strings.ToLower(u.Scheme) {
			case "http", "https", "h2c":
			default:
				return errors.New("CADDY_SITE_UPSTREAM_FORBIDDEN")
			}
		}
		if u.Host == "" {
			return errors.New("CADDY_SITE_UPSTREAM_INVALID")
		}
		host := strings.ToLower(u.Hostname())
		if host == "" {
			return errors.New("CADDY_SITE_UPSTREAM_INVALID")
		}
		port := u.Port()
		if port == "" {
			if strings.EqualFold(u.Scheme, "https") {
				port = "443"
			} else {
				port = "80"
			}
		}
		if isLoopbackOrWildcardHost(host) {
			if _, blocked := BlockedLoopbackPorts[port]; blocked {
				return errors.New("CADDY_SITE_UPSTREAM_INTERNAL_PORT_FORBIDDEN")
			}
		}
	}
	return nil
}

// ValidateCloudflareProxyAllowed checks whether Cloudflare orange-cloud proxy may
// be enabled for a website domain. All mail-related hosts and MX targets are
// strictly prohibited from enabling proxy.
func ValidateCloudflareProxyAllowed(domain string, mailHosts []string, mxTargets []string) error {
	clean := NormalizeFQDN(domain)
	allMail := make([]string, 0, len(mailHosts)+len(mxTargets))
	allMail = append(allMail, mailHosts...)
	allMail = append(allMail, mxTargets...)
	if dnsprovider.IsMailRelatedHost(clean, allMail) {
		return errors.New("CADDY_SITE_MAIL_HOST_PROXY_FORBIDDEN")
	}
	return nil
}
