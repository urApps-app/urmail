package declarative

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/bushixiucai/urmail/internal/domain/dsl"
	"github.com/bushixiucai/urmail/internal/platform/ssrf"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/services/workspace/pluginapi"
)

const (
	httpSourceTimeout      = 5 * time.Second
	httpSourceMaxBodyBytes = 64 << 10 // 64 KiB
	httpSourceMaxRedirects = 2
	httpSourceDefaultTTL   = 60 * time.Second
	httpSourceDefaultLimit = 50
	httpSourceMaxLimit     = 100
	httpCacheMaxEntries    = 512
	httpBreakerThreshold   = 5
	httpBreakerCooldown    = 30 * time.Second
	httpSourceUserAgent    = "urMail-Declarative/1.0"
)

// queryHTTP 执行 DSL v1.1 的受控只读公开 HTTPS JSON 数据源。
// 安全防线：仅 GET、静态 https:// URL、query 表达式仅允许 state 作用域（防站内数据外泄）、
// SSRF 防护（复用 internal/platform/ssrf）、最多 2 次 HTTPS 重定向、64 KiB 响应上限、
// 每 (mailbox, app) 20 次/分钟限速、每主机短熔断与可选 TTL 缓存。
func (r *Runtime) queryHTTP(
	ctx context.Context,
	tenantID, mailboxID int64,
	appID string,
	rec plugin.PluginRecord,
	doc *document,
	src map[string]any,
	req QueryRequest,
) (*QueryResponse, error) {
	if err := r.checkHTTPRate(mailboxID, appID); err != nil {
		return nil, err
	}
	rawURL, _ := src["url"].(string)
	parsedURL, err := url.Parse(rawURL)
	if err != nil || strings.ToLower(parsedURL.Scheme) != "https" || parsedURL.Hostname() == "" || parsedURL.User != nil || parsedURL.Fragment != "" {
		return nil, newErr(http.StatusBadRequest, CodeInvalidParams)
	}
	host := strings.ToLower(parsedURL.Hostname())

	// 核对目标主机已被批准（或个人应用策略放行）。
	if len(rec.ApprovedHosts) > 0 && !slices.Contains(rec.ApprovedHosts, host) {
		return nil, newErr(http.StatusForbidden, CodeHTTPHostNotAllowed)
	}
	if r.HTTPPolicy != nil {
		if perr := r.HTTPPolicy.CheckDeclarativeHTTPHost(ctx, appID, host); perr != nil {
			return nil, newErr(http.StatusForbidden, CodeHTTPHostNotAllowed)
		}
	}

	state, serr := doc.mergeState(req.State)
	if serr != nil {
		return nil, serr
	}

	// 仅在 state 作用域内求值 query 参数（严禁传入 user / ctx / data）。
	now := r.now()
	stateScope := map[string]any{"state": state}
	if qMap, ok := src["query"].(map[string]any); ok && len(qMap) > 0 {
		qv := parsedURL.Query()
		keys := make([]string, 0, len(qMap))
		for k := range qMap {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			val, evalErr := evalHTTPQueryValue(qMap[k], stateScope, now)
			if evalErr != nil {
				return nil, evalErr
			}
			if val != "" {
				qv.Set(k, val)
			}
		}
		parsedURL.RawQuery = qv.Encode()
	}

	finalURL := parsedURL.String()
	extractPath, _ := src["extract"].(string)
	limit := httpSourceDefaultLimit
	if v, ok := src["limit"].(float64); ok && v >= 1 {
		limit = min(int(v), httpSourceMaxLimit)
	}
	if req.Limit > 0 && req.Limit < limit {
		limit = req.Limit
	}
	ttl := httpSourceDefaultTTL
	if v, ok := src["cache_ttl"].(float64); ok && v >= 0 {
		ttl = time.Duration(int(v)) * time.Second
	}

	cacheKey := appID + "\x00" + finalURL + "\x00" + extractPath + "\x00" + strconv.Itoa(limit)
	if !req.BypassCache && ttl > 0 {
		if cached, ok := r.httpCache.get(cacheKey, now); ok {
			return cached, nil
		}
	}

	if r.httpBreaker.isOpen(host, now) {
		return nil, newErr(http.StatusServiceUnavailable, CodeHTTPCircuitOpen)
	}

	body, statusCode, latency, ferr := r.fetchHTTPSJSON(ctx, finalURL, rec.ApprovedHosts, appID)
	r.auditHTTPFetch(ctx, tenantID, mailboxID, appID, host, statusCode, latency, ferr)
	if ferr != nil {
		r.httpBreaker.recordFailure(host, now)
		return nil, ferr
	}
	r.httpBreaker.recordSuccess(host)

	var decoded any
	if err := json.Unmarshal(body, &decoded); err != nil {
		return nil, newErr(http.StatusBadGateway, CodeHTTPInvalidJSON)
	}

	extracted := extractJSONPath(decoded, extractPath)
	resp := normalizeHTTPResult(extracted, limit)
	if ttl > 0 {
		r.httpCache.set(cacheKey, resp, now.Add(ttl))
	}
	return resp, nil
}

