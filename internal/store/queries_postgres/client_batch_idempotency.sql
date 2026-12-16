-- name: GetClientBatchIdempotency :one
SELECT status_code, response, op_ids, expires_at
FROM mailbox.client_batch_idempotency
WHERE tenant_id = $1
  AND account_profile_id = $2
  AND key_sha256 = $3
  AND expires_at > now();

-- name: PutClientBatchIdempotency :exec
INSERT INTO mailbox.client_batch_idempotency (
    tenant_id,
    account_profile_id,
    key_sha256,
    op_ids,
    status_code,
    response,
    expires_at
) VALUES (
    $1, $2, $3, $4, $5, $6, $7
)
ON CONFLICT (tenant_id, account_profile_id, key_sha256) DO NOTHING;

-- name: DeleteExpiredClientBatchIdempotency :execrows
DELETE FROM mailbox.client_batch_idempotency
WHERE tenant_id = $1
  AND expires_at <= now();
