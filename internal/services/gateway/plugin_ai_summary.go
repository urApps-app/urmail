package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bushixiucai/urmail/internal/platform/problem"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/services/workspace/aitask"
)

// A plugin with summary-only access may receive the default summary. It must
// never receive source text, supplemental prompts or members' custom versions.
func (h *pluginHostHandler) summarizeMessage(c *gin.Context) {
	ident, _ := pluginIdentityFromContext(c)
	mailbox, err := parsePositiveInt64(c.Param("id"))
	if err != nil {
		problem.Write(c, problem.BadRequest("INVALID_MAILBOX_ID", "Bad Request", "invalid mailbox id"))
		return
	}
	uid, err := parsePositiveInt64(c.Param("uid"))
	if err != nil || uid > math.MaxUint32 {
		problem.Write(c, problem.BadRequest("INVALID_UID", "Bad Request", "invalid uid"))
		return
	}
	if !h.authorizeMailboxOperation(c, ident, mailbox, "mail:read", ContentPolicySummary) {
		return
	}
	if h.deps.AI == nil {
		problem.Write(c, problem.New(503, "AI_UNAVAILABLE", "Service Unavailable", "summary provider unavailable"))
		return
	}
	var req PluginSummarizeRequest
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
	if c.Request.ContentLength != 0 && c.ShouldBindJSON(&req) != nil {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "invalid summary request"))
		return
	}
	if req.Folder == "" {
		req.Folder = c.DefaultQuery("folder", "INBOX")
	}
	if len(req.Folder) > 1024 || strings.ContainsAny(req.Folder, "\x00\r\n") || req.MaxWords < 0 || req.MaxWords > 4096 || len(req.Language) > 64 {
		problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "invalid summary request"))
		return
	}
	result, err := h.deps.AI.SummarizeMessage(c.Request.Context(), mailbox, uid, req)
	if err != nil {
		status, code, detail := mapSummaryAIError(err)
		problem.Write(c, problem.New(status, code, http.StatusText(status), detail))
		return
	}
	status := http.StatusOK
	if result.Status == "reserved" || result.Status == "uncertain" {
		status = http.StatusAccepted
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(status, result)
}

func mapSummaryAIError(err error) (int, string, string) {
	switch {
	case errors.Is(err, queueError(http.StatusConflict)):
		return http.StatusConflict, "MESSAGE_CHANGED", "refresh the mailbox"
	case errors.Is(err, aitask.ErrConsent):
		return http.StatusForbidden, "AI_CLOUD_CONSENT_REQUIRED", "cloud AI consent required"
	case errors.Is(err, aitask.ErrDelegation):
		return http.StatusForbidden, "AI_MAIL_DELEGATION_REQUIRED", "AI mail read authorization required"
	case errors.Is(err, aitask.ErrDenied):
		return http.StatusForbidden, "FORBIDDEN", "AI summary access denied"
	case errors.Is(err, aitask.ErrDisabled):
		return http.StatusServiceUnavailable, "AI_NOT_CONFIGURED", "no AI summary provider is configured"
	case errors.Is(err, aitask.ErrBudgetImport):
		return http.StatusServiceUnavailable, "AI_BUDGET_IMPORT_REQUIRED", "AI budget configuration pending"
	case errors.Is(err, aitask.ErrInvalid):
		return http.StatusBadRequest, "INVALID_REQUEST", "invalid summary request"
	case errors.Is(err, aitask.ErrDeleted), errors.Is(err, aitask.ErrReadOnly):
		return http.StatusNotFound, "NOT_FOUND", "summary unavailable"
	case errors.Is(err, aitask.ErrBudget):
		return http.StatusTooManyRequests, "AI_QUOTA_EXCEEDED", "AI daily quota exceeded"
	default:
		return http.StatusServiceUnavailable, "AI_UNAVAILABLE", "summary unavailable"
	}
}

// PluginAIConsentResult reports the granted AI summary permissions for a mailbox.
type PluginAIConsentResult struct {
	AppID        string `json:"app_id"`
	Delegated    bool   `json:"delegated"`
	CloudConsent bool   `json:"cloud_consent"`
}

// PluginAIConsentGranter is optionally implemented by PluginHostDeps.AI to let
// an authorized channel plugin record explicit member confirmation for summary@1.
type PluginAIConsentGranter interface {
	GrantSummaryConsent(ctx context.Context, mailboxID int64) (PluginAIConsentResult, error)
}

func (h *pluginHostHandler) grantSummaryAIConsent(c *gin.Context) {
	ident, _ := pluginIdentityFromContext(c)
	mailbox, err := parsePositiveInt64(c.Param("id"))
	if err != nil {
		problem.Write(c, problem.BadRequest("INVALID_MAILBOX_ID", "Bad Request", "invalid mailbox id"))
		return
	}
	if !h.authorizeMailboxOperation(c, ident, mailbox, "mail:read", ContentPolicySummary) {
		return
	}
	granter, ok := h.deps.AI.(PluginAIConsentGranter)
	if !ok || granter == nil {
		problem.Write(c, problem.New(http.StatusServiceUnavailable, "AI_UNAVAILABLE", "Service Unavailable", "summary provider unavailable"))
		return
	}
	res, err := granter.GrantSummaryConsent(c.Request.Context(), mailbox)
	if err != nil {
		status, code, detail := mapSummaryAIError(err)
		problem.Write(c, problem.New(status, code, http.StatusText(status), detail))
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, res)
}

