-- 0304_oauth_device_code_binding.down.sql

ALTER TABLE identity.oauth_device_codes
    DROP COLUMN IF EXISTS allowed_domain_ids,
    DROP COLUMN IF EXISTS domain_scope,
    DROP COLUMN IF EXISTS is_super_admin,
    DROP COLUMN IF EXISTS last_polled_at,
    DROP COLUMN IF EXISTS device_id;
