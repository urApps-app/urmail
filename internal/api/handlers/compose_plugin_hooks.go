package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/mail"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/db/isolation"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/platform/breaker"
	"github.com/bushixiucai/urmail/internal/platform/hookapproval"
)

const (
	composeBeforeSendStage     = "mail.compose.before_send@1"
	maxComposeHookBodySample   = 64 << 10
	maxComposeHookResponseSize = 1 << 20
)

// PluginHookInvoker invokes a plugin hook pipeline stage on urmail-plugin-host.
type PluginHookInvoker interface {
	InvokeHook(ctx context.Context, stage string, req plugingo.HookRequest) (plugingo.HookPipelineResponse, error)
}

// HTTPPluginHookInvoker calls urmail-plugin-host's /_internal/hooks/{stage} endpoint.
type HTTPPluginHookInvoker struct {
	PluginHostBaseURL string
	InternalSecret    string
	HTTPClient        *http.Client
	// Guard is the circuit breaker and fail-closed policy cache for the host.
	// A nil Guard lazily builds a default one.
	Guard *breaker.HostGuard

	guardOnce sync.Once
	guard     *breaker.HostGuard
}

func (c *HTTPPluginHookInvoker) hostGuard() *breaker.HostGuard {
	if c == nil {
		return nil
	}
	c.guardOnce.Do(func() {
		if c.Guard != nil {
			c.guard = c.Guard
			return
		}
		c.guard = breaker.NewHostGuard(breaker.Config{})
	})
	return c.guard
}

// FailClosed reports whether the plugin host or out-of-band stage policy last
// said stage has an approved security_critical fail-closed hook. Unknown stages
// default to fail-open.
func (c *HTTPPluginHookInvoker) FailClosed(stage string) bool {
	return c.hostGuard().FailClosed(stage)
}

// stageFailClosedReporter is implemented by invokers that can tell whether a
// stage must fail closed when the plugin host cannot be reached.
type stageFailClosedReporter interface {
	FailClosed(stage string) bool
}

// NewHTTPPluginHookInvoker returns nil when baseURL is empty so unconfigured environments skip network calls.
func NewHTTPPluginHookInvoker(baseURL, secret string) PluginHookInvoker {
	trimmed := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if trimmed == "" {
		return nil
	}
	return &HTTPPluginHookInvoker{
		PluginHostBaseURL: trimmed,
		InternalSecret:    strings.TrimSpace(secret),
		HTTPClient:        &http.Client{Timeout: 3500 * time.Millisecond},
	}
}

// StagePolicySource reads, out-of-band from the plugin host, the stages that
// must fail closed when the host is unreachable.
type StagePolicySource interface {
	FailClosedStages(ctx context.Context) ([]string, error)
}

// PGStagePolicySource reads the fail-closed stages from PostgreSQL: the stages
// of enabled plugins' enabled, administrator-approved, security_critical hooks
// whose fail_policy is fail-closed. The SQL is shared with the plugin host
// (internal/platform/hookapproval) so the core and the host agree.
type PGStagePolicySource struct {
	Pool *db.Pool
}

// FailClosedStages implements StagePolicySource.
func (s *PGStagePolicySource) FailClosedStages(ctx context.Context) ([]string, error) {
	if s == nil || s.Pool == nil || s.Pool.Pool == nil {
		return nil, errors.New("stage policy source: no database pool")
	}
	pctx := isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform})
	rows, err := s.Pool.Query(pctx, hookapproval.FailClosedStagesSQL)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	stages := []string{}
	for rows.Next() {
		var stage string
		if err := rows.Scan(&stage); err != nil {
			return nil, err
		}
		stages = append(stages, stage)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return stages, nil
}

// StartStagePolicyRefresh loads the stage policy from src now and then every
// 60s until ctx ends, so the core fails closed on protected stages from the
// first request after start-up (before any hook call ever succeeded) and keeps
// doing so while the plugin host is down. A source failure keeps the last
// snapshot; with none ever loaded unknown stages stay fail-open and a Warn is
// logged. It is a no-op for invokers that are not an *HTTPPluginHookInvoker.
func StartStagePolicyRefresh(ctx context.Context, inv PluginHookInvoker, src StagePolicySource) {
	c, ok := inv.(*HTTPPluginHookInvoker)
	if !ok || c == nil || src == nil {
		return
	}
	// Load the first snapshot synchronously so requests are never served
	// while the stage policy is unknown; the refresher keeps it current.
	_ = breaker.RefreshStagePolicy(ctx, c.hostGuard().Policy, src.FailClosedStages)
	go breaker.RunStagePolicyRefresher(ctx, c.hostGuard().Policy, src.FailClosedStages, breaker.DefaultStagePolicyRefreshInterval, nil)
}