func (r *Runtime) checkHTTPRate(mailboxID int64, appID string) error {
	lim := r.Limits.withDefaults().HTTPPerMinute
	if !r.httpLimiter.allow(r.now(), mailboxID, appID, false, lim) {
		return &Error{Status: http.StatusTooManyRequests, Code: CodeRateLimited, RetryAfter: time.Minute}
	}
	return nil
}

func (r *Runtime) ssrfGuard() *ssrf.Guard {
	if r.SSRFGuard != nil {
		return r.SSRFGuard
	}
	return &ssrf.Guard{}
}

func (r *Runtime) httpClient() *http.Client {
	if r.HTTPClient != nil {
		return r.HTTPClient
	}
	return r.ssrfGuard().NewHTTPClient(httpSourceTimeout)
}

func (r *Runtime) fetchHTTPSJSON(ctx context.Context, startURL string, approvedHosts []string, appID string) ([]byte, int, time.Duration, error) {
	guard := r.ssrfGuard()
	client := r.httpClient()
	currentURL := startURL
	started := r.now()

	for hops := 0; hops <= httpSourceMaxRedirects; hops++ {
		if err := guard.ValidateURL(ctx, currentURL); err != nil {
			return nil, 0, r.now().Sub(started), newErr(http.StatusForbidden, CodeHTTPHostNotAllowed)
		}
		reqCtx, cancel := context.WithTimeout(ctx, httpSourceTimeout)
		httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, currentURL, nil)
		if err != nil {
			cancel()
			return nil, 0, r.now().Sub(started), newErr(http.StatusBadRequest, CodeInvalidParams)
		}
		httpReq.Header.Set("User-Agent", httpSourceUserAgent)
		httpReq.Header.Set("Accept", "application/json")

		resp, err := client.Do(httpReq)
		if err != nil {
			cancel()
			return nil, 0, r.now().Sub(started), newErr(http.StatusBadGateway, CodeHTTPUpstreamError)
		}

		// 处理最多 2 次 HTTPS 重定向（每次重新过 SSRF 校验）。
		if resp.StatusCode >= 300 && resp.StatusCode < 400 {
			loc := strings.TrimSpace(resp.Header.Get("Location"))
			_ = resp.Body.Close()
			cancel()
			if loc == "" || hops == httpSourceMaxRedirects {
				return nil, resp.StatusCode, r.now().Sub(started), newErr(http.StatusBadGateway, CodeHTTPUpstreamError)
			}
			base, _ := url.Parse(currentURL)
			next, perr := base.Parse(loc)
			if perr != nil || strings.ToLower(next.Scheme) != "https" || next.User != nil {
				return nil, resp.StatusCode, r.now().Sub(started), newErr(http.StatusForbidden, CodeHTTPHostNotAllowed)
			}
			// 重定向目标必须重新通过批准主机白名单 / 声明式 HTTP 主机策略，
			// 否则已批准应用可以被一个 302 带到任意外部主机。
			nextHost := strings.ToLower(next.Hostname())
			if len(approvedHosts) > 0 && !slices.Contains(approvedHosts, nextHost) {
				return nil, resp.StatusCode, r.now().Sub(started), newErr(http.StatusForbidden, CodeHTTPHostNotAllowed)
			}
			if r.HTTPPolicy != nil {
				if perr := r.HTTPPolicy.CheckDeclarativeHTTPHost(ctx, appID, nextHost); perr != nil {
					return nil, resp.StatusCode, r.now().Sub(started), newErr(http.StatusForbidden, CodeHTTPHostNotAllowed)
				}
			}
			currentURL = next.String()
			continue
		}

		raw, rerr := io.ReadAll(io.LimitReader(resp.Body, httpSourceMaxBodyBytes+1))
		_ = resp.Body.Close()
		cancel()
		latency := r.now().Sub(started)
		if rerr != nil {
			return nil, resp.StatusCode, latency, newErr(http.StatusBadGateway, CodeHTTPUpstreamError)
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, resp.StatusCode, latency, newErr(http.StatusBadGateway, CodeHTTPUpstreamError)
		}
		if len(raw) > httpSourceMaxBodyBytes {
			return nil, resp.StatusCode, latency, newErr(http.StatusBadGateway, CodeHTTPResponseTooLarge)
		}
		return raw, resp.StatusCode, latency, nil
	}
	return nil, 0, r.now().Sub(started), newErr(http.StatusBadGateway, CodeHTTPUpstreamError)
}

