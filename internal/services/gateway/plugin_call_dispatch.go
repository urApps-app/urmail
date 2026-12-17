package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/plugincallctx"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/problem"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

const (
	// maxPluginCallRequestBytes 与 pluginhost 的 host_call 请求上限一致。
	maxPluginCallRequestBytes = 8 * 1024 * 1024
	// maxPluginCallResponseBytes 是序列化响应的上限（含信封）。
	maxPluginCallResponseBytes = 8 * 1024 * 1024
	maxPluginCallRequestIDLen  = 128

	capJobs   = "core:jobs@1"
	capBroker = "core:broker@1"
)

// PluginCallAccess 复核应用对邮箱的启用状态与成员委托 scope（*plugin.PGWorkspaceAccessStore 实现）。
type PluginCallAccess interface {
	IsEnabled(ctx context.Context, kind, id string, tenantID, mailboxID int64) (bool, error)
	HasDelegatedScopes(ctx context.Context, tenantID, mailboxID int64, pluginID string, requiredScopes []string) (bool, error)
}

// pluginCallRequest 是 POST /api/plugin/v1/call 的请求体。
type pluginCallRequest struct {
	Capability string          `json:"capability"`
	Op         string          `json:"op"`
	RequestID  string          `json:"request_id,omitempty"`
	MailboxID  int64           `json:"mailbox_id,omitempty"`
	Payload    json.RawMessage `json:"payload,omitempty"`
}

type pluginCallErrorBody struct {
	Code       string `json:"code"`
	MessageKey string `json:"message_key,omitempty"`
	Message    string `json:"message,omitempty"`
}

// pluginCallResponse 是响应信封（与 host_call 响应对齐）。
type pluginCallResponse struct {
	OK        bool                 `json:"ok"`
	Data      json.RawMessage      `json:"data,omitempty"`
	Error     *pluginCallErrorBody `json:"error,omitempty"`
	RequestID string               `json:"request_id,omitempty"`
}

func pluginCallErr(code, messageKey, message string) *PluginCallError {
	return &PluginCallError{Code: code, MessageKey: messageKey, Message: message}
}

func pluginCallForbidden(reason string) *PluginCallError {
	return pluginCallErr(PluginCallCodeForbidden, "plugin.call.forbidden", reason)
}

func pluginCallInvalid(msg string) *PluginCallError {
	return pluginCallErr(PluginCallCodeInvalidRequest, "plugin.call.invalid_request", msg)
}

func validPluginCallToken(s string) bool {
	return s != "" && len(s) <= 128 && utf8.ValidString(s) && !strings.ContainsAny(s, " \t\r\n\x00")
}

