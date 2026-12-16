-- F-6fd4508311: integration.plugin_kv (migration 0186) is keyed only by
-- (plugin_id, key): a third-party plugin granted core:kv@1 and installed in
-- several tenants could list, read, overwrite and delete every tenant's
-- entries stored under its plugin_id (mailbox preferences, AI consent,
-- quota and secret/user-config values included).
--
-- Add the tenant dimension and tenant RLS. Existing rows are backfilled from
-- the mailbox id embedded in known key namespaces (user_cfg:, phishing:,
-- consent:, prefs:mailbox:); every remaining row stays platform-scoped
-- (tenant_id IS NULL = global, reachable only through BYPASSRLS platform
-- contexts such as the plugin host store).
--
-- NOTE for later migrations: this table is now under FORCE ROW LEVEL
-- SECURITY; read it as urmail_platform (SET ROLE, cf. migration 0188) when
-- no urmail.tenant_id GUC is set.
--
-- FOLLOW-UP (host KV API, plugin workstream): KVGet/KVPut/KVDelete/KVList in
-- internal/services/integration/plugin/pgstore.go must carry the caller's
-- tenant (and switch the upsert conflict target to
-- (plugin_id, tenant_id, key)); internal/pluginhost/hostfuncs.go and the
-- gateway host store must forward the exec-context tenant. RLS here defends
-- tenant-scoped (app-pool) access until that change lands.
ALTER TABLE integration.plugin_kv ADD COLUMN IF NOT EXISTS tenant_id BIGINT;

-- ALTER ... OWNER TO urmail_platform requires the new owning role to hold
-- CREATE on the function's schema; migration 0271 gives urmail_platform only
-- USAGE/SELECT on integration, so grant (and later revoke) CREATE here.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_platform')
       AND NOT has_schema_privilege('urmail_platform', 'integration', 'CREATE')
       AND has_schema_privilege(current_user, 'integration', 'CREATE WITH GRANT OPTION') THEN
        EXECUTE 'GRANT CREATE ON SCHEMA integration TO urmail_platform';
    END IF;
END $$;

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

SELECT integration.urmail_backfill_plugin_kv_tenant();

ALTER TABLE integration.plugin_kv ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.plugin_kv FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS plugin_kv_tenant ON integration.plugin_kv;
CREATE POLICY plugin_kv_tenant ON integration.plugin_kv
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

-- Restore the migration-0271 privilege surface on the integration schema.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_platform')
       AND has_schema_privilege('urmail_platform', 'integration', 'CREATE')
       AND has_schema_privilege(current_user, 'integration', 'CREATE WITH GRANT OPTION') THEN
        EXECUTE 'REVOKE CREATE ON SCHEMA integration FROM urmail_platform';
    END IF;
END $$;