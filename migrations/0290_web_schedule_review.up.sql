-- A review is known not to have entered SMTP. Never treat it as an
-- acknowledgement of an uncertain submission or release its draft implicitly.
ALTER TABLE public.mailbox_scheduled_sends DROP CONSTRAINT mailbox_scheduled_sends_status_check;
ALTER TABLE public.mailbox_scheduled_sends ADD CONSTRAINT mailbox_scheduled_sends_status_check
 CHECK(status IN ('pending','preparing','submitting','sent','uncertain','failed','cancelled','held','review'));
DROP INDEX public.mailbox_scheduled_sends_active_draft_idx;
CREATE UNIQUE INDEX mailbox_scheduled_sends_active_draft_idx
 ON public.mailbox_scheduled_sends(tenant_id,mailbox_id,draft_folder,draft_uidvalidity,draft_uid)
 WHERE draft_uidvalidity>0 AND status IN('pending','preparing','submitting','uncertain','held','review');

INSERT INTO workspace.notification_types (source_app, type_id)
VALUES ('core:mail','mail.schedule_review') ON CONFLICT DO NOTHING;

CREATE FUNCTION public.urmail_schedule_review_notice()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
 INSERT INTO workspace.notifications (
    tenant_id,mailbox_id,source_app,type_id,event_key,title_key,body_key,link,inapp
 ) VALUES (
    NEW.tenant_id,NEW.mailbox_id,'core:mail','mail.schedule_review','schedule:'||NEW.id||':'||NEW.claim_token,
    'webmail_next.schedule_review_title','webmail_next.schedule_review_body','/workspace/mail?folder=__scheduled__',true
 ) ON CONFLICT (tenant_id,mailbox_id,source_app,type_id,event_key) DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER urmail_schedule_review_notice AFTER UPDATE OF status ON public.mailbox_scheduled_sends
 FOR EACH ROW WHEN (NEW.status='review' AND OLD.status IS DISTINCT FROM NEW.status)
 EXECUTE FUNCTION public.urmail_schedule_review_notice();

-- Fence a preparing worker in the same transaction that invalidates access.
-- An in-flight SMTP transaction may already have been accepted. Invalidate
-- only its retry authority, leaving its acceptance and recovery paths intact.
CREATE FUNCTION public.urmail_pause_web_schedules()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
 UPDATE public.mailbox_scheduled_sends s
 SET status=CASE WHEN status='submitting' THEN status ELSE 'review' END,
     claim_token=claim_token+CASE WHEN status='submitting' THEN 0 ELSE 1 END,
     lease_until=CASE WHEN status='submitting' THEN lease_until END,
     smtp_password_version='', updated_at=now(),
     last_error=CASE WHEN status='submitting' THEN last_error ELSE 'SCHEDULE_ACCESS_REVIEW' END
 WHERE s.tenant_id=NEW.tenant_id AND s.mailbox_id=NEW.id
   AND NOT starts_with(s.idempotency_key,'app.') AND status IN ('pending','preparing','review','submitting');
 RETURN NEW;
END $$;
ALTER FUNCTION public.urmail_pause_web_schedules() OWNER TO urmail_platform;
REVOKE ALL ON FUNCTION public.urmail_pause_web_schedules() FROM PUBLIC;
CREATE TRIGGER urmail_pause_web_schedules
 AFTER UPDATE OF password_hash,mfa_enabled,mfa_secret,status,address ON public.mailboxes
 FOR EACH ROW WHEN (
   OLD.password_hash IS DISTINCT FROM NEW.password_hash OR
   OLD.mfa_enabled IS DISTINCT FROM NEW.mfa_enabled OR
   OLD.mfa_secret IS DISTINCT FROM NEW.mfa_secret OR
   OLD.address IS DISTINCT FROM NEW.address OR
   (NEW.status<>'active' AND OLD.status IS DISTINCT FROM NEW.status))
 EXECUTE FUNCTION public.urmail_pause_web_schedules();

-- Legacy web jobs cannot prove the scope of a new service grant.
SET LOCAL ROLE urmail_platform;
UPDATE public.mailbox_scheduled_sends
 SET status='review',claim_token=claim_token+1,lease_until=NULL,updated_at=now(),last_error='SCHEDULE_ACCESS_REVIEW'
 WHERE status IN ('pending','preparing') AND NOT starts_with(idempotency_key,'app.');