func (c *HTTPPluginHookInvoker) httpClient() *http.Client {
	if c != nil && c.HTTPClient != nil {
		return c.HTTPClient
	}
	return &http.Client{Timeout: 3500 * time.Millisecond}
}

// InvokeHook sends POST <baseURL>/_internal/hooks/{stage} with internal secret headers.
func (c *HTTPPluginHookInvoker) InvokeHook(ctx context.Context, stage string, req plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
	var out plugingo.HookPipelineResponse
	if c == nil || strings.TrimSpace(c.PluginHostBaseURL) == "" {
		return out, fmt.Errorf("plugin hook invoker is not configured")
	}
	if req.Stage == "" {
		req.Stage = stage
	}
	payload, err := json.Marshal(req)
	if err != nil {
		return out, err
	}
	guard := c.hostGuard()
	// Breakers are per stage so one stage's failures never shut the others out.
	brk := guard.BreakerFor(stage)
	if !brk.Allow() {
		return out, breaker.ErrOpen
	}
	targetURL := strings.TrimRight(strings.TrimSpace(c.PluginHostBaseURL), "/") + "/_internal/hooks/" + url.PathEscape(stage)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(payload))
	if err != nil {
		brk.Forget()
		return out, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	if c.InternalSecret != "" {
		httpReq.Header.Set("X-Internal-Secret", c.InternalSecret)
		httpReq.Header.Set("X-Urmail-Internal-Secret", c.InternalSecret)
	}
	resp, err := c.httpClient().Do(httpReq) //nolint:gosec // G704: targetURL is operator-configured PluginHostBaseURL.
	if err != nil {
		brk.ReportError(err)
		return out, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// Only 5xx counts against the host; a 4xx must not trip the breaker.
		brk.ReportStatus(resp.StatusCode)
		return out, fmt.Errorf("plugin hook %s returned status %d", stage, resp.StatusCode)
	}
	rawResp, err := io.ReadAll(io.LimitReader(resp.Body, maxComposeHookResponseSize))
	if err != nil {
		brk.ReportError(err)
		return out, err
	}
	var parsed policyHostResponse
	if err := json.Unmarshal(rawResp, &parsed); err != nil {
		brk.Failure()
		return out, err
	}
	brk.Success()
	guard.Learn(stage, parsed.FailClosedFlag)
	return parsed.HookPipelineResponse, nil
}

// evaluateComposeBeforeSend runs mail.compose.before_send@1 before SMTP submission.
// reject/defer verdicts abort the send with 400 COMPOSE_HOOK_REJECTED. When the
// plugin host fails (transport error, non-2xx, bad response or open circuit
// breaker) the send fails open unless the host last reported that this stage
// has an approved security_critical fail-closed hook, in which case the send is
// refused with 503 COMPOSE_HOOK_REJECTED so nothing slips past the missing check.
func (h *MailboxNativeHandler) evaluateComposeBeforeSend(c *gin.Context, session mailbox.Session, out *mailbox.Outgoing) bool {
	return runComposeCheck(c, h.HookInvoker, session, c.ClientIP(), out, true)
}

func runComposeCheck(c *gin.Context, inv PluginHookInvoker, session mailbox.Session, clientIP string, out *mailbox.Outgoing, apply bool) bool {
	status, reason := CheckCompose(c.Request.Context(), inv, session, clientIP, out, apply)
	if status == 0 {
		return true
	}
	body := gin.H{"code": "COMPOSE_HOOK_REJECTED", "message": "error.COMPOSE_HOOK_REJECTED"}
	if reason != "" {
		body["reason"] = reason
	}
	c.JSON(status, gin.H{"error": body})
	return false
}

