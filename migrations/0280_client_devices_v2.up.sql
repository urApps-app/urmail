-- M0-B1: Upgrade identity.client_devices for multi-account per device, HarmonyOS/HMS Push Kit,
-- HPKE E2EE public key & encrypted relay_grant, and mailbox-level RLS ownership policy.

ALTER TABLE identity.client_devices
    ADD COLUMN IF NOT EXISTS mailbox_id BIGINT,
    ADD COLUMN IF NOT EXISTS token_family_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS push_mode TEXT NOT NULL DEFAULT 'off'
        CHECK (push_mode IN ('off', 'wake', 'e2ee')),
    ADD COLUMN IF NOT EXISTS device_hpke_pk BYTEA,
    ADD COLUMN IF NOT EXISTS relay_grant_encrypted BYTEA,
    ADD COLUMN IF NOT EXISTS push_env TEXT NOT NULL DEFAULT 'production'
        CHECK (push_env IN ('production', 'sandbox')),
    ADD COLUMN IF NOT EXISTS app_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS locale TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS failure_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_push_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS endpoint_url TEXT NOT NULL DEFAULT '';

-- Backfill mailbox_id from mailbox.account_profiles where available.
UPDATE identity.client_devices d
SET mailbox_id = ap.primary_mailbox_id
FROM mailbox.account_profiles ap
WHERE d.mailbox_id IS NULL
  AND d.account_profile_id IS NOT NULL
  AND ap.tenant_id = d.tenant_id
  AND ap.id = d.account_profile_id;

-- Enforce platform and push_provider allowlists.
ALTER TABLE identity.client_devices
    DROP CONSTRAINT IF EXISTS client_devices_platform_check;
ALTER TABLE identity.client_devices
    ADD CONSTRAINT client_devices_platform_check
        CHECK (platform IN ('', 'ios', 'ipados', 'macos', 'harmonyos', 'android', 'windows', 'linux'));

ALTER TABLE identity.client_devices
    DROP CONSTRAINT IF EXISTS client_devices_push_provider_check;
ALTER TABLE identity.client_devices
    ADD CONSTRAINT client_devices_push_provider_check
        CHECK (push_provider IN ('', 'none', 'sse_only', 'relay', 'unifiedpush', 'apns', 'hms_push_kit', 'fcm'));

-- Replace UNIQUE(tenant_id, device_id) with UNIQUE(tenant_id, account_profile_id, device_id)
-- so one physical device can sign in to multiple mailbox accounts without conflict.
ALTER TABLE identity.client_devices
    DROP CONSTRAINT IF EXISTS client_devices_tenant_id_device_id_key;
ALTER TABLE identity.client_devices
    DROP CONSTRAINT IF EXISTS client_devices_tenant_profile_device_key;
ALTER TABLE identity.client_devices
    ADD CONSTRAINT client_devices_tenant_profile_device_key
        UNIQUE (tenant_id, account_profile_id, device_id);

CREATE INDEX IF NOT EXISTS idx_client_devices_mailbox_active
    ON identity.client_devices (tenant_id, mailbox_id)
    WHERE revoked_at IS NULL AND mailbox_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_client_devices_push_active
    ON identity.client_devices (tenant_id, account_profile_id)
    WHERE revoked_at IS NULL AND push_mode <> 'off';

ALTER TABLE identity.client_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.client_devices FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS client_devices_tenant_isolation ON identity.client_devices;
CREATE POLICY client_devices_tenant_isolation ON identity.client_devices
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

DROP POLICY IF EXISTS client_devices_mailbox_isolation ON identity.client_devices;
CREATE POLICY client_devices_mailbox_isolation ON identity.client_devices AS RESTRICTIVE
    USING (
        NULLIF(current_setting('urmail.mailbox_id', true), '') IS NULL
        OR mailbox_id = NULLIF(current_setting('urmail.mailbox_id', true), '')::bigint
    )
    WITH CHECK (
        NULLIF(current_setting('urmail.mailbox_id', true), '') IS NULL
        OR mailbox_id = NULLIF(current_setting('urmail.mailbox_id', true), '')::bigint
    );

DO $$
DECLARE
    role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['urmail_app', 'urmail_platform', 'urmail_svc_identity']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON identity.client_devices TO %I', role_name);
            EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE identity.client_devices_id_seq TO %I', role_name);
        END IF;
    END LOOP;
END $$;
