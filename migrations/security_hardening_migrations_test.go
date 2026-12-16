package migrations_test

import (
	"io/fs"
	"strings"
	"testing"

	"github.com/bushixiucai/urmail/migrations"
)

// TestSecurityHardeningP1MigrationsPresentAndValid guards the P1 security
// remediation migrations: each finding must ship an up/down pair in which the
// up file carries the decisive control and the down file reverses it.
func TestSecurityHardeningP1MigrationsPresentAndValid(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name          string
		upFile        string
		downFile      string
		upContains    []string
		upNotContains []string
		downContains  []string
	}{
		{
			name:     "0274_dovecot_resolver_no_loopback_bypass_F-275f25f590",
			upFile:   "0274_dovecot_resolver_no_loopback_bypass.up.sql",
			downFile: "0274_dovecot_resolver_no_loopback_bypass.down.sql",
			upContains: []string{
				"CREATE OR REPLACE FUNCTION public.urmail_dovecot_password_hash",
				"WHEN 'mail' = ANY(string_to_array(ap.scopes, ','))",
				"WHEN NOT p_mfa_enabled THEN p_main_hash",
			},
			upNotContains: []string{"127.0.0.1", "::1"},
			downContains:  []string{"p_remote_ip IN ('127.0.0.1', '::1')"},
		},
		{
			name:     "0275_oauth_client_code_tenant_rls_F-b4e4016933",
			upFile:   "0275_oauth_client_code_tenant_rls.up.sql",
			downFile: "0275_oauth_client_code_tenant_rls.down.sql",
			upContains: []string{
				"ALTER TABLE identity.oauth_clients ENABLE ROW LEVEL SECURITY",
				"ALTER TABLE identity.oauth_clients FORCE ROW LEVEL SECURITY",
				"oauth_clients_tenant_insert",
				"oauth_clients_tenant_update",
				"oauth_clients_tenant_delete",
				"ALTER TABLE identity.oauth_authorization_codes ENABLE ROW LEVEL SECURITY",
				"ALTER TABLE identity.oauth_authorization_codes FORCE ROW LEVEL SECURITY",
				"oauth_authorization_codes_tenant",
			},
			downContains: []string{
				"ALTER TABLE identity.oauth_clients DISABLE ROW LEVEL SECURITY",
				"ALTER TABLE identity.oauth_authorization_codes DISABLE ROW LEVEL SECURITY",
			},
		},
		{
			name:     "0276_purge_tenant_admin_backfill_F-6d97afeb5a",
			upFile:   "0276_purge_tenant_admin_backfill.up.sql",
			downFile: "0276_purge_tenant_admin_backfill.down.sql",
			upContains: []string{
				"CREATE OR REPLACE FUNCTION public.urmail_purge_backfilled_admin_profiles",
				"ap.domain_scope = 'all'",
				"ap.created_by IS NULL",
				"public.platform_admins pa",
				"r.tenant_id = primary_tenant",
				"SELECT public.urmail_purge_backfilled_admin_profiles();",
			},
			downContains: []string{
				"DROP FUNCTION IF EXISTS public.urmail_purge_backfilled_admin_profiles",
				"INSERT INTO identity.admin_profiles",
			},
		},
		{
			name:     "0277_dns_credential_no_auto_activation_X-3745258a77",
			upFile:   "0277_dns_credential_no_auto_activation.up.sql",
			downFile: "0277_dns_credential_no_auto_activation.down.sql",
			upContains: []string{
				"CREATE OR REPLACE FUNCTION urmail_bind_domain_dns_credential",
				"a pending_dns domain is NOT activated here",
				"IF d_row.status <> 'pending_dns' AND d_row.mode = 'delegated' THEN",
			},
			upNotContains: []string{"SET status = 'active'"},
			downContains:  []string{"SET status = 'active'"},
		},
		{
			name:     "0278_plugin_kv_tenant_scope_F-6fd4508311",
			upFile:   "0278_plugin_kv_tenant_scope.up.sql",
			downFile: "0278_plugin_kv_tenant_scope.down.sql",
			upContains: []string{
				"ADD COLUMN IF NOT EXISTS tenant_id BIGINT",
				"integration.urmail_backfill_plugin_kv_tenant",
				"ALTER TABLE integration.plugin_kv ENABLE ROW LEVEL SECURITY",
				"ALTER TABLE integration.plugin_kv FORCE ROW LEVEL SECURITY",
				"CREATE POLICY plugin_kv_tenant ON integration.plugin_kv",
			},
			downContains: []string{
				"ALTER TABLE integration.plugin_kv DISABLE ROW LEVEL SECURITY",
				"DROP COLUMN IF EXISTS tenant_id",
			},
		},
		{
			name:     "0279_mailbox_plugin_access_revocation_X-043abfa08e",
			upFile:   "0279_mailbox_plugin_access_revocation.up.sql",
			downFile: "0279_mailbox_plugin_access_revocation.down.sql",
			upContains: []string{
				"CREATE OR REPLACE FUNCTION public.urmail_revoke_mailbox_plugin_access",
				"NEW.password_hash IS DISTINCT FROM OLD.password_hash",
				"UPDATE integration.plugin_account_links",
				"UPDATE integration.mailbox_plugin_grants",
				"CREATE TRIGGER trg_mailboxes_revoke_plugin_access",
			},
			downContains: []string{
				"DROP TRIGGER IF EXISTS trg_mailboxes_revoke_plugin_access ON public.mailboxes",
				"DROP FUNCTION IF EXISTS public.urmail_revoke_mailbox_plugin_access",
			},
		},
		{
			name:     "0280_purge_ai_platform_config_promotion_F-0952133ae5",
			upFile:   "0280_purge_ai_platform_config_promotion.up.sql",
			downFile: "0280_purge_ai_platform_config_promotion.down.sql",
			upContains: []string{
				"integration.plugin_kv_security_quarantine",
				"DELETE FROM integration.plugin_kv",
				"plugin_id = 'urmail-ai'",
				"key = '_migration:platform_config'",
				"SELECT integration.urmail_purge_ai_platform_config_promotion();",
			},
			downContains: []string{
				"INSERT INTO integration.plugin_kv",
				"FROM integration.plugin_kv_security_quarantine",
			},
		},
		{
			name:     "0281_org_directory_tenant_rls_F-d6297cebd6",
			upFile:   "0281_org_directory_tenant_rls.up.sql",
			downFile: "0281_org_directory_tenant_rls.down.sql",
			upContains: []string{
				"ALTER TABLE identity.departments ENABLE ROW LEVEL SECURITY",
				"ALTER TABLE identity.departments FORCE ROW LEVEL SECURITY",
				"CREATE POLICY departments_tenant ON identity.departments",
				"ALTER TABLE identity.groups ENABLE ROW LEVEL SECURITY",
				"ALTER TABLE identity.groups FORCE ROW LEVEL SECURITY",
				"CREATE POLICY groups_tenant ON identity.groups",
				"ALTER TABLE identity.department_members ENABLE ROW LEVEL SECURITY",
				"CREATE POLICY department_members_tenant ON identity.department_members",
				"ALTER TABLE identity.group_members ENABLE ROW LEVEL SECURITY",
				"CREATE POLICY group_members_tenant ON identity.group_members",
			},
			downContains: []string{
				"DROP POLICY IF EXISTS departments_tenant ON identity.departments",
				"DROP POLICY IF EXISTS groups_tenant ON identity.groups",
				"DROP POLICY IF EXISTS department_members_tenant ON identity.department_members",
				"DROP POLICY IF EXISTS group_members_tenant ON identity.group_members",
			},
		},
		{
			name:     "0282_dovecot_plugin_scopes_and_rls_fixes",
			upFile:   "0282_dovecot_plugin_scopes_and_rls_fixes.up.sql",
			downFile: "0282_dovecot_plugin_scopes_and_rls_fixes.down.sql",
			upContains: []string{
				"UPDATE public.mailbox_app_passwords",
				"SET scopes = 'mail'",
				"CREATE POLICY oauth_clients_tenant_select ON identity.oauth_clients",
				"kv.key LIKE 'quota:%'",
				"kv.key LIKE 'secret:user_cfg:%'",
				"ON CONFLICT (plugin_id, key, reason) DO UPDATE",
			},
			upNotContains: []string{
				"NULLIF(current_setting('urmail.tenant_id', true), '') IS NULL",
			},
			downContains: []string{
				"CREATE POLICY oauth_clients_tenant_select ON identity.oauth_clients",
				"CREATE OR REPLACE FUNCTION integration.urmail_backfill_plugin_kv_tenant",
				"CREATE OR REPLACE FUNCTION integration.urmail_purge_ai_platform_config_promotion",
			},
		},
	}

	for _, tc := range cases {
		tc := tc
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
			for _, banned := range tc.upNotContains {
				if strings.Contains(upSQL, banned) {
					t.Errorf("%s must not contain %q", tc.upFile, banned)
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