func validPluginCallRequestID(s string) bool {
	if len(s) > maxPluginCallRequestIDLen || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func (h *pluginHostHandler) callAccess() PluginCallAccess {
	if h.deps.CallAccess != nil {
		return h.deps.CallAccess
	}
	if h.deps.Notifications != nil && h.deps.Notifications.Access != nil {
		return h.deps.Notifications.Access
	}
	return nil
}

func writePluginCallError(c *gin.Context, requestID string, e *PluginCallError) {
	c.Header("Cache-Control", "no-store")
	c.JSON(e.HTTPStatus(), pluginCallResponse{
		Error:     &pluginCallErrorBody{Code: e.Code, MessageKey: e.MessageKey, Message: e.Message},
		RequestID: requestID,
	})
}

// dispatchPluginCall 实现 POST /api/plugin/v1/call。
// 判定顺序：请求合法性 → 调用上下文验签 → 宿主能力批准 → 同步钩子整体禁止 → 处理器存在 →
// op 存在 → 同步钩子写 op 禁止 / 写 op 必带 request_id → 主体判定 → scope 检查 → 调用 → 响应上限。
func (h *pluginHostHandler) dispatchPluginCall(c *gin.Context) {
	ident, ok := pluginIdentityFromContext(c)
	if !ok {
		problem.Write(c, problem.Unauthorized("INVALID_PLUGIN_TOKEN", "Unauthorized", "invalid or expired plugin token"))
		return
	}
	ctx := c.Request.Context()

	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, maxPluginCallRequestBytes))
	if err != nil {
		writePluginCallError(c, "", pluginCallInvalid("request body unreadable or too large"))
		return
	}
	var req pluginCallRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writePluginCallError(c, "", pluginCallInvalid("invalid request JSON"))
		return
	}
	fail := func(e *PluginCallError) { writePluginCallError(c, req.RequestID, e) }
	if !validPluginCallToken(req.Capability) {
		fail(pluginCallInvalid("capability is required"))
		return
	}
	if !validPluginCallToken(req.Op) {
		fail(pluginCallInvalid("op is required"))
		return
	}
	if !validPluginCallRequestID(req.RequestID) {
		fail(pluginCallInvalid("request_id is invalid"))
		return
	}
	if req.MailboxID < 0 {
		fail(pluginCallInvalid("mailbox_id is invalid"))
		return
	}

	// 核心签名的调用上下文：存在则必须验签通过，且绑定本插件与本请求体；失败一律拒绝，
	// 绝不降级为 app_initiated（防止应用通过破坏上下文来换取另一种主体）。
	claims, hasClaims, cerr := h.resolveCallContext(c, ident, body, req.MailboxID)
	if cerr != nil {
		fail(cerr)
		return
	}

	if !slices.Contains(ident.ApprovedHostCapabilities, req.Capability) {
		fail(pluginCallErr(PluginCallCodeHostCapabilityDenied, "plugin.host_call.capability_denied",
			"host capability not approved: "+req.Capability))
		return
	}

	syncHook := hasClaims && claims.SyncHook
	if syncHook && (req.Capability == capJobs || req.Capability == capBroker) {
		fail(pluginCallErr(PluginCallCodeSyncHookForbidden, "plugin.host_call.sync_hook_forbidden",
			req.Capability+" is not allowed inside a synchronous hook"))
		return
	}

	handler, ok := h.deps.Calls.Lookup(req.Capability)
	if !ok {
		fail(pluginCallErr(PluginCallCodeCapabilityUnavail, "plugin.host_call.capability_unavailable",
			req.Capability+" is not available yet"))
		return
	}
	meta, ok := handler.Op(req.Op)
	if !ok {
		fail(pluginCallErr(PluginCallCodeOpUnknown, "plugin.host_call.op_unknown", "unknown op: "+req.Op))
		return
	}
	if syncHook && !meta.ReadOnly {
		fail(pluginCallErr(PluginCallCodeSyncHookForbidden, "plugin.host_call.sync_hook_forbidden",
			"write op "+req.Op+" is not allowed inside a synchronous hook"))
		return
	}
	if !meta.ReadOnly && req.RequestID == "" {
		fail(pluginCallInvalid("request_id is required for write ops"))
		return
	}

	call := PluginCallContext{
		PluginID:                 ident.PluginID,
		ApprovedScopes:           slices.Clone(ident.ApprovedScopes),
		ApprovedHostCapabilities: slices.Clone(ident.ApprovedHostCapabilities),
		RequestID:                req.RequestID,
		SyncHook:                 syncHook,
	}
	if hasClaims {
		call.Depth = claims.Depth
		call.CallerScopes = slices.Clone(claims.CallerScopes)
		call.CallerAuthType = claims.CallerAuthType
		call.EnforceCallerScopes = claims.EnforceCallerScopes
	}
	if perr := h.resolvePrincipal(ctx, ident, meta, req, claims, hasClaims, &call); perr != nil {
		slog.Warn("plugin call denied", "plugin_id", ident.PluginID, "capability", req.Capability,
			"op", req.Op, "code", perr.Code, "principal", string(call.Principal), "mailbox_id", call.MailboxID)
		fail(perr)
		return
	}

	if meta.HighRisk {
		// 审计只记录标识符，不含 payload（集合内容 / 邮件正文）。
		slog.Info("plugin call high-risk op", "plugin_id", ident.PluginID, "capability", req.Capability,
			"op", req.Op, "principal", string(call.Principal), "mailbox_id", call.MailboxID, "request_id", req.RequestID)
	}

	data, herr := invokePluginCallHandler(ctx, handler, call, req.Op, req.Payload)
	if herr != nil {
		var pce *PluginCallError
		if errors.As(herr, &pce) && pce != nil && pce.Code != "" {
			fail(pce)
			return
		}
		slog.Warn("plugin call handler failed", "plugin_id", ident.PluginID, "capability", req.Capability, "op", req.Op, "err", herr)
		fail(pluginCallErr(PluginCallCodeInternal, "plugin.host_call.internal", ""))
		return
	}

	var raw json.RawMessage
	if data != nil {
		if raw, err = json.Marshal(data); err != nil {
			slog.Warn("plugin call handler returned unserializable data", "plugin_id", ident.PluginID, "capability", req.Capability, "op", req.Op, "err", err)
			fail(pluginCallErr(PluginCallCodeInternal, "plugin.host_call.internal", ""))
			return
		}
		if string(raw) == "null" {
			raw = nil
		}
	}
	resp := pluginCallResponse{OK: true, Data: raw, RequestID: req.RequestID}
	out, err := json.Marshal(resp)
	if err != nil || len(out) > maxPluginCallResponseBytes {
		fail(pluginCallErr(PluginCallCodeResponseTooLarge, "plugin.host_call.response_too_large",
			fmt.Sprintf("response exceeds %d bytes", maxPluginCallResponseBytes)))
		return
	}
	c.Header("Cache-Control", "no-store")
	c.Data(http.StatusOK, "application/json; charset=utf-8", out)
}

