-- 0303_backup_platform_sequence_grants.down.sql
-- Revert the explicit workspace.change_log_id_seq grants and default
-- urmail_platform backup privileges added in 0303 (leaving
-- urmail_theme_0220_rollback managed by 0271).

DO $revoke$
DECLARE
    role_name text;
    s RECORD;
BEGIN
    IF to_regclass('workspace.change_log_id_seq') IS NOT NULL THEN
        FOREACH role_name IN ARRAY ARRAY['urmail_app', 'urmail_platform', 'urmail_svc_mailbox']
        LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
                EXECUTE format('REVOKE USAGE, SELECT ON SEQUENCE workspace.change_log_id_seq FROM %I', role_name);
            END IF;
        END LOOP;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_platform') THEN
        RETURN;
    END IF;

    FOR s IN
        SELECT nspname
        FROM pg_namespace
        WHERE nspname NOT LIKE 'pg_%'
          AND nspname <> 'information_schema'
          AND nspname <> 'urmail_theme_0220_rollback'
    LOOP
        IF has_schema_privilege(current_user, s.nspname, 'CREATE') THEN
            EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE SELECT ON TABLES FROM urmail_platform', s.nspname);
            EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE USAGE, SELECT ON SEQUENCES FROM urmail_platform', s.nspname);
        END IF;
    END LOOP;
END
$revoke$;
