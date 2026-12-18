-- Service-only schedule metadata; message bodies stay in IMAP.

-- name: PlatformCreateMailboxScheduledSend :one
INSERT INTO mailbox_scheduled_sends(
 tenant_id,mailbox_id,draft_folder,draft_uid,draft_uidvalidity,send_at,next_attempt_at,
 status,smtp_secret,idempotency_key,request_hash,smtp_password_version
) VALUES(
 sqlc.arg(tenant_id),sqlc.arg(mailbox_id),sqlc.arg(draft_folder),sqlc.arg(draft_uid),
 sqlc.arg(draft_uidvalidity),sqlc.arg(send_at),sqlc.arg(send_at),'pending',
 sqlc.arg(smtp_secret),sqlc.arg(idempotency_key),sqlc.arg(request_hash),(SELECT md5(m.password_hash) FROM mailboxes m WHERE m.tenant_id=sqlc.arg(tenant_id) AND m.id=sqlc.arg(mailbox_id))
) RETURNING *;

-- name: PlatformGetMailboxScheduledSendByKey :one
SELECT * FROM mailbox_scheduled_sends
WHERE tenant_id=$1 AND mailbox_id=$2 AND idempotency_key=$3;

-- name: PlatformGetMailboxScheduledSend :one
SELECT * FROM mailbox_scheduled_sends
WHERE tenant_id=$1 AND mailbox_id=$2 AND id=$3;

-- name: PlatformListMailboxScheduledSends :many
SELECT * FROM mailbox_scheduled_sends
WHERE tenant_id=$1 AND mailbox_id=$2
ORDER BY created_at DESC,id DESC
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);

-- name: PlatformListMailboxScheduledSendsEnriched :many
SELECT s.id, s.tenant_id, s.mailbox_id, s.draft_folder, s.draft_uid, s.send_at, s.status, s.attempts, s.last_error, s.created_at, s.updated_at, s.draft_uidvalidity,  s.next_attempt_at,  s.sent_at, s.sent_copy_state,
       COALESCE(m.subject, '')::text AS subject
FROM mailbox_scheduled_sends s
LEFT JOIN mailbox_conversation_messages m
  ON m.tenant_id = s.tenant_id
 AND m.mailbox_id = s.mailbox_id
 AND m.folder = s.draft_folder
 AND m.uid_validity = s.draft_uidvalidity
 AND m.uid = s.draft_uid
WHERE s.tenant_id=$1 AND s.mailbox_id=$2
  AND (sqlc.arg(schedule_id)::bigint=0 OR s.id=sqlc.arg(schedule_id))
  AND (sqlc.arg(view_group)::text='' OR
       (s.status IN ('pending','preparing','submitting','uncertain','held','review'))=(sqlc.arg(view_group)::text='active'))
ORDER BY CASE WHEN sqlc.arg(view_group)::text='active' THEN s.send_at END ASC,
         s.created_at DESC, s.id DESC
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);

-- name: PlatformRescheduleMailboxScheduledSend :one
UPDATE mailbox_scheduled_sends
SET send_at = sqlc.arg(send_at),
    next_attempt_at = sqlc.arg(send_at),
    updated_at = now()
WHERE tenant_id = sqlc.arg(tenant_id)
  AND mailbox_id = sqlc.arg(mailbox_id)
  AND id = sqlc.arg(id)
  AND status = 'pending'
RETURNING *;

-- name: PlatformCancelMailboxScheduledSend :one
UPDATE mailbox_scheduled_sends
SET status='cancelled',smtp_secret='',sent_raw_secret='',sent_raw=NULL,claim_token=claim_token+1,lease_until=NULL,
 updated_at=now(),last_error=NULL
WHERE tenant_id=$1 AND mailbox_id=$2 AND id=$3 AND status IN('pending','preparing','review','cancelled')
RETURNING *;

-- name: PlatformClaimMailboxScheduledSend :one
WITH candidate AS (
 SELECT s.id FROM mailbox_scheduled_sends s
 JOIN mailboxes m ON m.tenant_id=s.tenant_id AND m.id=s.mailbox_id
 JOIN tenants t ON t.id=s.tenant_id
 JOIN domains d ON d.tenant_id=m.tenant_id AND d.id=m.domain_id
 WHERE s.status='pending' AND s.next_attempt_at<=now() AND s.draft_uidvalidity>0
  AND m.status='active' AND t.status='active' AND d.status='active'
 ORDER BY s.next_attempt_at ASC,s.id ASC
 FOR UPDATE OF s SKIP LOCKED LIMIT 1
)
UPDATE mailbox_scheduled_sends s
SET status='preparing',attempts=s.attempts+1,claim_token=s.claim_token+1,
 lease_until=now()+interval '5 minutes',updated_at=now()
