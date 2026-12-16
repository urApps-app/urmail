-- Normalize legacy plugin app-password scopes to 'mail' so Dovecot's hardened
-- resolver (migration 0274, which enforces 'mail' scope without loopback
-- bypass) continues to accept existing plugin-provisioned app passwords.
UPDATE public.mailbox_app_passwords
SET scopes = 'mail'
WHERE scopes = 'imap,smtp'
   OR (
       name LIKE 'plugin-%'
       AND 'imap' = ANY(string_to_array(scopes, ','))
       AND NOT ('mail' = ANY(string_to_array(scopes, ',')))
   );

-- Tighten oauth_clients_tenant_select (migration 0275): remove the fail-open
-- branch that allowed urmail_app without urmail.tenant_id to read every
-- tenant's OAuth clients. Without urmail.tenant_id, urmail_app may only read
-- global (tenant_id IS NULL) clients.
DROP POLICY IF EXISTS oauth_clients_tenant_select ON identity.oauth_clients;
CREATE POLICY oauth_clients_tenant_select ON identity.oauth_clients
    FOR SELECT
    USING (
        tenant_id IS NULL
        OR tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint
    );

-- ALTER ... OWNER TO urmail_platform requires CREATE on integration; mirror
-- migrations 0278/0280 and restore the 0271 privilege surface afterwards.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_platform')
       AND NOT has_schema_privilege('urmail_platform', 'integration', 'CREATE')
       AND has_schema_privilege(current_user, 'integration', 'CREATE WITH GRANT OPTION') THEN
        EXECUTE 'GRANT CREATE ON SCHEMA integration TO urmail_platform';
    END IF;
END $$;

-- Extend integration.urmail_backfill_plugin_kv_tenant() (migration 0278) to
-- also backfill secret:user_cfg:<mailbox_id> and quota:<mailbox_id>:* keys.
CREATE OR REPLACE FUNCTION integration.urmail_backfill_plugin_kv_tenant()
RETURNS bigint
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, integration, public AS $$
    WITH scoped AS (
        UPDATE integration.plugin_kv kv
        SET tenant_id = m.tenant_id
        FROM public.mailboxes m
        WHERE kv.tenant_id IS NULL
          AND m.id = CASE
                -- CASE keeps the ::bigint casts branch-selective (plain AND/OR
                -- lets the planner reorder evaluation, which crashes on keys
                -- without an embedded mailbox id).
                WHEN (
                    kv.key LIKE 'user_cfg:%'
                    OR kv.key LIKE 'phishing:%'
                    OR kv.key LIKE 'consent:%'
                    OR kv.key LIKE 'quota:%'
                ) AND split_part(kv.key, ':', 2) ~ '^[0-9]+$'
                    THEN split_part(kv.key, ':', 2)::bigint
                WHEN (
                    kv.key LIKE 'prefs:mailbox:%'
                    OR kv.key LIKE 'secret:user_cfg:%'
                ) AND split_part(kv.key, ':', 3) ~ '^[0-9]+$'
                    THEN split_part(kv.key, ':', 3)::bigint
              END
        RETURNING 1
    )
    SELECT count(*)::bigint FROM scoped;
$$;
REVOKE ALL ON FUNCTION integration.urmail_backfill_plugin_kv_tenant() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION integration.urmail_backfill_plugin_kv_tenant() TO urmail_platform;
ALTER FUNCTION integration.urmail_backfill_plugin_kv_tenant() OWNER TO urmail_platform;

SELECT integration.urmail_backfill_plugin_kv_tenant();

-- Make integration.urmail_purge_ai_platform_config_promotion() (migration 0280)
-- idempotent when re-invoked after a prior quarantine entry exists.
CREATE OR REPLACE FUNCTION integration.urmail_purge_ai_platform_config_promotion()
RETURNS bigint
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, integration, public AS $$
    WITH quarantined AS (
        DELETE FROM integration.plugin_kv
        WHERE plugin_id = 'urmail-ai'
          AND key = '_migration:platform_config'
        RETURNING plugin_id, key, value, expires_at, updated_at
    ), purged AS (
        INSERT INTO integration.plugin_kv_security_quarantine
            (plugin_id, key, value, expires_at, updated_at, reason)
        SELECT plugin_id, key, value, expires_at, updated_at,
               'F-0952133ae5: legacy ai_provider_configs promotion into global plugin config'
        FROM quarantined
        ON CONFLICT (plugin_id, key, reason) DO UPDATE
            SET value = EXCLUDED.value,
                expires_at = EXCLUDED.expires_at,
                updated_at = EXCLUDED.updated_at,
                quarantined_at = now()
        RETURNING 1
    )
    SELECT count(*)::bigint FROM purged;
$$;
REVOKE ALL ON FUNCTION integration.urmail_purge_ai_platform_config_promotion() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION integration.urmail_purge_ai_platform_config_promotion() TO urmail_platform;
ALTER FUNCTION integration.urmail_purge_ai_platform_config_promotion() OWNER TO urmail_platform;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_platform')
       AND has_schema_privilege('urmail_platform', 'integration', 'CREATE')
       AND has_schema_privilege(current_user, 'integration', 'CREATE WITH GRANT OPTION') THEN
        EXECUTE 'REVOKE CREATE ON SCHEMA integration FROM urmail_platform';
    END IF;
END $$;