// verifyCallContext 校验 X-Urmail-Call-Context。头缺失返回 (_, false, nil)。
func (h *pluginHostHandler) verifyCallContext(c *gin.Context, ident PluginIdentity, body []byte) (plugincallctx.Claims, bool, *PluginCallError) {
	token := strings.TrimSpace(c.GetHeader(plugincallctx.Header))
	if token == "" {
		return plugincallctx.Claims{}, false, nil
	}
	secret := []byte(strings.TrimSpace(h.deps.PluginHostControlSecret))
	if len(secret) == 0 {
		// 无密钥无法验签：fail-closed。
		return plugincallctx.Claims{}, false, pluginCallForbidden("call context cannot be verified")
	}
	claims, err := plugincallctx.Verify(secret, token, time.Now())
	if err != nil {
		return plugincallctx.Claims{}, false, pluginCallForbidden("call context is invalid or expired")
	}
	if claims.PluginID != ident.PluginID || claims.BodySHA256 != plugincallctx.BodyHash(body) {
		return plugincallctx.Claims{}, false, pluginCallForbidden("call context does not match the request")
	}
	return claims, true, nil
}

// resolvePrincipal 判定主体（EX-31）并完成三方 scope 交集 / 启用范围 / 授权校验，成功时填充 call。
func (h *pluginHostHandler) resolvePrincipal(
	ctx context.Context,
	ident PluginIdentity,
	meta PluginCallOpMeta,
	req pluginCallRequest,
	claims plugincallctx.Claims,
	hasClaims bool,
	call *PluginCallContext,
) *PluginCallError {
	var memberScopes []string // 需要成员委托的 scope；组织级 scope 只需管理员批准
	for _, s := range meta.RequiredScopes {
		if !IsOrgScope(s) {
			memberScopes = append(memberScopes, s)
		}
	}
	// 任何主体：管理员批准是上限，所需 scope 必须全部在 ApprovedScopes 内。
	for _, s := range meta.RequiredScopes {
		if !slices.Contains(ident.ApprovedScopes, s) {
			return pluginCallForbidden("plugin lacks approved scope: " + s)
		}
	}
	var approvedAny []string
	if len(meta.RequiredAnyScopes) > 0 {
		for _, s := range meta.RequiredAnyScopes {
			if slices.Contains(ident.ApprovedScopes, s) {
				approvedAny = append(approvedAny, s)
			}
		}
		if len(approvedAny) == 0 {
			return pluginCallForbidden("plugin lacks approved scope: " + strings.Join(meta.RequiredAnyScopes, " | "))
		}
	}

	switch {
	case hasClaims && claims.MailboxID > 0:
		// ① 核心发起：邮箱只来自核心签名的上下文。body 中的 mailbox_id 若存在必须一致。
		if req.MailboxID != 0 && req.MailboxID != claims.MailboxID {
			return pluginCallForbidden("mailbox_id does not match the core call context")
		}
		call.Principal = PrincipalDelegated
		call.MailboxID = claims.MailboxID
		granted, err := h.checkDelegated(ctx, ident, call.MailboxID, memberScopes, approvedAny)
		if err != nil {
			return err
		}
		call.DelegatedScopes = granted
	case req.MailboxID > 0:
		// ② 应用发起：无核心上下文，邮箱由应用提供，必须逐项经 authorizeMailboxScope 校验。
		if call.EnforceCallerScopes {
			return pluginCallForbidden("caller-scoped call requires a core call context")
		}
		if len(memberScopes) == 0 && len(approvedAny) == 0 {
			return pluginCallForbidden("op does not accept a mailbox principal")
		}
		call.Principal = PrincipalAppInitiated
		call.MailboxID = req.MailboxID
		matchedAny, err := h.checkAppInitiated(ctx, ident, call.MailboxID, memberScopes, approvedAny)
		if err != nil {
			return err
		}
		delegated := slices.Clone(memberScopes)
		if matchedAny != "" {
			delegated = append(delegated, matchedAny)
		}
		call.DelegatedScopes = delegated
	default:
		// ③ 应用服务主体：无邮箱。
		if call.EnforceCallerScopes {
			return pluginCallForbidden("caller-scoped call requires a mailbox principal")
		}
		if !opAllowsAppService(meta) {
			return pluginCallForbidden("op requires a mailbox principal")
		}
		if len(memberScopes) > 0 {
			return pluginCallForbidden("scope is not an organization-level scope: " + memberScopes[0])
		}
		if len(meta.RequiredAnyScopes) > 0 {
			return pluginCallForbidden("op requires a mailbox principal")
		}
		call.Principal = PrincipalAppService
	}

	if call.EnforceCallerScopes {
		if err := checkCallerTokenScopes(call.CallerScopes, meta); err != nil {
			return err
		}
	}
	return nil
}