FROM candidate c WHERE s.id=c.id
RETURNING s.*;

-- name: PlatformGetMailboxScheduledSendAddress :one
SELECT m.address FROM mailboxes m
JOIN tenants t ON t.id=m.tenant_id
JOIN domains d ON d.tenant_id=m.tenant_id AND d.id=m.domain_id
WHERE m.tenant_id=sqlc.arg(tenant_id) AND m.id=sqlc.arg(mailbox_id)
 AND m.status='active' AND t.status='active' AND d.status='active';

-- name: PlatformBeginMailboxScheduledSendSubmission :one
UPDATE mailbox_scheduled_sends s
SET status='submitting',sent_raw_secret=sqlc.arg(raw_secret),sent_raw=NULL,updated_at=now()
WHERE NOT urmail_restore_quarantine_active()
 AND s.id=sqlc.arg(id) AND s.claim_token=sqlc.arg(claim_token)
 AND sqlc.arg(raw_secret)::text<>'' AND (s.sent_raw_secret='' OR s.sent_raw_secret=sqlc.arg(raw_secret))
 AND s.status='preparing' AND s.lease_until>now()
 AND (NOT sqlc.arg(web_grant)::boolean OR (
    s.smtp_password_version=(SELECT md5(m.password_hash) FROM mailboxes m WHERE m.tenant_id=s.tenant_id AND m.id=s.mailbox_id AND m.send_enabled
      AND (m.address=sqlc.arg(web_sender)::text OR EXISTS (
        SELECT 1 FROM mailbox_aliases a
        JOIN domains ad ON ad.id=a.domain_id AND ad.tenant_id=a.tenant_id
        WHERE a.tenant_id=m.tenant_id AND a.active AND ad.status='active' AND ad.provisioning_state='ready'
          AND m.address=ANY(a.sender_logins) AND sqlc.arg(web_sender)::text=a.local_part||'@'||ad.fqdn
      )))
    AND sqlc.arg(settings_version)::int=COALESCE((SELECT ms.version FROM mailbox_settings ms WHERE ms.tenant_id=s.tenant_id AND ms.mailbox_id=s.mailbox_id),0)
 ))
 AND EXISTS(SELECT 1 FROM mailboxes m JOIN tenants t ON t.id=m.tenant_id
  JOIN domains d ON d.tenant_id=m.tenant_id AND d.id=m.domain_id
  WHERE m.tenant_id=s.tenant_id AND m.id=s.mailbox_id
   AND m.status='active' AND t.status='active' AND d.status='active')
RETURNING s.*;

-- name: PlatformFinishMailboxScheduledSend :one
UPDATE mailbox_scheduled_sends
SET status=sqlc.arg(final_status),smtp_secret='',sent_raw_secret=CASE WHEN sqlc.arg(final_status)::text='failed' THEN '' ELSE sent_raw_secret END,last_error=sqlc.narg(last_error),
 lease_until=NULL,updated_at=now(),sent_at=CASE WHEN sqlc.arg(final_status)::text='sent' THEN now() ELSE sent_at END
WHERE id=sqlc.arg(id) AND claim_token=sqlc.arg(claim_token) AND status=sqlc.arg(expected_status)
RETURNING *;

-- name: PlatformRequeueMailboxScheduledSend :one
UPDATE mailbox_scheduled_sends
SET status=CASE WHEN smtp_password_version='' AND NOT starts_with(idempotency_key,'app.') THEN 'review' ELSE 'pending' END,
 next_attempt_at=sqlc.arg(next_attempt_at),
 last_error=CASE WHEN smtp_password_version='' AND NOT starts_with(idempotency_key,'app.') THEN 'SCHEDULE_ACCESS_REVIEW' ELSE sqlc.narg(last_error)::text END,
 lease_until=NULL,updated_at=now()
WHERE id=sqlc.arg(id) AND claim_token=sqlc.arg(claim_token) AND status=sqlc.arg(expected_status)
RETURNING *;

-- name: PlatformRecoverStaleMailboxScheduledSends :execrows
UPDATE mailbox_scheduled_sends
SET status=CASE WHEN status='preparing' THEN 'pending' ELSE 'uncertain' END,
 next_attempt_at=now()+interval '30 seconds',claim_token=claim_token+1,
 smtp_secret=CASE WHEN status='preparing' THEN smtp_secret ELSE '' END,
 lease_until=NULL,updated_at=now(),
 last_error=CASE WHEN status='preparing' THEN 'SCHEDULE_PREPARATION_EXPIRED' ELSE 'SCHEDULE_DELIVERY_UNCERTAIN' END
WHERE status IN('preparing','submitting') AND lease_until<now();

