package handlers

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/services/integration/remote"
)

// PluginRemoteHandler 是应用「远程服务」（M3）的控制台管理接口。
//
// 权限分层：
//   - 读取（总览 / 凭据列表）：plugins:read 或 plugins:write；
//   - 收紧类写操作（停用、删除白名单规则、撤销凭据、测试）：plugins:write；
//   - 放宽 / 改变数据流向的写操作（改端点、启用、加白名单、轮换 / 撤销密钥、创建凭据）：
//     仅超级管理员 + 有效 Step-Up 令牌（requirePluginSuperAdminStepUp）。
type PluginRemoteHandler struct {
	Remote       *remote.Service
	PlatformPool *db.Pool
	// StepUpVerifier 校验 Step-Up 令牌；为空时使用本地签发的令牌校验器（测试可注入）。
	StepUpVerifier func(ctx context.Context, r *http.Request, stepUpToken string) (string, error)
}

// PluginRemoteAuditFunc 返回写入平台审计日志的 remote.AuditFunc（detail 不含请求 / 响应内容、令牌或密钥）。
func PluginRemoteAuditFunc(pool *db.Pool) remote.AuditFunc {
	return func(ctx context.Context, actorUserID int64, action, pluginID string, detail map[string]any) {
		recordPlatformAudit(ctx, pool, nil, plugin.BuiltinTenantID, actorUserID, action, "plugin", pluginID, gin.H(detail))
	}
}

// RegisterConsoleRoutes 挂载 /plugins/:id/remote/*。
func (h *PluginRemoteHandler) RegisterConsoleRoutes(r gin.IRouter) {
	if r == nil {
		return
	}
	read := middleware.RequirePermission(rbac.PermPluginsRead, rbac.PermPluginsWrite)
	write := middleware.RequirePermission(rbac.PermPluginsWrite)
	r.GET("/plugins/:id/remote", read, h.Overview)
	r.PUT("/plugins/:id/remote/services/:sid/endpoint", write, h.SetEndpoint)
	r.PUT("/plugins/:id/remote/services/:sid/enabled", write, h.SetEnabled)
	r.POST("/plugins/:id/remote/services/:sid/test", write, h.Test)
	r.GET("/plugins/:id/remote/services/:sid/credentials", read, h.ListCredentials)
	r.POST("/plugins/:id/remote/services/:sid/credentials", write, h.CreateCredential)
	r.POST("/plugins/:id/remote/services/:sid/credentials/revoke-all", write, h.RevokeAllCredentials)
	r.DELETE("/plugins/:id/remote/credentials/:cid", write, h.RevokeCredential)
	r.POST("/plugins/:id/remote/allowlist", write, h.AddAllow)
	r.DELETE("/plugins/:id/remote/allowlist/:rid", write, h.DeleteAllow)
	r.POST("/plugins/:id/remote/keys/rotate", write, h.RotateKey)
	r.POST("/plugins/:id/remote/keys/:kid/revoke", write, h.RevokeKey)
}

func (h *PluginRemoteHandler) ready(c *gin.Context) bool {
	if h == nil || h.Remote == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "REMOTE_UNAVAILABLE"})
		return false
	}
	return true
}

// sensitive 是放宽类写操作的共用门槛。失败时已写入响应。
func (h *PluginRemoteHandler) sensitive(c *gin.Context) bool {
	return requirePluginSuperAdminStepUp(c, h.StepUpVerifier) && requireAllDomainsScope(c)
}

func writeRemoteError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, remote.ErrNotFound):
		c.JSON(http.StatusNotFound, gin.H{"error": "NOT_FOUND"})
	case errors.Is(err, remote.ErrInvalid):
		c.JSON(http.StatusBadRequest, gin.H{"error": "INVALID_PARAMS", "message": err.Error()})
	case errors.Is(err, remote.ErrNotConfigured):
		c.JSON(http.StatusConflict, gin.H{"error": "REMOTE_NOT_CONFIGURED"})
	case errors.Is(err, remote.ErrUnsupported):
		c.JSON(http.StatusConflict, gin.H{"error": "REMOTE_UNSUPPORTED"})
	case errors.Is(err, remote.ErrOfficialOnly):
		c.JSON(http.StatusForbidden, gin.H{"error": "REMOTE_OFFICIAL_ONLY"})
	default:
		c.JSON(http.StatusInternalServerError, gin.H{"error": "INTERNAL_ERROR"})
	}
}

func (h *PluginRemoteHandler) actor(c *gin.Context) int64 {
	id, _ := middleware.GetUserID(c)
	return id
}

// Overview 返回应用的远程服务总览（服务、密钥、白名单、24 小时统计、熔断状态）。
func (h *PluginRemoteHandler) Overview(c *gin.Context) {
	if !h.ready(c) || !requireAllDomainsScope(c) {
		return
	}
	ov, err := h.Remote.Overview(c.Request.Context(), strings.TrimSpace(c.Param("id")))
	if err != nil {
		writeRemoteError(c, err)
		return
	}
	c.JSON(http.StatusOK, ov)
}

// SetEndpoint 覆盖服务端点（超级管理员 + Step-Up）。空串清除覆盖。
func (h *PluginRemoteHandler) SetEndpoint(c *gin.Context) {
	if !h.ready(c) || !h.sensitive(c) {
		return
	}
	var body struct {
		Endpoint string `json:"endpoint"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "INVALID_PARAMS"})
		return
	}
	st, err := h.Remote.SetEndpoint(c.Request.Context(), strings.TrimSpace(c.Param("id")), strings.TrimSpace(c.Param("sid")), body.Endpoint, h.actor(c))
	if err != nil {
		writeRemoteError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"service": st})
}

// SetEnabled 启停服务。启用需超级管理员 + Step-Up；停用只需 plugins:write（收紧类操作）。
func (h *PluginRemoteHandler) SetEnabled(c *gin.Context) {
	if !h.ready(c) {
		return
	}
	var body struct {
		Enabled bool `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "INVALID_PARAMS"})
		return
	}
	if body.Enabled {
		if !h.sensitive(c) {
			return
		}
	} else if !requireAllDomainsScope(c) {
		return
	}
	st, err := h.Remote.SetEnabled(c.Request.Context(), strings.TrimSpace(c.Param("id")), strings.TrimSpace(c.Param("sid")), body.Enabled, h.actor(c))
	if err != nil {
		writeRemoteError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"service": st})
}

