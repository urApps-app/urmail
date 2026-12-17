-- Metadata-only inventory for the 2.12.0 upgrade. Run as urmail_platform
-- against a migrated database. No receipts or account secrets are opened.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '60s';
DO $$
BEGIN
    IF current_user <> 'urmail_platform' THEN
        RAISE EXCEPTION 'Use a platform connection for the complete inventory';
    END IF;
END $$;

-- Absence of a receipt does not establish that dispatch failed. A present
-- receipt may also be an acknowledgement marker. Do not replay by age.
SELECT o.tenant_id, o.mailbox_id, o.app_id, o.usage_day, o.payer, o.status,
       o.dispatched, o.operation_id,
       coalesce(nullif(o.execution_id, ''), o.operation_id) AS provider_request_id,
       o.held_tokens, o.held_cost_micros,
       jsonb_array_length(o.released_attempts) AS previous_releases,
       CASE WHEN o.app_id = 'urmail-ai' THEN EXISTS (
           SELECT FROM integration.plugin_kv k
           WHERE k.plugin_id = o.app_id AND (k.expires_at IS NULL OR k.expires_at > now())
             AND k.key = 'secret:task:' || o.mailbox_id::text || ':' ||
                 encode(sha256(convert_to(o.task_type, 'UTF8') || decode('00','hex') ||
                        convert_to(coalesce(nullif(o.execution_id,''),o.operation_id), 'UTF8')), 'hex')
       ) END AS live_receipt_key
FROM workspace.ai_operations o
WHERE o.status IN ('uncertain', 'reserved') OR
      (o.status = 'released' AND o.result_kind = 'default')
ORDER BY o.tenant_id, o.mailbox_id, o.app_id, o.usage_day, o.payer, o.operation_id;

-- Count legacy cache and cursor namespaces without exposing folder names.
-- No matching account is a review signal, never proof of a deletion request.
WITH external_keys AS (
    SELECT split_part(key, ':', 1) AS namespace, split_part(key, ':', 2) AS owner_id,
           split_part(key, ':', 3) AS account_id, octet_length(value) AS bytes
      FROM integration.plugin_kv
     WHERE plugin_id='external-mail' AND (expires_at IS NULL OR expires_at > now())
       AND split_part(key, ':', 1) IN ('body','raw','fcache','flist','idx','cursor','ix2','ixwork','ixblock','purge')
)
SELECT owner_id, account_id, namespace, count(*) AS keys, sum(bytes) AS bytes,
       EXISTS (SELECT FROM integration.plugin_kv k
               WHERE k.plugin_id='external-mail' AND (k.expires_at IS NULL OR k.expires_at > now())
                 AND k.key IN ('secret:acct:' || account_id, 'acct:' || account_id)) AS account_key_present
FROM external_keys
GROUP BY owner_id, account_id, namespace ORDER BY owner_id, account_id, namespace;

-- Collection owners, including those no longer represented by 7-day markers.
-- Compare history_rows with the operator-configured history_max_per_mailbox.
SELECT r.tenant_id, r.owner_mailbox_id,
       count(*) FILTER (WHERE r.collection = 'call_history') AS history_rows,
       count(*) FILTER (WHERE r.collection = 'confirmations') AS confirmation_rows,
       EXISTS (SELECT FROM integration.plugin_kv k
                WHERE k.plugin_id='urmail-mcp' AND (k.expires_at IS NULL OR k.expires_at > now())
                  AND k.key='mcp:active_mb:' || r.owner_mailbox_id::text) AS has_active_marker
FROM integration.collection_records r
WHERE r.app_id='urmail-mcp' AND r.collection IN ('call_history','confirmations') AND r.deleted_at IS NULL
GROUP BY r.tenant_id, r.owner_mailbox_id ORDER BY r.tenant_id, r.owner_mailbox_id;
COMMIT;