type mailSummaryService struct {
	mail   PluginMailProxy
	tasks  *aitask.Service
	access *plugin.PGWorkspaceAccessStore
	pool   *pgxpool.Pool
}

func (s *mailSummaryService) GrantSummaryConsent(ctx context.Context, mailboxID int64) (PluginAIConsentResult, error) {
	var out PluginAIConsentResult
	if s == nil || s.tasks == nil || s.access == nil || s.pool == nil || mailboxID <= 0 {
		return out, aitask.ErrDisabled
	}
	var tenantID int64
	if err := s.pool.QueryRow(ctx, `SELECT tenant_id FROM public.mailboxes WHERE id = $1`, mailboxID).Scan(&tenantID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return out, aitask.ErrDenied
		}
		return out, err
	}
	app, err := s.tasks.DefaultProvider(ctx, aitask.Summary)
	if err != nil {
		return out, err
	}
	enabled, err := s.access.IsEnabled(ctx, plugin.AppAITask, aitask.Summary, tenantID, mailboxID)
	if err != nil {
		return out, err
	}
	if !enabled {
		return out, aitask.ErrDenied
	}
	enabled, err = s.access.IsEnabled(ctx, plugin.AppPlugin, app, tenantID, mailboxID)
	if err != nil {
		return out, err
	}
	if !enabled {
		return out, aitask.ErrDenied
	}
	scopes := []string{"mail:read"}
	if grants, grantErr := s.access.ListMailboxGrants(ctx, tenantID, mailboxID); grantErr == nil {
		for _, g := range grants {
			if g.PluginID == app && g.RevokedAt == nil {
				scopes = append(scopes, g.GrantedScopes...)
				break
			}
		}
	}
	if _, err := s.access.GrantScopes(ctx, tenantID, mailboxID, app, scopes); err != nil {
		return out, err
	}
	if err := s.tasks.SetCloudConsent(ctx, aitask.Owner{TenantID: tenantID, MailboxID: mailboxID}, app, true); err != nil {
		return out, err
	}
	out = PluginAIConsentResult{
		AppID:        app,
		Delegated:    true,
		CloudConsent: true,
	}
	return out, nil
}

func (s *mailSummaryService) SummarizeMessage(ctx context.Context, mailboxID, uid int64, req PluginSummarizeRequest) (PluginSummarizeResult, error) {
	var out PluginSummarizeResult
	if uid < 1 || uid > math.MaxUint32 {
		return out, aitask.ErrInvalid
	}
	msg, err := s.mail.GetMessage(ctx, mailboxID, uid, PluginGetMessageOpts{Folder: req.Folder, UIDValidity: req.UIDValidity, MarkSeen: "0", LoadImages: "0"})
	if err != nil {
		return out, err
	}
	if msg.TenantID <= 0 || msg.MailboxID != mailboxID || msg.UID != uid || msg.UIDValidity == 0 || msg.Folder == "" || (req.UIDValidity != 0 && req.UIDValidity != msg.UIDValidity) {
		return out, aitask.ErrDeleted
	}
	who := aitask.Owner{TenantID: msg.TenantID, MailboxID: mailboxID}
	key := aitask.NativeMessage(msg.Folder, uint32(uid), msg.UIDValidity)
	language := ""
	switch strings.ToLower(strings.TrimSpace(req.Language)) {
	case "zh", "zh-cn", "zh-hans":
		language = "zh-CN"
	case "en", "en-us", "en-gb":
		language = "en"
	case "":
	default:
		return out, aitask.ErrInvalid
	}
	body := msg.TextBody
	if body == "" {
		body = msg.HTMLBody
	}
	from := msg.From
	if len(msg.FromAddresses) > 0 {
		from = msg.FromAddresses[0].Email
	}
	input := aitask.Input{Body: body, Subject: msg.Subject, From: from, TargetLanguage: language}
	// A read-only lookup does not need a second copy of the message. Preserve
	// known outcomes even when a full body exceeds the provider input limits.
	if req.ReadOnly || len(body) > 65536 || len(msg.Subject) > 1000 || len(from) > 1000 {
		input = aitask.Input{TargetLanguage: language}
	}
	result, err := s.tasks.Run(ctx, aitask.RunRequest{Owner: who, Task: aitask.Summary, Message: &key, ReadOnly: req.ReadOnly, Input: input})
	if err != nil && result.Status != "uncertain" {
		return out, err
	}
	if result.Status == "released" {
		return out, aitask.ErrProvider
	}
	out.Status, out.OperationID = result.Status, result.OperationID
	raw := result.Result
	if len(raw) > 0 {
		var data struct {
			Bullets  []string `json:"bullets"`
			Language string   `json:"language"`
		}
		if json.Unmarshal(raw, &data) != nil {
			return out, aitask.ErrProvider
		}
		out.Language = data.Language
		if language != "" {
			out.Language = language
		}
		out.Summary = strings.Join(data.Bullets, "\n")
		if req.MaxWords > 0 {
			words := strings.Fields(out.Summary)
			if len(words) > req.MaxWords {
				out.Summary = strings.Join(words[:req.MaxWords], " ") + "…"
			}
		}
		out.SummaryText = out.Summary
	}
	return out, nil
}
