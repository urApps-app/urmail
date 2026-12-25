-- Tenant outcomes use the last observation per queue lifecycle/recipient,
-- not the number of log lines or deferred retries. Null-sender local LMTP/local
-- DSN deliveries (from=<>) are excluded after picking the latest observation
-- per lifecycle/recipient so bounces do not double-count as local deliveries
-- and transiently-deferred local DSNs do not remain counted as deferred.
-- name: TenantDeliveryOutcomeCounts :many
SELECT status,count(*)::bigint AS count FROM (
 SELECT DISTINCT ON(instance,lifecycle_id,recipient) status,sender,relay
 FROM delivery_events
 WHERE tenant_id=$1 AND occurred_at >= $2 AND occurred_at <= @window_end::timestamptz
   AND recipient IS NOT NULL AND status IN('sent','bounced','expired','deferred')
 ORDER BY instance,lifecycle_id,recipient,occurred_at DESC,id DESC
) AS latest
WHERE NOT (
  status = 'sent'
  AND COALESCE(btrim(sender), '') = ''
  AND (
    COALESCE(relay, '') ILIKE '%dovecot%'
    OR COALESCE(relay, '') ILIKE '%lmtp%'
    OR COALESCE(relay, '') ILIKE '%127.0.0.1]:10025%'
    OR LOWER(COALESCE(relay, '')) = 'local'
  )
)
GROUP BY status ORDER BY status;

-- TenantDeliveryOutcomeCountsForDomains matches either stored envelope
-- address domain: sender_domain or recipient_domain. Postfix orig_to is not
-- persisted (the parser ignores it). A forward shows up as the rewritten
-- envelope recipient, so the forward target domain is recipient_domain.
-- Null-sender local LMTP/local DSN deliveries (from=<>) are excluded after
-- picking the latest observation per lifecycle/recipient.
-- name: TenantDeliveryOutcomeCountsForDomains :many
SELECT status,count(*)::bigint AS count FROM (
 SELECT DISTINCT ON(instance,lifecycle_id,recipient) status,sender,relay
 FROM delivery_events
 WHERE tenant_id=$1 AND occurred_at >= $2 AND occurred_at <= @window_end::timestamptz
   AND recipient IS NOT NULL AND status IN('sent','bounced','expired','deferred')
   AND EXISTS (
     SELECT 1 FROM unnest(sqlc.arg(domain_fqdns)::text[]) AS allowed(fqdn)
     WHERE allowed.fqdn = sender_domain OR allowed.fqdn = recipient_domain
   )
 ORDER BY instance,lifecycle_id,recipient,occurred_at DESC,id DESC
) AS latest
WHERE NOT (
  status = 'sent'
  AND COALESCE(btrim(sender), '') = ''
  AND (
    COALESCE(relay, '') ILIKE '%dovecot%'
    OR COALESCE(relay, '') ILIKE '%lmtp%'
    OR COALESCE(relay, '') ILIKE '%127.0.0.1]:10025%'
    OR LOWER(COALESCE(relay, '')) = 'local'
  )
)
GROUP BY status ORDER BY status;