// Test 发起一次签名的连通性测试（POST /urmail/v1/ping）。
func (h *PluginRemoteHandler) Test(c *gin.Context) {
	if !h.ready(c) || !requireAllDomainsScope(c) {
		return
	}
	res, err := h.Remote.TestConnection(c.Request.Context(), strings.TrimSpace(c.Param("id")), strings.TrimSpace(c.Param("sid")), h.actor(c))
	if err != nil {
		writeRemoteError(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

// ListCredentials 列出服务的回调凭据（不含密钥）。
func (h *PluginRemoteHandler) ListCredentials(c *gin.Context) {
	if !h.ready(c) || !requireAllDomainsScope(c) {
		return
	}
	creds, err := h.Remote.ListCredentials(c.Request.Context(), strings.TrimSpace(c.Param("id")), strings.TrimSpace(c.Param("sid")))
	if err != nil {
		writeRemoteError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"credentials": creds})
}

// CreateCredential 创建回调凭据（超级管理员 + Step-Up）。密钥只在此响应中出现一次。
func (h *PluginRemoteHandler) CreateCredential(c *gin.Context) {
	if !h.ready(c) || !h.sensitive(c) {
		return
	}
	var body struct {
		Label   string   `json:"label"`
		Scopes  []string `json:"scopes"`
		TTLDays int      `json:"ttl_days"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "INVALID_PARAMS"})
		return
	}
	out, err := h.Remote.CreateCredential(c.Request.Context(), strings.TrimSpace(c.Param("id")), strings.TrimSpace(c.Param("sid")),
		strings.TrimSpace(body.Label), body.Scopes, time.Duration(body.TTLDays)*24*time.Hour, h.actor(c))
	if err != nil {
		writeRemoteError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusCreated, gin.H{"credential": out})
}

// RevokeCredential 撤销单个凭据（立即生效，包括其已换取的令牌）。
func (h *PluginRemoteHandler) RevokeCredential(c *gin.Context) {
	if !h.ready(c) || !requireAllDomainsScope(c) {
		return
	}
	if err := h.Remote.RevokeCredential(c.Request.Context(), strings.TrimSpace(c.Param("id")), strings.TrimSpace(c.Param("cid")), h.actor(c)); err != nil {
		writeRemoteError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// RevokeAllCredentials 撤销服务的全部凭据并使所有已签发令牌失效。
func (h *PluginRemoteHandler) RevokeAllCredentials(c *gin.Context) {
	if !h.ready(c) || !requireAllDomainsScope(c) {
		return
	}
	n, err := h.Remote.RevokeAllCredentials(c.Request.Context(), strings.TrimSpace(c.Param("id")), strings.TrimSpace(c.Param("sid")), h.actor(c))
	if err != nil {
		writeRemoteError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"revoked": n})
}

// AddAllow 添加出站白名单规则（超级管理员 + Step-Up）。
func (h *PluginRemoteHandler) AddAllow(c *gin.Context) {
	if !h.ready(c) || !h.sensitive(c) {
		return
	}
	var body remote.AllowInput
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "INVALID_PARAMS"})
		return
	}
	entry, err := h.Remote.AddAllow(c.Request.Context(), strings.TrimSpace(c.Param("id")), body, h.actor(c))
	if err != nil {
		writeRemoteError(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"rule": entry})
}

// DeleteAllow 删除白名单规则（收紧类操作）。
func (h *PluginRemoteHandler) DeleteAllow(c *gin.Context) {
	if !h.ready(c) || !requireAllDomainsScope(c) {
		return
	}
	id, err := strconv.ParseInt(c.Param("rid"), 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "INVALID_PARAMS"})
		return
	}
	if err := h.Remote.DeleteAllow(c.Request.Context(), strings.TrimSpace(c.Param("id")), id, h.actor(c)); err != nil {
		writeRemoteError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// RotateKey 轮换签名密钥（超级管理员 + Step-Up）。旧公钥在宽限期内仍被列出。
func (h *PluginRemoteHandler) RotateKey(c *gin.Context) {
	if !h.ready(c) || !h.sensitive(c) {
		return
	}
	var body struct {
		GraceHours int `json:"grace_hours"`
	}
	_ = c.ShouldBindJSON(&body) // 缺省使用默认宽限期
	grace := time.Duration(0)
	if body.GraceHours > 0 {
		grace = min(time.Duration(body.GraceHours)*time.Hour, 30*24*time.Hour)
	}
	k, err := h.Remote.RotateKey(c.Request.Context(), strings.TrimSpace(c.Param("id")), grace, h.actor(c))
	if err != nil {
		writeRemoteError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"key": k})
}

// RevokeKey 立即撤销密钥（超级管理员 + Step-Up）。
func (h *PluginRemoteHandler) RevokeKey(c *gin.Context) {
	if !h.ready(c) || !h.sensitive(c) {
		return
	}
	if err := h.Remote.RevokeKey(c.Request.Context(), strings.TrimSpace(c.Param("id")), strings.TrimSpace(c.Param("kid")), h.actor(c)); err != nil {
		writeRemoteError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
