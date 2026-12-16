-- Restore migration 0275 oauth_clients_tenant_select policy.
DROP POLICY IF EXISTS oauth_clients_tenant_select ON identity.oauth_clients;
CREATE POLICY oauth_clients_tenant_select ON identity.oauth_clients
    FOR SELECT
    USING (
        NULLIF(current_setting('urmail.tenant_id', true), '') IS NULL
        OR tenant_id IS NULL
        OR tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint
    );

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_platform')
       AND NOT has_schema_privilege('urmail_platform', 'integration', 'CREATE')
       AND has_schema_privilege(current_user, 'integration', 'CREATE WITH GRANT OPTION') THEN
        EXECUTE 'GRANT CREATE ON SCHEMA integration TO urmail_platform';
    END IF;
END $$;

-- Restore migration 0278 backfill function definition.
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
                WHEN (kv.key LIKE 'user_cfg:%' OR kv.key LIKE 'phishing:%' OR kv.key LIKE 'consent:%')
                     AND split_part(kv.key, ':', 2) ~ '^[0-9]+$'
                    THEN split_part(kv.key, ':', 2)::bigint
                WHEN kv.key LIKE 'prefs:mailbox:%' AND split_part(kv.key, ':', 3) ~ '^[0-9]+$'
                    THEN split_part(kv.key, ':', 3)::bigint
              END
        RETURNING 1
    )
    SELECT count(*)::bigint FROM scoped;
$$;
REVOKE ALL ON FUNCTION integration.urmail_backfill_plugin_kv_tenant() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION integration.urmail_backfill_plugin_kv_tenant() TO urmail_platform;
ALTER FUNCTION integration.urmail_backfill_plugin_kv_tenant() OWNER TO urmail_platform;

-- Restore migration 0280 purge function definition.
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
