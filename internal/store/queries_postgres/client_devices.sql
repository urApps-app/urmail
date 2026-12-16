-- name: UpsertClientDevice :one
INSERT INTO identity.client_devices (
    tenant_id,
    account_profile_id,
    mailbox_id,
    user_id,
    device_id,
    platform,
    device_name,
    app_version,
    push_provider,
    push_mode,
    push_token_encrypted,
    device_hpke_pk,
    relay_grant_encrypted,
    push_env,
    app_id,
    locale,
    capabilities,
    token_family_id,
    endpoint_url,
    last_seen_at,
    revoked_at
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, now(), NULL
)
ON CONFLICT (tenant_id, account_profile_id, device_id) DO UPDATE SET
    mailbox_id = COALESCE(EXCLUDED.mailbox_id, identity.client_devices.mailbox_id),
    platform = EXCLUDED.platform,
    device_name = EXCLUDED.device_name,
    app_version = EXCLUDED.app_version,
    push_provider = EXCLUDED.push_provider,
    push_mode = EXCLUDED.push_mode,
    push_token_encrypted = COALESCE(EXCLUDED.push_token_encrypted, identity.client_devices.push_token_encrypted),
    device_hpke_pk = COALESCE(EXCLUDED.device_hpke_pk, identity.client_devices.device_hpke_pk),
    relay_grant_encrypted = COALESCE(EXCLUDED.relay_grant_encrypted, identity.client_devices.relay_grant_encrypted),
    push_env = EXCLUDED.push_env,
    app_id = EXCLUDED.app_id,
    locale = EXCLUDED.locale,
    capabilities = EXCLUDED.capabilities,
    token_family_id = CASE WHEN EXCLUDED.token_family_id <> '' THEN EXCLUDED.token_family_id ELSE identity.client_devices.token_family_id END,
    endpoint_url = EXCLUDED.endpoint_url,
    failure_count = 0,
    last_seen_at = now(),
    revoked_at = NULL
RETURNING id, tenant_id, account_profile_id, mailbox_id, device_id, platform, device_name,
          app_version, push_provider, push_mode, push_env, app_id, locale, capabilities,
          failure_count, last_seen_at, last_push_at, created_at;

-- name: ListActiveClientDevicesByProfile :many
SELECT id, tenant_id, account_profile_id, mailbox_id, device_id, platform, device_name,
       app_version, push_provider, push_mode, push_env, app_id, locale, capabilities,
       failure_count, last_seen_at, last_push_at, created_at
FROM identity.client_devices
WHERE tenant_id = $1
  AND account_profile_id = $2
  AND revoked_at IS NULL
ORDER BY last_seen_at DESC NULLS LAST, id DESC;

-- name: RevokeClientDevice :execrows
UPDATE identity.client_devices
SET revoked_at = now(),
    push_mode = 'off',
    push_token_encrypted = NULL,
    relay_grant_encrypted = NULL
WHERE tenant_id = $1
  AND account_profile_id = $2
  AND device_id = $3
  AND revoked_at IS NULL;