-- name: PlatformAcknowledgeUncertainScheduledSend :one
UPDATE mailbox_scheduled_sends SET status='cancelled',smtp_secret='',sent_raw=NULL,sent_raw_secret='',lease_until=NULL,claim_token=claim_token+1,last_error='SCHEDULE_UNCERTAIN_ACKNOWLEDGED',updated_at=now()
WHERE NOT urmail_restore_quarantine_active() AND tenant_id=$1 AND mailbox_id=$2 AND id=$3 AND status IN('uncertain','held') RETURNING *;

-- name: PlatformListDelegatedSchedules :many
SELECT id, draft_folder, draft_uid, draft_uidvalidity, status, attempts, send_at, next_attempt_at, sent_at, last_error, sent_copy_state, created_at, updated_at, idempotency_key FROM mailbox_scheduled_sends
WHERE tenant_id=$1 AND mailbox_id=$2 AND starts_with(idempotency_key, sqlc.arg(key_prefix)::text)
ORDER BY created_at DESC, id DESC LIMIT 50;

-- name: PlatformDelegatedScheduleCredential :one
SELECT m.address, COALESCE(l.preferences->>'sealed_mail_secret','')::text AS sealed_secret
FROM integration.plugin_account_links l
JOIN public.mailboxes m ON m.id=l.mailbox_id AND m.tenant_id=l.tenant_id
WHERE l.tenant_id=$1 AND l.mailbox_id=$2 AND l.plugin_id=$3 AND l.id=$4 AND l.revoked_at IS NULL;

-- name: PlatformLockWebScheduleAuthority :one
SELECT m.address FROM mailboxes m
JOIN mailbox_sessions s ON s.tenant_id=m.tenant_id AND s.mailbox_id=m.id
JOIN domains d ON d.id=m.domain_id AND d.tenant_id=m.tenant_id
JOIN tenants t ON t.id=m.tenant_id
WHERE m.tenant_id=sqlc.arg(tenant_id) AND m.id=sqlc.arg(mailbox_id)
 AND s.token_hash=sqlc.arg(token_hash) AND s.revoked_at IS NULL AND s.expires_at>now()
 AND m.send_enabled AND m.status='active' AND d.status='active' AND t.status='active'
 AND s.password_version=md5(m.password_hash)
FOR UPDATE OF m,s;

-- name: PlatformPauseWebSchedule :one
UPDATE mailbox_scheduled_sends SET status='review',last_error=sqlc.arg(reason),
 claim_token=claim_token+1,lease_until=NULL,updated_at=now()
WHERE tenant_id=sqlc.arg(tenant_id) AND mailbox_id=sqlc.arg(mailbox_id) AND id=sqlc.arg(id)
 AND status='preparing' AND claim_token=sqlc.arg(claim_token)
 AND NOT starts_with(idempotency_key,'app.') RETURNING *;

-- name: PlatformConfirmWebSchedule :one
UPDATE mailbox_scheduled_sends s SET status='pending', last_error=NULL, attempts=0,
 send_at=sqlc.arg(send_at),next_attempt_at=sqlc.arg(send_at),smtp_secret=sqlc.arg(grant_secret),
 smtp_password_version=(SELECT md5(m.password_hash) FROM mailboxes m WHERE m.tenant_id=s.tenant_id AND m.id=s.mailbox_id),
 claim_token=claim_token+1, sent_raw_secret='',sent_raw=NULL,updated_at=now()
WHERE s.tenant_id=sqlc.arg(tenant_id) AND s.mailbox_id=sqlc.arg(mailbox_id) AND s.id=sqlc.arg(id)
 AND status='review' AND claim_token=sqlc.arg(claim_token)
 AND NOT starts_with(idempotency_key,'app.')
 AND sqlc.arg(send_at)>now() AND NOT urmail_restore_quarantine_active()
 AND sqlc.arg(settings_version)::int=COALESCE((SELECT ms.version FROM mailbox_settings ms WHERE ms.tenant_id=s.tenant_id AND ms.mailbox_id=s.mailbox_id),0)
RETURNING *;

-- The delete and insert are atomic. A failed sink leaves the original
-- receipt in place and can never requeue SMTP or claim a copy lease.
-- name: PlatformDrainScheduledAudit :execrows
WITH batch AS (
 SELECT id FROM public.scheduled_audit_pending ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED
), events AS (
 DELETE FROM public.scheduled_audit_pending WHERE id IN (SELECT id FROM batch)
 RETURNING id,tenant_id,schedule_id,action,detail,occurred_at
)
INSERT INTO public.audit_logs(tenant_id,action,target_type,target_id,detail,created_at)
SELECT tenant_id,action,'mailbox_scheduled_send',schedule_id::text,detail,occurred_at
FROM events ORDER BY id;
