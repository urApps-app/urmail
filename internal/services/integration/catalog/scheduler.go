package catalog

import (
	"context"
	"os"
	"strings"
	"time"

	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

const (
	// DefaultInitialDelay is the default delay before the first scheduled catalog sync.
	DefaultInitialDelay = 30 * time.Second
	// DefaultSyncInterval is the default interval between periodic catalog syncs.
	DefaultSyncInterval = 6 * time.Hour
	// EnvCatalogSyncInterval overrides the periodic catalog sync interval when set to a positive duration.
	EnvCatalogSyncInterval = "URMAIL_CATALOG_SYNC_INTERVAL"
)

// ActionAuditor records audit events for automated catalog updates.
type ActionAuditor interface {
	LogPluginAction(ctx context.Context, actorUserID, tenantID int64, action, pluginID, digest, authMethod, detail string)
}

// SchedulerConfig configures a periodic catalog sync and safe auto-update Scheduler.
type SchedulerConfig struct {
	InitialDelay time.Duration
	Interval     time.Duration
	Catalog      *Service
	Plugins      *plugin.Service
	Auditor      ActionAuditor
	CoreVersion  string
	BundledDir   string
	Logger       *zap.Logger
}

// Scheduler periodically syncs enabled catalog sources and applies safe auto-updates
// for installed plugins with AutoUpdate enabled.
type Scheduler struct {
	InitialDelay time.Duration
	Interval     time.Duration
	Catalog      *Service
	Plugins      *plugin.Service
	Auditor      ActionAuditor
	CoreVersion  string
	BundledDir   string
	Logger       *zap.Logger
}

// NewScheduler creates a Scheduler with default InitialDelay (30s) and Interval (6h or URMAIL_CATALOG_SYNC_INTERVAL).
func NewScheduler(cfg SchedulerConfig) *Scheduler {
	initialDelay := cfg.InitialDelay
	if initialDelay <= 0 {
		initialDelay = DefaultInitialDelay
	}
	interval := cfg.Interval
	if interval <= 0 {
		interval = parseIntervalFromEnv(DefaultSyncInterval)
	}
	bundledDir := strings.TrimSpace(cfg.BundledDir)
	if bundledDir == "" {
		bundledDir = DefaultBundledDir
	}
	logger := cfg.Logger
	if logger == nil {
		logger = zap.NewNop()
	}
	return &Scheduler{
		InitialDelay: initialDelay,
		Interval:     interval,
		Catalog:      cfg.Catalog,
		Plugins:      cfg.Plugins,
		Auditor:      cfg.Auditor,
		CoreVersion:  cfg.CoreVersion,
		BundledDir:   bundledDir,
		Logger:       logger,
	}
}

func parseIntervalFromEnv(fallback time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv(EnvCatalogSyncInterval))
	if raw == "" {
		return fallback
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d <= 0 {
		return fallback
	}
	return d
}

// Run starts the periodic sync and auto-update loop until ctx is canceled.
func (s *Scheduler) Run(ctx context.Context) {
	if s == nil || s.Catalog == nil {
		return
	}
	logger := s.logger()

	if s.InitialDelay > 0 {
		timer := time.NewTimer(s.InitialDelay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}

	if err := s.SyncAndAutoUpdate(ctx); err != nil && ctx.Err() == nil {
		logger.Warn("catalog sync and auto-update pass failed", zap.Error(err))
	}

	interval := s.Interval
	if interval <= 0 {
		interval = DefaultSyncInterval
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := s.SyncAndAutoUpdate(ctx); err != nil && ctx.Err() == nil {
				logger.Warn("catalog sync and auto-update pass failed", zap.Error(err))
			}
		}
	}
}

// SyncAndAutoUpdate syncs all enabled catalog sources and applies eligible same-major,
// zero-permission-expansion auto-updates for applications with AutoUpdate enabled.
func (s *Scheduler) SyncAndAutoUpdate(ctx context.Context) error {
	if s == nil || s.Catalog == nil {
		return nil
	}
	logger := s.logger()

	sources, err := s.Catalog.ListSources(ctx)
	if err != nil {
		return err
	}
	for _, src := range sources {
		if !src.Enabled {
			continue
		}
		if _, syncErr := s.Catalog.SyncSource(ctx, src.ID); syncErr != nil {
			logger.Warn("catalog source sync failed",
				zap.Int64("source_id", src.ID),
				zap.String("source_name", src.Name),
				zap.Error(syncErr),
			)
		}
	}

	if s.Plugins == nil {
		return nil
	}
	plugins, err := s.Plugins.ListPlugins(ctx)
	if err != nil {
		return err
	}
	core := s.Plugins.ContractsFor(ctx, s.normalizedCoreVersion())
	for _, pl := range plugins {
		data, opts, found, err := s.Catalog.VerifiedAutomaticUpdate(ctx, s.Plugins, pl, core)
		if err != nil {
			logger.Warn("catalog auto-update verification failed", zap.String("plugin_id", pl.ID), zap.Error(err))
			continue
		}
		if !found {
			continue
		}
		pkg, err := s.Plugins.InstallPackageWithOptions(ctx, data, opts)
		if err != nil {
			logger.Warn("failed to install plugin auto-update", zap.String("plugin_id", pl.ID), zap.Error(err))
			continue
		}
		if s.Auditor != nil {
			s.Auditor.LogPluginAction(ctx, 0, 1, "plugin_auto_update", pkg.PluginID, pkg.Digest, "system:catalog-scheduler", pkg.Version)
		}
	}
	return nil
}

func (s *Scheduler) normalizedCoreVersion() string {
	return contracts.NormalizeCoreVersion(s.CoreVersion)
}

func (s *Scheduler) logger() *zap.Logger {
	if s != nil && s.Logger != nil {
		return s.Logger
	}
	return zap.NewNop()
}
