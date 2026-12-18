package notify

import (
	"context"
	"testing"

	"github.com/bushixiucai/urmail/internal/store"
)

func TestOnboardingAlertEpisodes(t *testing.T) {
	p := notificationDatabase(t)
	ctx := context.Background()
	// Keep the seed and hourly checks on a single transaction timestamp,
	// including when this test runs across a UTC hour boundary.
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	q := store.New(tx)
	run := func(sql string) {
		t.Helper()
		if _, err := tx.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	check := func(sql string) {
		t.Helper()
		var ok bool
		if err := tx.QueryRow(ctx, sql).Scan(&ok); err != nil || !ok {
			t.Fatalf("check %s: %v", sql, err)
		}
	}
	evaluate := func() {
		t.Helper()
		if err := q.PlatformRefreshDNSOnboardingAlerts(ctx); err != nil {
			t.Fatal(err)
		}
		if err := q.PlatformEnqueueDNSOnboardingAlerts(ctx); err != nil {
			t.Fatal(err)
		}
	}
	run(`INSERT INTO brands(slug,name) VALUES('test','Test');
 INSERT INTO tenants(brand_id,name,slug,status) VALUES(1,'Test','test','active');
 INSERT INTO domains(tenant_id,fqdn,mode,status,verification_token,verified_at) VALUES(1,'test.invalid','delegated','active','test',now());
 INSERT INTO onboarding_tasks(tenant_id,domain_id,status,last_error_code,created_at) VALUES
 (1,1,'failed','SUPERSEDED_BY_EXPLICIT_RETRY',now()-interval '2 days'),
 (1,1,'completed',NULL,now()),(1,1,'failed',NULL,now()),(1,1,'blocked','RESTORE_RECONCILIATION_REQUIRED',now()),
 (1,1,'running',NULL,now()-interval '16 minutes'),(1,1,'pending',NULL,now()),
 (1,1,'failed','',now()),(1,1,'blocked','SUPERSEDED_BY_EXPLICIT_RETRY',now());
 INSERT INTO operational_alerts(alert_key,tenant_id,kind,state,first_seen_at,last_seen_at) VALUES
 ('onboarding:1',1,'onboarding_requires_review','firing',now()-interval '2 days',now()-interval '1 day'),
 ('onboarding:3',1,'onboarding_requires_review','firing',now()-interval '2 hours',now()),
 ('independent',1,'telemetry_resource_pressure','firing',now(),now());
 INSERT INTO notification_outbox(tenant_id,kind,message_key,params,dedupe_key,channel,state)
 SELECT 1,kind,'notification.'||kind,'{"workflow":"onboarding"}',alert_key||':'||to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD-HH24'),'in_app','delivered'
 FROM operational_alerts WHERE alert_key LIKE 'onboarding:%';`)
	evaluate()
	evaluate()
	check(`SELECT state='resolved' AND resolved_at>last_seen_at AND last_seen_at>first_seen_at FROM operational_alerts WHERE alert_key='onboarding:1'`)
	check(`SELECT array_agg(alert_key ORDER BY alert_key)=ARRAY['independent','onboarding:3','onboarding:4','onboarding:5','onboarding:7','onboarding:8'] FROM operational_alerts WHERE state='firing'`)
	check(`SELECT count(*)=6 AND count(params->>'episode')=4 FROM notification_outbox WHERE kind='onboarding_requires_review'`)
	check(`SELECT count(*)=4 FROM notification_outbox WHERE params->>'domain'='test.invalid' AND params->>'episode' IS NOT NULL AND params->>'task_id' IS NOT NULL`)
	states, err := q.PlatformOperationalStateCounts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int64{}
	for _, s := range states {
		if s.Kind == "onboarding" {
			counts[s.Status] = s.Count
		}
	}
	if counts["superseded"] != 1 || counts["failed"] != 2 || counts["blocked"] != 2 {
		t.Fatal(counts)
	}
	run(`UPDATE onboarding_tasks SET status='completed' WHERE id=3;
 UPDATE onboarding_tasks SET status='failed',last_error_code='ONBOARDING_RETRIES_EXHAUSTED' WHERE id=2;`)
	evaluate()
	check(`SELECT state='firing' FROM operational_alerts WHERE alert_key='onboarding:2'`)
	check(`SELECT state='resolved' FROM operational_alerts WHERE alert_key='onboarding:3'`)
	// The original delivery predates the reopened episode, within the same hour.
	run(`UPDATE notification_outbox SET created_at=now()-interval '1 microsecond' WHERE dedupe_key LIKE 'onboarding:3:%'`)
	run(`UPDATE onboarding_tasks SET status='failed' WHERE id=3`)
	evaluate()
	evaluate()
	check(`SELECT count(*)=2 AND count(params->>'episode')=1 FROM notification_outbox WHERE dedupe_key LIKE 'onboarding:3:%'`)
	check(`SELECT count(*)=1 FROM notification_outbox WHERE dedupe_key LIKE 'onboarding:1:%'`)
}
