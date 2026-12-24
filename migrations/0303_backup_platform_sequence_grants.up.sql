-- 0303_backup_platform_sequence_grants.up.sql
-- Migration 0298 created workspace.change_log with an IDENTITY column but
-- omitted GRANT USAGE, SELECT ON SEQUENCE workspace.change_log_id_seq.
-- Grant that sequence to the app/platform roles and ensure urmail_platform
-- (used by managed Compose pg_dump) has read access and default privileges on
-- all non-system schemas so future migrations cannot break automated backups.

DO $grants$
DECLARE
    role_name text;
    s RECORD;
BEGIN
    IF to_regclass('workspace.change_log_id_seq') IS NOT NULL THEN
        FOREACH role_name IN ARRAY ARRAY['urmail_app', 'urmail_platform', 'urmail_svc_mailbox']
        LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
                EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE workspace.change_log_id_seq TO %I', role_name);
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
    LOOP
        EXECUTE format('GRANT USAGE ON SCHEMA %I TO urmail_platform', s.nspname);
        EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO urmail_platform', s.nspname);
        EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO urmail_platform', s.nspname);

        IF has_schema_privilege(current_user, s.nspname, 'CREATE') THEN
            EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT ON TABLES TO urmail_platform', s.nspname);
            EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO urmail_platform', s.nspname);
        END IF;
    END LOOP;
END
$grants$;
