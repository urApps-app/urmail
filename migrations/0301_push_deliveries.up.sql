-- M0-C1: Push delivery audit table (status only; zero content, zero token, zero ciphertext).
-- Retention window: 14 days (cleaned by periodic maintenance job).

CREATE TABLE IF NOT EXISTS integration.push_deliveries (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       BIGINT NOT NULL,
    device_ref      BIGINT NOT NULL REFERENCES identity.client_devices(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('mail', 'calendar_reminder', 'task', 'note_comment', 'admin_mfa', 'wake')),
    status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'disabled')),
    attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error_code TEXT NOT NULL DEFAULT '' CHECK (length(last_error_code) <= 64),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at         TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_tenant_created
    ON integration.push_deliveries (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_retention
    ON integration.push_deliveries (created_at);

ALTER TABLE integration.push_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.push_deliveries FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_deliveries_tenant_isolation ON integration.push_deliveries;
CREATE POLICY push_deliveries_tenant_isolation ON integration.push_deliveries
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

DO $$
DECLARE
    role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['urmail_app', 'urmail_platform', 'urmail_svc_integration']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON integration.push_deliveries TO %I', role_name);
            EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE integration.push_deliveries_id_seq TO %I', role_name);
        END IF;
    END LOOP;
END $$;
