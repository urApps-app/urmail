DROP INDEX IF EXISTS identity.idx_oauth_device_codes_user_code_expires;

DELETE FROM public.settings
WHERE scope = 'platform'
  AND scope_id = 0
  AND key IN (
      'push.relay_enabled',
      'push.relay_url',
      'push.content_mode',
      'push.instance_id',
      'push.instance_ed25519_key_encrypted'
  );