// checkCallerTokenScopes 强制执行三方交集中的外部调用方令牌 scope 校验（MCP-07）。
// 当 BypassCallerTokenScopes 为 false 时：
//   - 若 op 未声明 CallerScopes，严格 fail-closed 拒绝；
//   - 若 CallerScopes 为空，严格 fail-closed 拒绝；
//   - 若 NoWildcardForCaller 为 true（如 *:delete），仅接受字面精确匹配，拒绝 "*" 或 "<domain>:*"。
func checkCallerTokenScopes(callerScopes []string, meta PluginCallOpMeta) *PluginCallError {
	if meta.BypassCallerTokenScopes {
		return nil
	}
	if len(meta.CallerScopes) == 0 {
		return pluginCallForbidden("op is not permitted for external caller tokens")
	}
	p := principal.Principal{Scopes: callerScopes}
	has := func(req string) bool {
		if meta.NoWildcardForCaller {
			return slices.Contains(callerScopes, req)
		}
		return p.HasScope(req)
	}
	if meta.CallerScopesAnyOf {
		for _, req := range meta.CallerScopes {
			if has(req) {
				return nil
			}
		}
		return pluginCallForbidden("calling token lacks required scope: " + strings.Join(meta.CallerScopes, " | "))
	}
	for _, req := range meta.CallerScopes {
		if !has(req) {
			return pluginCallForbidden("calling token lacks required scope: " + req)
		}
	}
	return nil
}

// checkDelegated 复核核心发起调用：应用对该邮箱已启用 + 成员已授予所需 delegated scope。
// 返回已确认授予的 scope。
// delegatedMinPolicy maps a delegated scope to the member content-policy
// minimum the op actually needs: mail reads require full_body, sends require
// allow_send, everything else stays notify_only. Using the weakest level for
// every op let app calls read full bodies under a notify_only consent.
func delegatedMinPolicy(scope string) string {
	switch {
	case strings.HasPrefix(scope, "mail:send"):
		return ContentPolicyAllowSend
	case strings.HasPrefix(scope, "mail:read"):
		return ContentPolicyFullBody
	}
	return ContentPolicyNotifyOnly
}

