package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/services/workspace/mailops"
)

func init() {
	RegisterPluginCallFactory(func(env PluginCallBuildEnv) (PluginCallHandler, error) {
		if env.MailOps == nil {
			return nil, ErrPluginCallHandlerUnavailable
		}
		resolver := env.MailboxAddress
		if resolver == nil && env.Pool != nil {
			resolver = newPGMailboxAddressResolver(env.Pool)
		}
		if resolver == nil {
			return nil, ErrPluginCallHandlerUnavailable
		}
		return NewMailCallHandler(env.MailOps, resolver), nil
	})
}

func newPGMailboxAddressResolver(pool *pgxpool.Pool) MailboxAddressResolver {
	return func(ctx context.Context, tenantID, mailboxID int64) (string, error) {
		if pool == nil || mailboxID <= 0 {
			return "", mailops.ErrForbidden
		}
		if tenantID <= 0 {
			tenantID = plugin.BuiltinTenantID
		}
		var addr string
		err := pool.QueryRow(ctx,
			`SELECT address FROM public.mailboxes WHERE id = $1 AND tenant_id = $2 AND status = 'active'`,
			mailboxID, tenantID,
		).Scan(&addr)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", mailops.ErrForbidden
		}
		if err != nil {
			return "", err
		}
		addr = strings.TrimSpace(addr)
		if addr == "" {
			return "", mailops.ErrForbidden
		}
		return addr, nil
	}
}

// mailCallHandler implements PluginCallHandler for core:mail@1.
type mailCallHandler struct {
	svc      *mailops.Service
	resolver MailboxAddressResolver
}

var _ PluginCallHandler = (*mailCallHandler)(nil)

// NewMailCallHandler constructs a PluginCallHandler for core:mail@1.
func NewMailCallHandler(svc *mailops.Service, resolver MailboxAddressResolver) PluginCallHandler {
	return &mailCallHandler{svc: svc, resolver: resolver}
}

// Capability implements PluginCallHandler.
func (h *mailCallHandler) Capability() string { return mailops.Capability }

// Op implements PluginCallHandler.
func (h *mailCallHandler) Op(name string) (PluginCallOpMeta, bool) {
	spec, ok := mailops.LookupOp(name)
	if !ok {
		return PluginCallOpMeta{}, false
	}
	meta := PluginCallOpMeta{
		ReadOnly:            spec.ReadOnly,
		HighRisk:            spec.HighRisk,
		CallerScopes:        slices.Clone(spec.CallerScopes),
		CallerScopesAnyOf:   len(spec.CallerScopes) > 1,
		NoWildcardForCaller: spec.NoWildcardForCaller,
	}
	if len(spec.PluginScopes) == 1 {
		meta.RequiredScopes = slices.Clone(spec.PluginScopes)
	} else if len(spec.PluginScopes) > 1 {
		meta.RequiredAnyScopes = slices.Clone(spec.PluginScopes)
	}
	return meta, true
}

// Handle implements PluginCallHandler.
func (h *mailCallHandler) Handle(ctx context.Context, call PluginCallContext, op string, payload json.RawMessage) (any, error) {
	if call.Principal != PrincipalDelegated && call.Principal != PrincipalAppInitiated {
		return nil, pluginCallForbidden("core:mail@1 requires a mailbox principal")
	}
	if call.MailboxID <= 0 {
		return nil, pluginCallForbidden("core:mail@1 requires a valid mailbox_id")
	}
	if h.svc == nil || h.resolver == nil {
		return nil, &PluginCallError{
			Code:       PluginCallCodeCapabilityUnavail,
			MessageKey: "plugin.mail.error.mail_unavailable",
			Message:    "mail capability is unavailable",
			Status:     http.StatusServiceUnavailable,
		}
	}
	addr, err := h.resolver(ctx, plugin.BuiltinTenantID, call.MailboxID)
	if err != nil {
		return nil, mailCallError(err)
	}
	out, err := h.svc.Dispatch(ctx, plugin.BuiltinTenantID, call.MailboxID, addr, op, payload)
	if err != nil {
		return nil, mailCallError(err)
	}
	return out, nil
}

func mailCallError(err error) *PluginCallError {
	var e *mailops.Error
	if !errors.As(err, &e) || e == nil {
		return pluginCallErr(PluginCallCodeInternal, "plugin.host_call.internal", "")
	}
	code := e.Code
	switch e.Code {
	case "UNKNOWN_OP":
		code = PluginCallCodeOpUnknown
	case "INVALID_PARAMS":
		code = PluginCallCodeInvalidRequest
	case "FORBIDDEN":
		code = PluginCallCodeForbidden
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
		Message:    e.Code,
		Status:     status,
	}
}
