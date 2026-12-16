-- Remove the tenant scoping added to integration.plugin_kv by 0278
-- (F-6fd4508311). Backfilled tenant_id values are discarded with the column.
DROP POLICY IF EXISTS plugin_kv_tenant ON integration.plugin_kv;
ALTER TABLE integration.plugin_kv NO FORCE ROW LEVEL SECURITY;
ALTER TABLE integration.plugin_kv DISABLE ROW LEVEL SECURITY;
DROP FUNCTION IF EXISTS integration.urmail_backfill_plugin_kv_tenant();
ALTER TABLE integration.plugin_kv DROP COLUMN IF EXISTS tenant_id;