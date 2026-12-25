package gateway

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/testdb"
)

func TestOpsCertificateBoundary(t *testing.T) {
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		d             time.Duration
		expired, soon bool
	}{
		{-time.Hour, true, false}, {0, true, false}, {time.Second, false, true}, {14 * 24 * time.Hour, false, false},
	} {
		if expired, soon := opsCertificateWindow(now, now.Add(tc.d)); expired != tc.expired || soon != tc.soon {
			t.Errorf("bad expiry classification for %v", tc.d)
		}
	}
}

func TestOpsSnapshotPostgres(t *testing.T) {
	ctx := context.Background()
	dsn := testdb.New(t)
	testdb.MigrateTo(t, dsn, 291)
	pool, err := db.OpenPlatform(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	run := func(q string) {
		t.Helper()
		if _, e := pool.Exec(ctx, q); e != nil {
			t.Fatal(e)
		}
	}
	r := &pgPluginOpsReader{pool: pool.Pool}
	snapshot := func() map[string]any {
		t.Helper()
		status, e := r.GetOpsStatus(ctx)
		if e != nil {
			t.Fatal(e)
		}
		return status
	}
	run(`INSERT INTO brands(slug,name) VALUES('fixture','Fixture');
 INSERT INTO tenants(brand_id,name,slug,status) VALUES(1,'Fixture','fixture','active');
 INSERT INTO domains(tenant_id,fqdn,mode,status,verification_token,verified_at) VALUES(1,'fixture.test','delegated','active','fixture',now());
 INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,quota_bytes)
 SELECT 1,1,'user'||k,'user'||k||'@fixture.test','x',-1 FROM generate_series(1,45) k;
 UPDATE mailboxes SET bytes_used=2307783690 WHERE local_part='user1';`)
	s := snapshot()
	if s["mailbox_unlimited"] != 45 || s["mailbox_limited_bytes"] != int64(0) || s["mailbox_quota_bytes"] != int64(0) {
		t.Fatal("unlimited usage included in quota")
	}
	run(`INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,quota_bytes)
 SELECT 1,1,'limited'||k,'limited'||k||'@fixture.test','x',536870912 FROM generate_series(1,3) k;
 UPDATE mailboxes SET bytes_used=6689710 WHERE local_part='limited1';
 INSERT INTO operational_alerts(alert_key,kind,state) SELECT 'synthetic-'||k,'example','firing' FROM generate_series(1,13) k;
 INSERT INTO integration.plugins(id,version,image_digest,manifest,config_encrypted,enabled) SELECT 'example'||k,'1.0.0','fake'||k,'{}','',k<=31 FROM generate_series(1,34) k;
 INSERT INTO integration.outbox_events(event_type,status,payload,created_at) VALUES ('a','failed','{}',now()-interval '7 days'),('b','failed','{}',now()),('c','pending','{}',now());
 INSERT INTO backup_runs(run_uid,state,error) VALUES('example123','failed','TEST_ONLY_MARKER timeout');
 INSERT INTO delivery_events(queue_id,status,recipient) SELECT 'Q'||k,'sent','ok@test.invalid' FROM generate_series(1,90) k;
 INSERT INTO delivery_events(queue_id,status,recipient) VALUES('B','bounced','b@test.invalid'),('B','bounced',NULL);`)
	s = snapshot()
	sources := s["sources"].(map[string]bool)
	for _, k := range []string{"delivery", "mailboxes", "resources", "plugins", "domains", "backups", "alerts", "certificates", "outbox"} {
		if !sources[k] {
			t.Errorf("missing %s", k)
		}
	}
	if sources["queue"] || s["deferred_count"] != nil || s["queue_depth"] != nil {
		t.Fatal("unobserved snapshot fabricated")
	}
	if s["mailbox_limited_bytes"] != int64(6689710) || s["mailbox_quota_bytes"] != int64(1610612736) || s["mailbox_storage_bytes"] != int64(2314473400) || s["mailbox_over_quota"] != 0 {
		t.Fatalf("quota: %v", s)
	}
	if s["outbox_failed"] != 2 || s["outbox_failed_created_24h"] != 1 || s["outbox_pending"] != 1 {
		t.Fatal("outbox cohorts")
	}
	alerts := s["alerts"].(map[string]any)
	plugins := s["plugins"].(map[string]any)
	if alerts["firing_count"] != 13 || len(alerts["items"].([]map[string]any)) != 10 || plugins["total"] != 34 || plugins["enabled"] != 31 || len(plugins["items"].([]map[string]any)) != 30 {
		t.Fatal("wrong total or preview limit")
	}
	raw, _ := json.Marshal(s)
	if strings.Contains(string(raw), "TEST_ONLY_MARKER") || s["last_backup_error"] != "timeout" {
		t.Fatal("raw error exposed or missing category")
	}
	counts := s["delivery_24h"].(map[string]int)
	if counts["sent"] != 90 || counts["bounced"] != 1 || counts["unassigned"] != 1 || len(s["recent_delivery_errors"].([]map[string]any)) != 1 {
		t.Fatalf("bounce counted twice: %v", counts)
	}
	run(`INSERT INTO delivery_events(instance,queue_id,lifecycle_id,status,recipient)
 VALUES('a','C','1','deferred','one@test.invalid'),('a','C','1','deferred','one@test.invalid'),('a','C','1','sent','one@test.invalid'),
 ('a','C','1','bounced','two@test.invalid'),('b','C','1','sent','one@test.invalid'),('a','C','2','bounced','one@test.invalid'),
 ('a','D','1','deferred','pending@test.invalid');
 UPDATE mailboxes SET bytes_used=1610612737 WHERE local_part='limited1';
 UPDATE mailboxes SET usage_measured_at=NULL WHERE local_part='limited2';
 UPDATE mailboxes SET quota_bytes=0 WHERE local_part='limited3';
 UPDATE mailboxes SET status='deleted' WHERE local_part='user45';
 UPDATE operational_alerts SET state='resolved',resolved_at=now()-interval '2 hours';
 UPDATE operational_alerts SET resolved_at=now(),last_seen_at=now()-interval '2 days' WHERE alert_key='synthetic-3';
 UPDATE operational_alerts SET resolved_at=now()-interval '25 hours' WHERE alert_key='synthetic-4';`)
	s = snapshot()
	alerts = s["alerts"].(map[string]any)
	if alerts["resolved_count"] != 12 || alerts["items"].([]map[string]any)[0]["alert_key"] != "synthetic-3" {
		t.Fatal("recovery window, ordering or total was truncated")
	}
	if alerts["firing_count"] != 0 {
		t.Fatal("resolved alerts still counted")
	}
	counts = s["delivery_24h"].(map[string]int)
	if counts["sent"] != 92 || counts["bounced"] != 3 || counts["deferred"] != 1 || counts["deferred_attempts"] != 3 {
		t.Fatalf("recipient identity: %v", counts)
	}
	// Null-sender local LMTP/dovecot DSN deliveries (including transiently
	// deferred-then-delivered DSNs) must NOT inflate sent or deferred counts,
	// whereas genuine local LMTP deliveries with a non-empty sender still count.
	run(`INSERT INTO delivery_events(instance,queue_id,lifecycle_id,sender,relay,status,recipient,occurred_at)
 VALUES('a','DSN1','1','','mail.fixture.test[private/dovecot-lmtp]','sent','user1@fixture.test',now()),
 ('a','DSN2','1','','127.0.0.1[127.0.0.1]:10025','sent','user1@fixture.test',now()),
 ('a','DSN3','1','','mail.fixture.test[private/dovecot-lmtp]','deferred','user1@fixture.test',now()-interval '2 seconds'),
 ('a','DSN3','1','','mail.fixture.test[private/dovecot-lmtp]','sent','user1@fixture.test',now()-interval '1 second'),
 ('a','LOCAL1','1','alice@remote.test','mail.fixture.test[private/dovecot-lmtp]','sent','user1@fixture.test',now());`)
	s = snapshot()
	counts = s["delivery_24h"].(map[string]int)
	if counts["sent"] != 93 || counts["deferred"] != 1 {
		t.Fatalf("local LMTP DSN distorted sent/deferred counts: %v (want sent=93 deferred=1)", counts)
	}
	if s["mailbox_unlimited"] != 44 || s["mailbox_zero_quota"] != 0 || s["mailbox_quota_bytes"] != int64(1342177280) || s["mailbox_over_quota"] != 1 || s["mailbox_usage_unknown"] != 1 {
		t.Fatalf("usage boundary: %+v", s)
	}
	run("ALTER TABLE operational_alerts RENAME TO unavailable")
	s = snapshot()
	if s["alerts"] != nil || s["sources"].(map[string]bool)["alerts"] {
		t.Fatal("query failure became a healthy empty list")
	}
	if _, err = r.ListAlerts(ctx, 10); err == nil {
		t.Fatal("failure hidden")
	}
}
