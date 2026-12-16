-- F-0952133ae5: Migration 0188 selected ANY tenant's AI provider row
-- (ORDER BY enabled DESC, (tenant_id = 1) DESC, tenant_id ASC) and copied
-- its endpoint, provider, model and encrypted API key into the global plugin
-- KV entry ('urmail-ai', '_migration:platform_config'). An attacker-controlled
-- tenant could therefore have its BYO endpoint/key promoted to platform-wide
-- AI configuration.
--
-- Quarantine that KV entry outside the plugin-readable store. The urmail-ai
-- plugin consumes this one-shot bootstrap key, so platform AI configuration
-- must be re-established through the approved plugin settings flow
-- (platform-owned configuration only). The quarantine table is owned by
-- urmail_platform so the SECURITY DEFINER purge can write it, and it has no
-- runtime-role grants: the removed key material stays unreadable for
-- urmail_app, while the down migration can restore it if needed.
--
-- ALTER ... OWNER TO urmail_platform requires the new owning role to hold
-- CREATE on the object's schema; migration 0271 gives urmail_platform only
-- USAGE/SELECT on integration, so grant (and later revoke) CREATE here.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_platform')
       AND NOT has_schema_privilege('urmail_platform', 'integration', 'CREATE')
       AND has_schema_privilege(current_user, 'integration', 'CREATE WITH GRANT OPTION') THEN
        EXECUTE 'GRANT CREATE ON SCHEMA integration TO urmail_platform';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS integration.plugin_kv_security_quarantine (
    plugin_id      TEXT NOT NULL,
    key            TEXT NOT NULL,
    value          BYTEA NOT NULL,
    expires_at     TIMESTAMPTZ,
    updated_at     TIMESTAMPTZ NOT NULL,
    quarantined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reason         TEXT NOT NULL,
    PRIMARY KEY (plugin_id, key, reason)
);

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
ALTER TABLE integration.plugin_kv_security_quarantine OWNER TO urmail_platform;
ALTER FUNCTION integration.urmail_purge_ai_platform_config_promotion() OWNER TO urmail_platform;

SELECT integration.urmail_purge_ai_platform_config_promotion();

-- Restore the migration-0271 privilege surface on the integration schema.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_platform')
       AND has_schema_privilege('urmail_platform', 'integration', 'CREATE')
       AND has_schema_privilege(current_user, 'integration', 'CREATE WITH GRANT OPTION') THEN
        EXECUTE 'REVOKE CREATE ON SCHEMA integration FROM urmail_platform';
    END IF;
END $$;