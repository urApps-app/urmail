-- M0-C1: Platform push relay settings (disabled by default, wake mode default)
-- and oauth_device_codes user_code expiry cleanup index.

INSERT INTO public.settings (scope, scope_id, key, value)
VALUES
    ('platform', 0, 'push.relay_enabled', 'false'::jsonb),
    ('platform', 0, 'push.relay_url', '"https://push.urmail.cn"'::jsonb),
    ('platform', 0, 'push.content_mode', '"wake"'::jsonb),
    ('platform', 0, 'push.instance_id', '""'::jsonb),
    ('platform', 0, 'push.instance_ed25519_key_encrypted', '""'::jsonb)
ON CONFLICT (scope, scope_id, key) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_oauth_device_codes_user_code_expires
    ON identity.oauth_device_codes (user_code, expires_at);