func (r *Runtime) auditHTTPFetch(ctx context.Context, tenantID, mailboxID int64, appID, host string, statusCode int, latency time.Duration, ferr error) {
	if r.Audit == nil {
		return
	}
	addr, _ := r.memberAddress(ctx, tenantID, mailboxID)
	action := "declarative.http.fetch"
	if ferr != nil {
		action = "declarative.http.fetch.failed"
	}
	detail, _ := json.Marshal(map[string]any{
		"host":        host,
		"status_code": statusCode,
		"latency_ms":  latency.Milliseconds(),
	})
	r.Audit.Record(context.WithoutCancel(ctx), pluginapi.AuditEvent{
		TenantID:   tenantID,
		ActingApp:  appID,
		OnBehalfOf: addr,
		ActorKind:  pluginapi.ActorMember,
		Principal:  pluginapi.PrincipalDelegated,
		Action:     action,
		Detail:     string(detail),
	})
}

func evalHTTPQueryValue(raw any, stateScope map[string]any, _ time.Time) (string, error) {
	if m, ok := raw.(map[string]any); ok {
		if expr, isStr := m["$expr"].(string); isStr {
			val, err := dsl.EvalExpr(expr, stateScope)
			if err != nil {
				return "", newErr(http.StatusBadRequest, CodeInvalidParams)
			}
			return scalarToQueryString(val), nil
		}
		return "", newErr(http.StatusBadRequest, CodeInvalidParams)
	}
	return scalarToQueryString(raw), nil
}

func scalarToQueryString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	default:
		return fmt.Sprint(x)
	}
}

func extractJSONPath(root any, path string) any {
	if path == "" || path == "." {
		return root
	}
	cur := root
	for _, seg := range strings.Split(path, ".") {
		m, ok := cur.(map[string]any)
		if !ok {
			return nil
		}
		cur = m[seg]
	}
	return cur
}

func normalizeHTTPResult(val any, limit int) *QueryResponse {
	switch x := val.(type) {
	case []any:
		truncated := false
		if len(x) > limit {
			x = x[:limit]
			truncated = true
		}
		items := make([]map[string]any, 0, len(x))
		for _, elem := range x {
			if m, ok := elem.(map[string]any); ok {
				items = append(items, m)
			} else {
				items = append(items, map[string]any{"value": elem})
			}
		}
		return &QueryResponse{Items: items, Count: len(items), Value: items, Truncated: truncated}
	case map[string]any:
		return &QueryResponse{Items: []map[string]any{x}, Count: 1, Value: x}
	case nil:
		return &QueryResponse{Items: []map[string]any{}, Count: 0, Value: nil}
	default:
		return &QueryResponse{Items: []map[string]any{}, Count: 1, Value: x}
	}
}

type httpCacheEntry struct {
	resp      *QueryResponse
	expiresAt time.Time
}

type httpResponseCache struct {
	mu      sync.Mutex
	entries map[string]httpCacheEntry
}

func (c *httpResponseCache) get(key string, now time.Time) (*QueryResponse, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		return nil, false
	}
	e, ok := c.entries[key]
	if !ok || now.After(e.expiresAt) {
		delete(c.entries, key)
		return nil, false
	}
	return e.resp, true
}

func (c *httpResponseCache) set(key string, resp *QueryResponse, expiresAt time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = map[string]httpCacheEntry{}
	}
	if len(c.entries) >= httpCacheMaxEntries {
		// 简单清空过期项；仍满则重置以保证 O(1) 内存上限。
		now := time.Now().UTC()
		for k, v := range c.entries {
			if now.After(v.expiresAt) {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= httpCacheMaxEntries {
			c.entries = map[string]httpCacheEntry{}
		}
	}
	c.entries[key] = httpCacheEntry{resp: resp, expiresAt: expiresAt}
}

type breakerState struct {
	failures  int
	openUntil time.Time
}

type hostCircuitBreaker struct {
	mu    sync.Mutex
	hosts map[string]breakerState
}

func (b *hostCircuitBreaker) isOpen(host string, now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	st, ok := b.hosts[host]
	return ok && now.Before(st.openUntil)
}

func (b *hostCircuitBreaker) recordFailure(host string, now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.hosts == nil {
		b.hosts = map[string]breakerState{}
	}
	st := b.hosts[host]
	st.failures++
	if st.failures >= httpBreakerThreshold {
		st.openUntil = now.Add(httpBreakerCooldown)
		st.failures = 0
	}
	b.hosts[host] = st
}

func (b *hostCircuitBreaker) recordSuccess(host string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.hosts != nil {
		delete(b.hosts, host)
	}
}
