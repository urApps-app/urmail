package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/services/integration/apptools"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/store"
)

func init() {
	RegisterPluginCallFactory(func(env PluginCallBuildEnv) (PluginCallHandler, error) {
		if env.AppTools == nil {
			return nil, ErrPluginCallHandlerUnavailable
		}
		return NewAppToolsCallHandler(env.AppTools), nil
	})
}

// appToolsCallHandler implements PluginCallHandler for core:app_tools@1.
type appToolsCallHandler struct {
	svc *apptools.Service
}

var _ PluginCallHandler = (*appToolsCallHandler)(nil)

// NewAppToolsCallHandler constructs a PluginCallHandler for core:app_tools@1.
func NewAppToolsCallHandler(svc *apptools.Service) PluginCallHandler {
	return &appToolsCallHandler{svc: svc}
}

// Capability implements PluginCallHandler.
func (h *appToolsCallHandler) Capability() string { return apptools.Capability }

// Op implements PluginCallHandler.
// Calling-token scopes (apps:read / apps:write / literal apps:destructive) are enforced
// inside apptools.Service based on each target tool's declared risk level.
func (h *appToolsCallHandler) Op(name string) (PluginCallOpMeta, bool) {
	switch name {
	case apptools.OpList:
		return PluginCallOpMeta{
			ReadOnly:                true,
			RequiredScopes:          []string{apptools.PluginScopeCall},
			BypassCallerTokenScopes: true,
		}, true
	case apptools.OpCall:
		return PluginCallOpMeta{
			ReadOnly:                false,
			RequiredScopes:          []string{apptools.PluginScopeCall},
			BypassCallerTokenScopes: true,
		}, true
	default:
		return PluginCallOpMeta{}, false
	}
}

// Handle implements PluginCallHandler.
func (h *appToolsCallHandler) Handle(ctx context.Context, call PluginCallContext, op string, payload json.RawMessage) (any, error) {
	if call.Principal != PrincipalDelegated && call.Principal != PrincipalAppInitiated {
		return nil, pluginCallForbidden("core:app_tools@1 requires a mailbox principal")
	}
	if call.MailboxID <= 0 {
		return nil, pluginCallForbidden("core:app_tools@1 requires a valid mailbox_id")
	}
	if h.svc == nil {
		return nil, &PluginCallError{
			Code:       PluginCallCodeCapabilityUnavail,
			MessageKey: "plugin.app_tools.unavailable",
			Message:    "app tools capability is unavailable",
			Status:     http.StatusServiceUnavailable,
		}
	}
	// 每个工具的风险 scope（apps:read/write/destructive）不得因为「应用发起、
	// 无调用方令牌」而被跳过：只有已验证的会话调用者才允许绕过令牌 scope 校验，
	// 其余主体的匹配 scope 由 apptools 服务按调用方/批准/委托授权复核。
	bypassTokenScopes := !call.EnforceCallerScopes && call.CallerAuthType == principal.AuthTypeSession
	caller := apptools.CallerInfo{
		TenantID:          plugin.BuiltinTenantID,
		MailboxID:         call.MailboxID,
		SubType:           principal.SubTypeMailbox,
		AuthType:          call.CallerAuthType,
		Scopes:            call.CallerScopes,
		BypassTokenScopes: bypassTokenScopes,
	}
	switch op {
	case apptools.OpList:
		res, err := h.svc.List(ctx, caller)
		if err != nil {
			return nil, appToolsCallError(err)
		}
		return res, nil
	case apptools.OpCall:
		var in apptools.CallInput
		if err := decodeAppToolsPayload(payload, &in); err != nil {
			return nil, err
		}
		res, err := h.svc.Call(ctx, caller, in)
		if err != nil {
			return nil, appToolsCallError(err)
		}
		return res, nil
	default:
		return nil, pluginCallErr(PluginCallCodeOpUnknown, "plugin.host_call.op_unknown", "unknown op: "+op)
	}
}

func decodeAppToolsPayload(raw json.RawMessage, dst any) *PluginCallError {
	if len(bytes.TrimSpace(raw)) == 0 {
		raw = json.RawMessage(`{}`)
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return pluginCallInvalid("payload is not valid for this op")
	}
	if dec.More() {
		return pluginCallInvalid("trailing data in payload")
	}
	return nil
}

func appToolsCallError(err error) *PluginCallError {
	e := apptools.AsError(err)
	if e == nil {
		return pluginCallErr(PluginCallCodeInternal, "plugin.host_call.internal", "")
	}
	code := e.Code
	switch e.Code {
	case "FORBIDDEN":
		code = PluginCallCodeForbidden
	case "INVALID_REQUEST":
		code = PluginCallCodeInvalidRequest
	case "RATE_LIMITED":
		code = PluginCallCodeRateLimited
	}
	status := e.Status
	if status < 400 || status > 599 {
		status = http.StatusInternalServerError
	}
	return &PluginCallError{
		Code:       code,
		MessageKey: e.MessageKey,
		Message:    e.Message,
		Status:     status,
	}
}

func newPGAppToolsAuditFunc(pool *pgxpool.Pool) func(ctx context.Context, e apptools.Event) {
	if pool == nil {
		return nil
	}
	return func(ctx context.Context, e apptools.Event) {
		detail, _ := json.Marshal(map[string]any{
			"tool_id":      e.ToolID,
			"risk":         e.Risk,
			"mailbox_id":   e.MailboxID,
			"auth_type":    e.AuthType,
			"outcome":      e.Outcome,
			"duration_ms":  e.DurationMS,
			"output_bytes": e.OutputBytes,
		})
		_, _ = store.New(pool).CreateAuditLog(ctx, store.CreateAuditLogParams{
			TenantID:   pgtype.Int8{Int64: plugin.BuiltinTenantID, Valid: true},
			Action:     e.Action,
			TargetType: pgtype.Text{String: "plugin", Valid: true},
			TargetID:   pgtype.Text{String: e.PluginID, Valid: e.PluginID != ""},
			Detail:     detail,
		})
	}
}
