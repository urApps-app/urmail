package main

import (
	"context"
	"hash/fnv"
	"time"

	"go.uber.org/zap"

	"github.com/bushixiucai/urmail/internal/config"
)

// startBackgroundWorker is the common startup boundary for workers that may
// submit external work or consume durable side-effect leases. API handlers,
// SMTP policy/milters and configuration convergence do not pass this boundary.
func startBackgroundWorker(ctx context.Context, cfg *config.Config, run func(context.Context)) bool {
	if !cfg.BackgroundWorkersAllowed() {
		return false
	}
	go run(ctx)
	return true
}

func periodicStartJitter(key string, interval time.Duration) time.Duration {
	if interval < 2*time.Second || key == "" {
		return 0
	}
	maxJitter := min(interval/4, 5*time.Second)
	if maxJitter <= 0 {
		return 0
	}
	h := fnv.New32a()
	_, _ = h.Write([]byte(key))
	return time.Duration(int64(h.Sum32()) % int64(maxJitter))
}

func startPeriodicWorker(ctx context.Context, cfg *config.Config, interval time.Duration, warning string, once func(context.Context) error, logger *zap.Logger) bool {
	return startBackgroundWorker(ctx, cfg, func(ctx context.Context) {
		if delay := periodicStartJitter(warning, interval); delay > 0 {
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			if err := once(ctx); err != nil && ctx.Err() == nil {
				logger.Warn(warning, zap.Error(err))
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})
}
