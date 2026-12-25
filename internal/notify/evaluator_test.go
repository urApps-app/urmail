package notify

import (
	"context"
	"testing"
	"time"
)

func TestMapOperationalAlertEvent(t *testing.T) {
	cases := []struct {
		kind      string
		wantEvent string
		wantOK    bool
	}{
		{kind: "telemetry_dns_error", wantEvent: "domain.dns_error.v1", wantOK: true},
		{kind: "quota_warning", wantEvent: "quota.warning.v1", wantOK: true},
		{kind: "ai_budget_exceeded", wantEvent: "quota.warning.v1", wantOK: true},
		{kind: "bounce_rate_high", wantEvent: "bounce_rate.high.v1", wantOK: true},
		{kind: "telemetry_backup_failed", wantEvent: "backup.failed.v1", wantOK: true},
		{kind: "telemetry_resource_pressure", wantEvent: "", wantOK: false},
	}
	for _, tc := range cases {
		got, ok := mapOperationalAlertEvent("host:"+tc.kind, tc.kind)
		if ok != tc.wantOK || got != tc.wantEvent {
			t.Errorf("mapOperationalAlertEvent(%q) = (%q, %v), want (%q, %v)", tc.kind, got, ok, tc.wantEvent, tc.wantOK)
		}
	}
}

func TestDiffPluginAlertsTransitions(t *testing.T) {
	resetPluginAlertsForTest()
	t.Cleanup(resetPluginAlertsForTest)

	c1 := alertEventCandidate{Key: "backup:run-1", EventType: "backup.failed.v1"}
	c2 := alertEventCandidate{Key: "oa:dns:1", EventType: "domain.dns_error.v1"}

	if got := diffPluginAlerts([]alertEventCandidate{c1}); len(got) != 1 || got[0].Key != c1.Key {
		t.Fatalf("first fire got %+v, want [backup:run-1]", got)
	}
	if got := diffPluginAlerts([]alertEventCandidate{c1}); len(got) != 0 {
		t.Fatalf("steady firing should not re-emit, got %+v", got)
	}
	if got := diffPluginAlerts([]alertEventCandidate{c1, c2}); len(got) != 1 || got[0].Key != c2.Key {
		t.Fatalf("new alert should emit once, got %+v", got)
	}
	// Resolve c1 and re-fire it: memory state allows transition emission.
	if got := diffPluginAlerts([]alertEventCandidate{c2}); len(got) != 0 {
		t.Fatalf("resolution should not emit, got %+v", got)
	}
	if got := diffPluginAlerts([]alertEventCandidate{c1, c2}); len(got) != 1 || got[0].Key != c1.Key {
		t.Fatalf("re-fired alert should emit, got %+v", got)
	}
}

func TestEmitPluginOutboxAlertsPersistentDedupe(t *testing.T) {
	pool := notificationDatabase(t)
	ctx := context.Background()
	resetPluginAlertsForTest()
	t.Cleanup(resetPluginAlertsForTest)

	countOutbox := func(eventType, filterCol, filterVal string) int {
		t.Helper()
		var n int
		err := pool.QueryRow(ctx,
			`SELECT count(*) FROM integration.outbox_events WHERE event_type = $1 AND payload->>$2 = $3`,
			eventType, filterCol, filterVal,
		).Scan(&n)
		if err != nil {
			t.Fatalf("count outbox_events: %v", err)
		}
		return n
	}

	// 1. A failed backup_runs row superseded by a newer success must emit 0 events even after restart.
	if _, err := pool.Exec(ctx,
		`INSERT INTO public.backup_runs (run_uid, state, scope, started_at, finished_at, error) VALUES
		 ('run-old-fail-001', 'failed', 'local', now() - interval '2 hours', now() - interval '119 minutes', 'transient'),
		 ('run-new-ok-0002', 'success', 'local', now() - interval '1 hour', now() - interval '59 minutes', '')`,
	); err != nil {
		t.Fatalf("seed superseded backup runs: %v", err)
	}
	emitPluginOutboxAlerts(ctx, pool)
	resetPluginAlertsForTest()
	emitPluginOutboxAlerts(ctx, pool)
	if n := countOutbox("backup.failed.v1", "run_uid", "run-old-fail-001"); n != 0 {
		t.Fatalf("superseded failed backup emitted %d events, want 0", n)
	}

	// 2. A latest failed backup_runs row emits once and never replays after simulated restart.
	if _, err := pool.Exec(ctx,
		`INSERT INTO public.backup_runs (run_uid, state, scope, started_at, finished_at, error)
		 VALUES ('run-latest-fail-3', 'failed', 'local', now() - interval '10 minutes', now() - interval '9 minutes', 'disk full')`,
	); err != nil {
		t.Fatalf("seed latest failed backup run: %v", err)
	}
	emitPluginOutboxAlerts(ctx, pool)
	resetPluginAlertsForTest()
	emitPluginOutboxAlerts(ctx, pool)
	if n := countOutbox("backup.failed.v1", "run_uid", "run-latest-fail-3"); n != 1 {
		t.Fatalf("latest failed backup emitted %d events, want 1", n)
	}

	// 3. A firing operational_alerts row emits once per episode across restarts, and re-emits on a new episode.
	baseTime := time.Now().UTC().Add(-30 * time.Minute)
	if _, err := pool.Exec(ctx,
		`INSERT INTO public.operational_alerts (alert_key, kind, state, first_seen_at, last_seen_at)
		 VALUES ('box:telemetry_backup_stale', 'telemetry_backup_stale', 'firing', $1, $1)`,
		baseTime,
	); err != nil {
		t.Fatalf("seed operational alert: %v", err)
	}
	emitPluginOutboxAlerts(ctx, pool)
	resetPluginAlertsForTest()
	emitPluginOutboxAlerts(ctx, pool)
	if n := countOutbox("backup.failed.v1", "alert_key", "box:telemetry_backup_stale"); n != 1 {
		t.Fatalf("firing operational alert emitted %d events across restart, want 1", n)
	}

	// Resolve and re-fire in a newer episode (resolved_at newer than previous outbox row).
	newEpisode := time.Now().UTC().Add(1 * time.Second)
	if _, err := pool.Exec(ctx,
		`UPDATE public.operational_alerts
		 SET state = 'firing', resolved_at = $1, last_seen_at = $1
		 WHERE alert_key = 'box:telemetry_backup_stale'`,
		newEpisode,
	); err != nil {
		t.Fatalf("re-fire operational alert: %v", err)
	}
	resetPluginAlertsForTest()
	emitPluginOutboxAlerts(ctx, pool)
	if n := countOutbox("backup.failed.v1", "alert_key", "box:telemetry_backup_stale"); n != 2 {
		t.Fatalf("re-fired operational alert emitted %d events, want 2", n)
	}
}
