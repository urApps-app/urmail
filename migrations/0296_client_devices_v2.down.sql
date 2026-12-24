-- Revert M0-B1 identity.client_devices v2 extensions.

DROP POLICY IF EXISTS client_devices_mailbox_isolation ON identity.client_devices;
DROP INDEX IF EXISTS identity.idx_client_devices_push_active;
DROP INDEX IF EXISTS identity.idx_client_devices_mailbox_active;

ALTER TABLE identity.client_devices
    DROP CONSTRAINT IF EXISTS client_devices_tenant_profile_device_key;

-- Deduplicate per (tenant_id, device_id), retaining the earliest row by id.
DELETE FROM identity.client_devices a
USING identity.client_devices b
WHERE a.tenant_id = b.tenant_id
  AND a.device_id = b.device_id
  AND a.id > b.id;

ALTER TABLE identity.client_devices
    ADD CONSTRAINT client_devices_tenant_id_device_id_key
        UNIQUE (tenant_id, device_id);

ALTER TABLE identity.client_devices
    DROP CONSTRAINT IF EXISTS client_devices_push_provider_check,
    DROP CONSTRAINT IF EXISTS client_devices_platform_check;

ALTER TABLE identity.client_devices
    DROP COLUMN IF EXISTS endpoint_url,
    DROP COLUMN IF EXISTS last_push_at,
    DROP COLUMN IF EXISTS failure_count,
    DROP COLUMN IF EXISTS capabilities,
    DROP COLUMN IF EXISTS locale,
    DROP COLUMN IF EXISTS app_id,
    DROP COLUMN IF EXISTS push_env,
    DROP COLUMN IF EXISTS relay_grant_encrypted,
    DROP COLUMN IF EXISTS device_hpke_pk,
    DROP COLUMN IF EXISTS push_mode,
    DROP COLUMN IF EXISTS token_family_id,
    DROP COLUMN IF EXISTS mailbox_id;
