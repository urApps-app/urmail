-- Retain review evidence and the associated notifications on downgrade.
DROP TRIGGER urmail_pause_web_schedules ON public.mailboxes;
DROP FUNCTION public.urmail_pause_web_schedules();
DROP TRIGGER urmail_schedule_review_notice ON public.mailbox_scheduled_sends;
DROP FUNCTION public.urmail_schedule_review_notice();
SET LOCAL ROLE urmail_platform;
UPDATE public.mailbox_scheduled_sends
 SET status='held',claim_token=claim_token+1,lease_until=NULL,updated_at=now(),last_error='SCHEDULE_REVIEW_REQUIRED'
 WHERE status IN ('review','pending','preparing') AND NOT starts_with(idempotency_key,'app.');
SET LOCAL ROLE urmail_migrate;
DROP INDEX public.mailbox_scheduled_sends_active_draft_idx;
CREATE UNIQUE INDEX mailbox_scheduled_sends_active_draft_idx
 ON public.mailbox_scheduled_sends(tenant_id,mailbox_id,draft_folder,draft_uidvalidity,draft_uid)
 WHERE draft_uidvalidity>0 AND status IN('pending','preparing','submitting','uncertain','held');
ALTER TABLE public.mailbox_scheduled_sends DROP CONSTRAINT mailbox_scheduled_sends_status_check;
ALTER TABLE public.mailbox_scheduled_sends ADD CONSTRAINT mailbox_scheduled_sends_status_check
 CHECK(status IN ('pending','preparing','submitting','sent','uncertain','failed','cancelled','held'));