// CheckCompose is shared by synchronous submissions, scheduling previews and
// workers. Only the final check can change the bytes about to be frozen.
func CheckCompose(ctx context.Context, inv PluginHookInvoker, session mailbox.Session, clientIP string, out *mailbox.Outgoing, apply bool) (int, string) {
	if inv == nil || out == nil {
		return 0, ""
	}

	// Sender profiles format the From header as a display name and address.
	// Match domain-scoped hooks against the mailbox, never the trailing ">".
	domain := ""
	if sender, err := mail.ParseAddress(out.From); err == nil {
		domain = domainFromEmail(sender.Address)
	}
	if domain == "" {
		domain = domainFromEmail(session.Address)
	}

	recipients := make([]string, 0, len(out.To)+len(out.Cc)+len(out.Bcc))
	recipients = append(recipients, out.To...)
	recipients = append(recipients, out.Cc...)
	recipients = append(recipients, out.Bcc...)

	headers := [][2]string{
		{"From", out.From},
		{"Subject", out.Subject},
	}
	if strings.TrimSpace(out.InReplyTo) != "" {
		headers = append(headers, [2]string{"In-Reply-To", out.InReplyTo})
	}

	bodySample := out.Text
	if bodySample == "" {
		bodySample = out.HTML
	}
	if len(bodySample) > maxComposeHookBodySample {
		bodySample = bodySample[:maxComposeHookBodySample]
	}

	hookReq := plugingo.HookRequest{
		Stage:        composeBeforeSendStage,
		Domain:       domain,
		EnvelopeFrom: out.From,
		Recipients:   recipients,
		ClientAddr:   clientIP,
		SASLUser:     session.Address,
		Headers:      headers,
		BodySample:   bodySample,
		Metadata: map[string]any{
			"tenant_id":        session.TenantID,
			"mailbox_id":       session.MailboxID,
			"subject":          out.Subject,
			"has_attachments":  len(out.Attachments) > 0,
			"attachment_count": len(out.Attachments),
		},
	}

	hookCtx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()

	verdict, err := inv.InvokeHook(hookCtx, composeBeforeSendStage, hookReq)
	if err != nil {
		if fc, ok := inv.(stageFailClosedReporter); ok && fc.FailClosed(composeBeforeSendStage) {
			return http.StatusServiceUnavailable, "plugin host unavailable"
		}
		return 0, ""
	}
	action := strings.ToLower(strings.TrimSpace(verdict.Action))
	if action == "reject" || action == "defer" {
		return http.StatusBadRequest, strings.TrimSpace(verdict.Reason)
	}
	if apply {
		applyComposeHookHeaders(out, verdict.AddHeaders, verdict.SetHeaders)
	}
	return 0, ""
}

func applyComposeHookHeaders(out *mailbox.Outgoing, addHeaders, setHeaders [][2]string) {
	if out == nil {
		return
	}
	sanitizeKey := func(k string) string {
		k = strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(k, "\r", ""), "\n", ""))
		if k == "" || strings.ContainsAny(k, ":\x00") {
			return ""
		}
		lower := strings.ToLower(k)
		if strings.HasPrefix(lower, "arc-") || strings.HasPrefix(lower, "x-urmail-") {
			return ""
		}
		switch lower {
		case "date", "from", "sender", "to", "cc", "bcc", "subject", "message-id",
			"in-reply-to", "references", "mime-version", "content-type",
			"content-transfer-encoding", "reply-to", "return-path",
			"dkim-signature", "authentication-results", "received":
			return ""
		}
		return k
	}
	sanitizeVal := func(v string) string {
		return strings.ReplaceAll(strings.ReplaceAll(v, "\r", ""), "\n", "")
	}

	for _, kv := range addHeaders {
		k := sanitizeKey(kv[0])
		if k == "" {
			continue
		}
		out.ExtraHeaders = append(out.ExtraHeaders, [2]string{k, sanitizeVal(kv[1])})
	}
	for _, kv := range setHeaders {
		k := sanitizeKey(kv[0])
		if k == "" {
			continue
		}
		v := sanitizeVal(kv[1])
		replaced := false
		for i := range out.ExtraHeaders {
			if strings.EqualFold(out.ExtraHeaders[i][0], k) {
				out.ExtraHeaders[i][1] = v
				replaced = true
			}
		}
		if !replaced {
			out.ExtraHeaders = append(out.ExtraHeaders, [2]string{k, v})
		}
	}
}