func (h *pluginHostHandler) checkDelegated(ctx context.Context, ident PluginIdentity, mailboxID int64, memberScopes, approvedAny []string) ([]string, *PluginCallError) {
	access := h.callAccess()
	if access == nil {
		return nil, pluginCallErr(PluginCallCodeInternal, "plugin.call.access_unavailable", "workspace access is not configured")
	}
	enabled, err := access.IsEnabled(ctx, plugin.AppPlugin, ident.PluginID, plugin.BuiltinTenantID, mailboxID)
	if err != nil {
		slog.Warn("plugin call enablement check failed", "plugin_id", ident.PluginID, "err", err)
		return nil, pluginCallErr(PluginCallCodeInternal, "plugin.host_call.internal", "")
	}
	if !enabled {
		return nil, pluginCallForbidden("app is not enabled for the mailbox")
	}
	var granted []string
	if len(memberScopes) > 0 {
		ok, err := access.HasDelegatedScopes(ctx, plugin.BuiltinTenantID, mailboxID, ident.PluginID, memberScopes)
		if err != nil {
			slog.Warn("plugin call delegated scope check failed", "plugin_id", ident.PluginID, "err", err)
			return nil, pluginCallErr(PluginCallCodeInternal, "plugin.host_call.internal", "")
		}
		if !ok {
			return nil, pluginCallForbidden("mailbox has not granted the required scopes")
		}
		granted = append(granted, memberScopes...)
	}
	if len(approvedAny) > 0 {
		matched := ""
		for _, s := range approvedAny {
			ok, err := access.HasDelegatedScopes(ctx, plugin.BuiltinTenantID, mailboxID, ident.PluginID, []string{s})
			if err != nil {
				slog.Warn("plugin call delegated scope check failed", "plugin_id", ident.PluginID, "err", err)
				return nil, pluginCallErr(PluginCallCodeInternal, "plugin.host_call.internal", "")
			}
			if ok {
				matched = s
				break
			}
		}
		if matched == "" {
			return nil, pluginCallForbidden("mailbox has not granted the required scopes")
		}
		granted = append(granted, matched)
	}
	// 委托调用补齐内容策略下限校验（链接撤销 / 成员授权撤销已由
	// HasDelegatedScopes 的授权行复核覆盖）。按授予 scope 取最严下限，
	// 对链接的有效 content_policy 复核一次；Store 未配置时保持既有行为。
	if h.deps.Store != nil && len(granted) > 0 {
		if link, linkErr := h.deps.Store.GetActiveMailboxLink(ctx, ident.PluginID, mailboxID); linkErr == nil && link.ID > 0 {
			requiredPolicy := ContentPolicyNotifyOnly
			for _, s := range granted {
				if mp := delegatedMinPolicy(s); contentPolicyRank(mp) > contentPolicyRank(requiredPolicy) {
					requiredPolicy = mp
				}
			}
			if prob := h.contentPolicyProblem(ctx, ident.PluginID, link.ContentPolicy, requiredPolicy); prob != nil {
				return nil, pluginCallErrorFromProblem(*prob)
			}
		}
	}
	return granted, nil
}

// checkAppInitiated 与 authorizeMailboxOperation 同等校验：授权 / 链接 / 启用范围 / 同意撤销，
// 并额外复核应用对该邮箱启用（IsEnabled）。content_policy 取最低档（集合 / 工作台数据不含邮件正文）。
func (h *pluginHostHandler) checkAppInitiated(ctx context.Context, ident PluginIdentity, mailboxID int64, memberScopes, approvedAny []string) (string, *PluginCallError) {
	for _, s := range memberScopes {
		if p := h.authorizeMailboxScope(ctx, ident, mailboxID, s, delegatedMinPolicy(s)); p != nil {
			return "", pluginCallErrorFromProblem(*p)
		}
	}
	matchedAny := ""
	if len(approvedAny) > 0 {
		var firstProb *problem.Problem
		for _, s := range approvedAny {
			p := h.authorizeMailboxScope(ctx, ident, mailboxID, s, delegatedMinPolicy(s))
			if p == nil {
				matchedAny = s
				break
			}
			if firstProb == nil {
				firstProb = p
			}
		}
		if matchedAny == "" {
			return "", pluginCallErrorFromProblem(*firstProb)
		}
	}
	access := h.callAccess()
	if access == nil {
		return "", pluginCallErr(PluginCallCodeInternal, "plugin.call.access_unavailable", "workspace access is not configured")
	}
	enabled, err := access.IsEnabled(ctx, plugin.AppPlugin, ident.PluginID, plugin.BuiltinTenantID, mailboxID)
	if err != nil {
		slog.Warn("plugin call enablement check failed", "plugin_id", ident.PluginID, "err", err)
		return "", pluginCallErr(PluginCallCodeInternal, "plugin.host_call.internal", "")
	}
	if !enabled {
		return "", pluginCallForbidden("app is not enabled for the mailbox")
	}
	return matchedAny, nil
}

// pluginCallErrorFromProblem 把 authorizeMailboxScope 的 Problem 映射为 call 错误：
// 授权类（4xx）统一为 FORBIDDEN 并保留细分码到 message；存储 / 治理不可用为 INTERNAL。
func pluginCallErrorFromProblem(p problem.Problem) *PluginCallError {
	if p.Status >= 400 && p.Status < 500 {
		return pluginCallErr(PluginCallCodeForbidden, "plugin.call.forbidden", p.Code)
	}
	return pluginCallErr(PluginCallCodeInternal, "plugin.host_call.internal", "")
}

// invokePluginCallHandler 隔离处理器 panic。
func invokePluginCallHandler(ctx context.Context, h PluginCallHandler, call PluginCallContext, op string, payload json.RawMessage) (data any, err error) {
	defer func() {
		if rec := recover(); rec != nil {
			err = fmt.Errorf("plugin call handler panic: %v", rec)
		}
	}()
	return h.Handle(ctx, call, op, payload)
}
