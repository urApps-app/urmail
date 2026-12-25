-- 0304_oauth_device_code_binding.up.sql
-- Persist device binding, RFC 8628 slow_down poll timestamp, and admin RBAC
-- domain scope snapshot on identity.oauth_device_codes so PGStore matches
-- oauth.DeviceCodeRecord across process restarts.

ALTER TABLE identity.oauth_device_codes
    ADD COLUMN IF NOT EXISTS device_id          TEXT        NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS last_polled_at     TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS is_super_admin     BOOLEAN     NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS domain_scope       TEXT        NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS allowed_domain_ids BIGINT[]    NOT NULL DEFAULT '{}';
