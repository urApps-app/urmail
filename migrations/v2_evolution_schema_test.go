package migrations_test

import (
	"io/fs"
	"strings"
	"testing"

	"github.com/bushixiucai/urmail/migrations"
)

func TestV2EvolutionMigrationsPresentAndValid(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name         string
		upFile       string
		downFile     string
		upContains   []string
		downContains []string
	}{
		{
			name:     "0183_oauth_dual_subject_and_devices",
			upFile:   "0183_oauth_dual_subject_and_devices.up.sql",
			downFile: "0183_oauth_dual_subject_and_devices.down.sql",
			upContains: []string{
				"identity.oauth_clients",
				"trust_tier",
				"is_official_public",
				"identity.oauth_authorization_codes",
				"identity.oauth_tokens",
				"sub_type",
				"account_profile_id",
				"device_id",
				"identity.oauth_device_codes",
				"device_code_hash",
				"user_code",
				"interval_seconds",
				"identity.client_devices",
				"push_token_encrypted",
				"ENABLE ROW LEVEL SECURITY",
			},
			downContains: []string{
				"DROP TABLE IF EXISTS identity.client_devices",
				"DROP TABLE IF EXISTS identity.oauth_device_codes",
				"DROP COLUMN IF EXISTS sub_type",
				"DROP COLUMN IF EXISTS trust_tier",
			},
		},
		{
			name:     "0184_account_profiles_and_linked_accounts",
			upFile:   "0184_account_profiles_and_linked_accounts.up.sql",
			downFile: "0184_account_profiles_and_linked_accounts.down.sql",
			upContains: []string{
				"CREATE SCHEMA IF NOT EXISTS mailbox",
				"mailbox.account_profiles",
				"primary_mailbox_id",
				"email_identifier",
				"is_external_only",
				"mfa_secret_encrypted",
				"INSERT INTO mailbox.account_profiles",
				"mailbox.linked_accounts",
				"local_dovecot",
				"generic_imap_smtp",
				"credentials_encrypted",
				"sync_cursor_json",
				"ai_consent_granted",
				"INSERT INTO mailbox.linked_accounts",
				"ENABLE ROW LEVEL SECURITY",
				"urmail.tenant_id",
				"urmail.profile_id",
			},
			downContains: []string{
				"DROP POLICY IF EXISTS linked_accounts_isolation ON mailbox.linked_accounts",
				"DROP TABLE IF EXISTS mailbox.linked_accounts",
				"DROP POLICY IF EXISTS account_profiles_isolation ON mailbox.account_profiles",
				"DROP TABLE IF EXISTS mailbox.account_profiles",
			},
		},
		{
			name:     "0185_external_mail_index_and_sync_state",
			upFile:   "0185_external_mail_index_and_sync_state.up.sql",
			downFile: "0185_external_mail_index_and_sync_state.down.sql",
			upContains: []string{
				"mailbox.external_messages",
				"provider_native_id",
				"folder_labels",
				"sync_seq",
				"UNIQUE (linked_account_id, provider_native_id)",
				"mailbox.external_sync_runs",
				"mailbox.external_oauth_apps",
				"client_secret_encrypted",
				"ENABLE ROW LEVEL SECURITY",
				"urmail.tenant_id",
				"urmail.profile_id",
			},
			downContains: []string{
				"DROP POLICY IF EXISTS external_oauth_apps_isolation ON mailbox.external_oauth_apps",
				"DROP TABLE IF EXISTS mailbox.external_oauth_apps",
				"DROP POLICY IF EXISTS external_sync_runs_isolation ON mailbox.external_sync_runs",
				"DROP TABLE IF EXISTS mailbox.external_sync_runs",
				"DROP POLICY IF EXISTS external_messages_isolation ON mailbox.external_messages",
				"DROP TABLE IF EXISTS mailbox.external_messages",
			},
		},
		{
			name:     "0296_client_devices_v2",
			upFile:   "0296_client_devices_v2.up.sql",
			downFile: "0296_client_devices_v2.down.sql",
			upContains: []string{
				"identity.client_devices",
				"mailbox_id",
				"push_mode",
				"device_hpke_pk",
				"relay_grant_encrypted",
				"harmonyos",
				"hms_push_kit",
				"UNIQUE (tenant_id, account_profile_id, device_id)",
				"FORCE ROW LEVEL SECURITY",
				"client_devices_mailbox_isolation",
			},
			downContains: []string{
				"DROP POLICY IF EXISTS client_devices_mailbox_isolation",
				"UNIQUE (tenant_id, device_id)",
				"DROP COLUMN IF EXISTS relay_grant_encrypted",
				"DROP COLUMN IF EXISTS device_hpke_pk",
			},
		},
		{
			name:     "0297_client_batch_idempotency",
			upFile:   "0297_client_batch_idempotency.up.sql",
			downFile: "0297_client_batch_idempotency.down.sql",
			upContains: []string{
				"mailbox.client_batch_idempotency",
				"PRIMARY KEY (tenant_id, account_profile_id, key_sha256)",
				"op_ids",
				"FORCE ROW LEVEL SECURITY",
				"client_batch_idempotency_tenant_isolation",
			},
			downContains: []string{
				"DROP POLICY IF EXISTS client_batch_idempotency_tenant_isolation",
				"DROP TABLE IF EXISTS mailbox.client_batch_idempotency",
			},
		},
		{
			name:     "0298_workspace_change_log",
			upFile:   "0298_workspace_change_log.up.sql",
			downFile: "0298_workspace_change_log.down.sql",
			upContains: []string{
				"workspace.tasks",
				"ADD COLUMN IF NOT EXISTS version",
				"workspace.change_log",
				"FORCE ROW LEVEL SECURITY",
				"pg_notify('urmail_client_events'",
				"trg_workspace_tasks_change_log",
				"trg_workspace_notes_change_log",
				"trg_workspace_notifications_change_log",
			},
			downContains: []string{
				"DROP TABLE IF EXISTS workspace.change_log",
				"DROP COLUMN IF EXISTS version",
			},
		},
		{
			name:     "0299_directory_state",
			upFile:   "0299_directory_state.up.sql",
			downFile: "0299_directory_state.down.sql",
			upContains: []string{
				"identity.directory_state",
				"FORCE ROW LEVEL SECURITY",
				"identity.bump_directory_state",
				"pg_notify('urmail_client_events'",
			},
			downContains: []string{
				"DROP TABLE IF EXISTS identity.directory_state",
				"DROP FUNCTION IF EXISTS identity.bump_directory_state",
			},
		},
		{
			name:     "0300_mailbox_changes_notify",
			upFile:   "0300_mailbox_changes_notify.up.sql",
			downFile: "0300_mailbox_changes_notify.down.sql",
			upContains: []string{
				"public.mailbox_changes",
				"ADD COLUMN IF NOT EXISTS trashed",
				"pg_notify('urmail_client_events'",
			},
			downContains: []string{
				"DROP TRIGGER IF EXISTS trg_public_mailbox_changes_notify",
				"DROP COLUMN IF EXISTS trashed",
			},
		},
		{
			name:     "0301_push_deliveries",
			upFile:   "0301_push_deliveries.up.sql",
			downFile: "0301_push_deliveries.down.sql",
			upContains: []string{
				"integration.push_deliveries",
				"FORCE ROW LEVEL SECURITY",
				"push_deliveries_tenant_isolation",
			},
			downContains: []string{
				"DROP POLICY IF EXISTS push_deliveries_tenant_isolation ON integration.push_deliveries",
				"DROP TABLE IF EXISTS integration.push_deliveries",
			},
		},
		{
			name:     "0302_push_relay_settings",
			upFile:   "0302_push_relay_settings.up.sql",
			downFile: "0302_push_relay_settings.down.sql",
			upContains: []string{
				"push.relay_enabled",
				"push.content_mode",
				"idx_oauth_device_codes_user_code_expires",
			},
			downContains: []string{
				"DROP INDEX IF EXISTS identity.idx_oauth_device_codes_user_code_expires",
				"push.relay_enabled",
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			upBytes, err := fs.ReadFile(migrations.FS, tc.upFile)
			if err != nil {
				t.Fatalf("read %s: %v", tc.upFile, err)
			}
			upSQL := string(upBytes)
			if strings.TrimSpace(upSQL) == "" {
				t.Fatalf("%s is empty", tc.upFile)
			}
			for _, want := range tc.upContains {
				if !strings.Contains(upSQL, want) {
					t.Errorf("%s missing expected fragment %q", tc.upFile, want)
				}
			}

			downBytes, err := fs.ReadFile(migrations.FS, tc.downFile)
			if err != nil {
				t.Fatalf("read %s: %v", tc.downFile, err)
			}
			downSQL := string(downBytes)
			if strings.TrimSpace(downSQL) == "" {
				t.Fatalf("%s is empty", tc.downFile)
			}
			for _, want := range tc.downContains {
				if !strings.Contains(downSQL, want) {
					t.Errorf("%s missing expected fragment %q", tc.downFile, want)
				}
			}
		})
	}
}
