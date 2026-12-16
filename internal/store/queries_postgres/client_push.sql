-- M0-C1: Push delivery audit & device failure tracking (zero content/token in push_deliveries).

-- name: InsertPushDelivery :one
INSERT INTO integration.push_deliveries (
    tenant_id,
    device_ref,
    kind,
    status,
    attempts,
    last_error_code,
    sent_at
)
VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING id, tenant_id, device_ref, kind, status, attempts, last_error_code, created_at, sent_at;

-- name: PurgeExpiredPushDeliveries :execrows
DELETE FROM integration.push_deliveries
WHERE created_at < now() - interval '14 days';

-- name: ListPushableClientDevicesByProfile :many
SELECT
    id,
    tenant_id,
    account_profile_id,
    mailbox_id,
    device_id,
    platform,
    push_provider,
    push_mode,
    push_token_encrypted,
    device_hpke_pk,
    relay_grant_encrypted,
    push_env,
    app_id,
    locale,
    endpoint_url,
    failure_count
FROM identity.client_devices
WHERE tenant_id = $1
  AND account_profile_id = $2
  AND push_mode <> 'off'
  AND revoked_at IS NULL
ORDER BY last_seen_at DESC;

-- name: RecordClientDevicePushFailure :one
UPDATE identity.client_devices
SET failure_count = failure_count + 1,
    push_mode = CASE WHEN failure_count + 1 >= 20 THEN 'off' ELSE push_mode END
WHERE tenant_id = $1
  AND id = $2
RETURNING failure_count, push_mode;

-- name: RecordClientDevicePushSuccess :exec
UPDATE identity.client_devices
SET failure_count = 0,
    last_push_at = now()
WHERE tenant_id = $1
  AND id = $2;
