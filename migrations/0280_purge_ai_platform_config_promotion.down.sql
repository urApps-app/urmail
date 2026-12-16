-- Restore the quarantined urmail-ai '_migration:platform_config' KV entry
-- (F-0952133ae5 remediation) and drop the quarantine helper/table.
--
-- The quarantine table and purge function are owned by urmail_platform and
-- integration.plugin_kv is under FORCE ROW LEVEL SECURITY at this point
-- (migration 0278), so the restore runs as urmail_platform (BYPASSRLS).
DO $$
DECLARE
    prior_role text := current_setting('role');
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_platform')
       AND pg_has_role(current_user, 'urmail_platform', 'MEMBER') THEN
        PERFORM set_config('role', 'urmail_platform', true);
    END IF;

    INSERT INTO integration.plugin_kv (plugin_id, key, value, expires_at, updated_at)
    SELECT q.plugin_id, q.key, q.value, q.expires_at, q.updated_at
    FROM integration.plugin_kv_security_quarantine q
    WHERE q.plugin_id = 'urmail-ai'
      AND q.key = '_migration:platform_config'
      AND q.reason LIKE 'F-0952133ae5:%'
    ON CONFLICT (plugin_id, key) DO NOTHING;

    EXECUTE 'DROP FUNCTION IF EXISTS integration.urmail_purge_ai_platform_config_promotion()';
    EXECUTE 'DROP TABLE IF EXISTS integration.plugin_kv_security_quarantine';

    PERFORM set_config('role', prior_role, true);
END $$;