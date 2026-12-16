package db_test

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/testdb"
)

// Restoring a snapshot must not revive durable bearer credentials that were
// revoked or expired after the snapshot was taken. The quarantine revokes and
// expires every restored credential class while keeping the audit rows.
func TestHoldRestoredSideEffectsInvalidatesRestoredBearerCredentials(t *testing.T) {
	dsn := testdb.New(t)
	ctx := context.Background()
	migration, err := db.NewMigrator(dsn)
	if err != nil {
		t.Fatal(err)
	}
	if err = migration.Up(ctx); err != nil {
		_ = migration.Close()
		t.Fatal(err)
	}
	if err = migration.Close(); err != nil {
		t.Fatal(err)
	}
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(ctx) }()
	if _, err = conn.Exec(ctx, "SET ROLE urmail_platform"); err != nil {
		t.Fatal(err)
	}
	_, err = conn.Exec(ctx, `DO $$ DECLARE b bigint;t bigint;d bigint;m bigint; BEGIN
 INSERT INTO brands(slug,name) VALUES('restore-cred','RestoreCred') RETURNING id INTO b;
 INSERT INTO tenants(brand_id,name,slug,status) VALUES(b,'RestoreCred','restore-cred','active') RETURNING id INTO t;
 INSERT INTO domains(tenant_id,fqdn,status,verification_token,verified_at) VALUES(t,'restore-cred.example.test','active','fixture',now()) RETURNING id INTO d;
 INSERT INTO mailboxes(tenant_id,domain_id,local_part,address,password_hash,quota_bytes) VALUES(t,d,'cred','cred@restore-cred.example.test','unused',1024) RETURNING id INTO m;
 INSERT INTO mailbox_app_passwords(tenant_id,mailbox_id,name,prefix,password_hash,expires_at) VALUES(t,m,'restore app','apprestore','hash',now()+interval '30 days');
 INSERT INTO identity.api_keys(tenant_id,created_by_user_id,name,prefix,key_hash,scope_level,scopes,expires_at) VALUES(t,1,'restore key','apirestore','hash','tenant','{}',now()+interval '30 days');
 INSERT INTO identity.personal_access_tokens(tenant_id,mailbox_id,user_id,name,prefix,token_hash,scopes,expires_at) VALUES(t,m,1,'restore pat','patrestore','hash','{}',now()+interval '30 days');
 INSERT INTO identity.oauth_tokens(client_id,tenant_id,user_id,mailbox_id,access_token_hash,refresh_token_hash,family_id,scopes,expires_at,refresh_expires_at) VALUES('restore-client',t,1,m,'access-restore','refresh-restore','family-restore','{}',now()+interval '30 days',now()+interval '60 days');
 INSERT INTO identity.oauth_authorization_codes(code_hash,client_id,tenant_id,user_id,mailbox_id,redirect_uri,scopes,code_challenge,expires_at) VALUES('code-restore','restore-client',t,1,m,'https://example.test/cb','{}','challenge',now()+interval '30 days');
 INSERT INTO identity.oauth_device_codes(device_code_hash,user_code,client_id,status,tenant_id,user_id,mailbox_id,expires_at) VALUES('device-restore','USER-RESTORE','restore-client','authorized',t,1,m,now()+interval '30 days');
 INSERT INTO identity.client_devices(tenant_id,device_id,platform,device_name) VALUES(t,'restore-device','test','test');
 INSERT INTO integration.plugins(id,version,image_digest,manifest) VALUES('restore-plugin','1.0.0','sha256:fixture','{}');
 INSERT INTO integration.app_remote_credentials(tenant_id,plugin_id,service_id,cred_id,secret_hash,expires_at) VALUES(t,'restore-plugin','restore_service','rc_0123456789abcdef',repeat('a',64),now()+interval '30 days');
END $$;`)
	if err != nil {
		t.Fatalf("seed restored credentials: %v", err)
	}
	if err = db.HoldRestoredSideEffects(ctx, dsn, "credential-restore"); err != nil {
		t.Fatalf("HoldRestoredSideEffects: %v", err)
	}
	checks := []struct {
		name  string
		query string
	}{
		{"mailbox_app_passwords", `SELECT count(*)=1 AND bool_and(revoked_at IS NOT NULL AND expires_at<=now()) FROM mailbox_app_passwords`},
		{"identity.api_keys", `SELECT count(*)=1 AND bool_and(revoked_at IS NOT NULL AND expires_at<=now()) FROM identity.api_keys`},
		{"identity.personal_access_tokens", `SELECT count(*)=1 AND bool_and(revoked_at IS NOT NULL AND expires_at<=now()) FROM identity.personal_access_tokens`},
		{"identity.oauth_tokens", `SELECT count(*)=1 AND bool_and(revoked_at IS NOT NULL AND expires_at<=now() AND refresh_expires_at<=now()) FROM identity.oauth_tokens`},
		{"identity.oauth_authorization_codes", `SELECT count(*)=1 AND bool_and(expires_at<=now() AND consumed_at IS NOT NULL) FROM identity.oauth_authorization_codes`},
		{"identity.oauth_device_codes", `SELECT count(*)=1 AND bool_and(expires_at<=now() AND status='expired') FROM identity.oauth_device_codes`},
		{"identity.client_devices", `SELECT count(*)=1 AND bool_and(revoked_at IS NOT NULL) FROM identity.client_devices`},
		{"integration.app_remote_credentials", `SELECT count(*)=1 AND bool_and(revoked_at IS NOT NULL AND expires_at<=now()) FROM integration.app_remote_credentials`},
	}
	for _, check := range checks {
		var ok bool
		if err = conn.QueryRow(ctx, check.query).Scan(&ok); err != nil || !ok {
			t.Errorf("%s remained usable after restore quarantine: ok=%v err=%v", check.name, ok, err)
		}
	}
}
