package main

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/api/handlers"
	"github.com/bushixiucai/urmail/internal/certs"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/db/isolation"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/platform/pluginsecret"
	"github.com/bushixiucai/urmail/internal/secrets"
	"github.com/bushixiucai/urmail/internal/services/gateway"
	"github.com/bushixiucai/urmail/internal/services/integration/apptools"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
	"github.com/bushixiucai/urmail/internal/services/integration/remote"
	"github.com/bushixiucai/urmail/internal/services/workspace/aitask"
	"github.com/bushixiucai/urmail/internal/services/workspace/mailops"
	"github.com/bushixiucai/urmail/internal/store"
)

// pluginRuntime 汇总扩展运行时组件：远程 Provider、core:app_tools@1、core:mail@1 与 SafeMode 探针。
type pluginRuntime struct {
	Remote   *remote.Service
	AppTools *apptools.Service
	MailOps  *mailops.Service
	SafeMode gateway.SafeModeChecker
}

// pluginRuntimeConfig holds urmaild configuration needed to wire core:mail@1 and remote/app_tools runtimes.
type pluginRuntimeConfig struct {
	PlatformPool   *db.Pool
	BackgroundPool *db.Pool
	SecretBox      handlers.SecretsBox
	BaseURL        string
	IMAPAddr       string
	SMTPAddr       string
	MyHostname     string
	Logger         *zap.Logger
}

// platformPluginSource 以平台作用域读取应用记录（remote.PluginSource / apptools.PluginSource）。
type platformPluginSource struct{ store *plugin.PGStore }

func (s platformPluginSource) scoped(ctx context.Context) context.Context {
	return isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform})
}

func (s platformPluginSource) GetPlugin(ctx context.Context, id string) (plugin.PluginRecord, error) {
	return s.store.GetPlugin(s.scoped(ctx), id)
}

func (s platformPluginSource) ListPlugins(ctx context.Context) ([]plugin.PluginRecord, error) {
	return s.store.ListPlugins(s.scoped(ctx))
}

func pgRecoverySafeMode(pool *db.Pool) gateway.SafeModeChecker {
	if pool == nil || pool.Pool == nil {
		return nil
	}
	return func(ctx context.Context) (bool, error) {
		scopedCtx := isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform})
		var active bool
		err := pool.QueryRow(scopedCtx, `SELECT COALESCE((SELECT active FROM ops.recovery_mode_state WHERE id = 1), false)`).Scan(&active)
		return active, err
	}
}

func appToolsAuditFunc(pool *db.Pool) func(ctx context.Context, e apptools.Event) {
	if pool == nil || pool.Pool == nil {
		return nil
	}
	return func(ctx context.Context, e apptools.Event) {
		auditCtx := isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform})
		detail, _ := json.Marshal(map[string]any{
			"tool_id":      e.ToolID,
			"risk":         e.Risk,
			"mailbox_id":   e.MailboxID,
			"auth_type":    e.AuthType,
			"outcome":      e.Outcome,
			"duration_ms":  e.DurationMS,
			"output_bytes": e.OutputBytes,
		})
		_, _ = db.Queries(pool).CreateAuditLog(auditCtx, store.CreateAuditLogParams{
			TenantID:   pgtype.Int8{Int64: plugin.BuiltinTenantID, Valid: true},
			Action:     e.Action,
			TargetType: pgtype.Text{String: "plugin", Valid: true},
			TargetID:   pgtype.Text{String: e.PluginID, Valid: e.PluginID != ""},
			Detail:     detail,
		})
	}
}

// buildPluginRuntime 构造远程 Provider、core:app_tools@1 与 core:mail@1 运行时，并安装进程级远程调度器。
//
// 签名私钥必须经主密钥加密落库，因此没有主密钥（仅开发模式可能发生）时不启用远程 Provider；
// 回调令牌密钥由主密钥派生（带用途标签），多实例共享同一主密钥即共享同一令牌密钥。
func buildPluginRuntime(cfg pluginRuntimeConfig) *pluginRuntime {
	rt := &pluginRuntime{}
	pool := cfg.PlatformPool.Pool
	source := platformPluginSource{store: plugin.NewPGStore(pool)}
	rt.SafeMode = pgRecoverySafeMode(cfg.PlatformPool)
	pluginHostURL := os.Getenv("URMAIL_PLUGIN_HOST_URL")
	controlSecret := pluginsecret.HostControl(os.Getenv, nil)

	if box, ok := cfg.SecretBox.(*secrets.Box); ok && box != nil {
		if tokens, err := remote.NewTokenSigner(box.DeriveKey("plugin-remote-token-v1")); err == nil {
			rStore := remote.NewStore(pool)
			rt.Remote = remote.New(remote.Config{
				Store:       rStore,
				Keys:        remote.NewKeyManager(rStore, box),
				Plugins:     source,
				Tokens:      tokens,
				CallbackURL: cfg.BaseURL + "/api/plugin/v1/call",
				Audit:       handlers.PluginRemoteAuditFunc(cfg.PlatformPool),
			})
			plugin.SetRemoteDispatcher(rt.Remote)
		} else {
			cfg.Logger.Warn("remote provider disabled: cannot derive token secret", zap.Error(err))
		}
	} else {
		cfg.Logger.Warn("remote provider disabled: no master key available")
	}

	rt.AppTools = apptools.New(apptools.Config{
		Plugins:  source,
		Access:   plugin.NewPGWorkspaceAccessStore(pool),
		Caller:   plugin.ProviderClient{BaseURL: pluginHostURL, ControlSecret: controlSecret},
		SafeMode: apptools.SafeModeFunc(rt.SafeMode),
		Audit:    appToolsAuditFunc(cfg.PlatformPool),
	})

	var loopback *certs.LoopbackCertificatePolicy
	if host := strings.TrimSpace(cfg.MyHostname); host != "" {
		loopback = &certs.LoopbackCertificatePolicy{ServerName: host, SkipVerification: true}
	}
	masterUser := strings.TrimSpace(os.Getenv("URMAIL_DOVECOT_MASTER_USER"))
	masterSecret := deriveDovecotMasterSecret(cfg.SecretBox)
	aiSvc := aitask.NewMailboxService(
		cfg.PlatformPool,
		aitask.HostProvider{Client: plugin.ProviderClient{BaseURL: pluginHostURL, ControlSecret: controlSecret}},
		plugin.NewPGWorkspaceAccessStore(pool),
	)
	var maySend mailops.MaySendFunc
	if cfg.BackgroundPool != nil {
		maySend = handlers.MailAllowed(db.Queries(cfg.BackgroundPool))
	}
	rt.MailOps = mailops.New(mailops.Config{
		Dialer: mailops.MasterDialerAdapter{
			Dialer: mailbox.MasterUserDialer{
				Addr:                  cfg.IMAPAddr,
				MasterUser:            masterUser,
				MasterSecret:          masterSecret,
				LoopbackPolicy:        loopback,
				AuthenticationSecrets: cfg.SecretBox,
			},
		},
		Submitter:       mailbox.NetSubmitter{Addr: cfg.SMTPAddr},
		MasterUser:      masterUser,
		MasterSecret:    masterSecret,
		Store:           mailops.NewPGStore(pool),
		SendRateLimiter: mailops.NewFixedWindowSendLimiter(0, time.Hour),
		MaySend:         maySend,
		Purger:          mailops.AITaskServicePurger{Service: aiSvc},
	})
	return rt
}
