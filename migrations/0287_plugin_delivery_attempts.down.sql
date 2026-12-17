-- Rolling back while new request IDs exist would break reconciliation.
-- FORCE RLS must not hide pending operations from the migration owner.
CREATE POLICY ai_migration_reader ON workspace.ai_operations FOR SELECT TO urmail_migrate USING (true);
DO $$
BEGIN
 IF EXISTS (SELECT FROM workspace.ai_operations WHERE execution_id<>'' AND status IN ('reserved','uncertain')) THEN
   RAISE EXCEPTION 'Reconcile in-flight AI executions before downgrading';
 END IF;
END $$;
DROP POLICY ai_migration_reader ON workspace.ai_operations;
DROP TABLE public.plugin_delivery_uploads;
ALTER TABLE workspace.ai_operations DROP COLUMN execution_id, DROP COLUMN released_attempts;
