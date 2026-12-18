DROP TRIGGER urmail_record_scheduled_audit ON public.mailbox_scheduled_sends;
DROP FUNCTION public.urmail_record_scheduled_audit();
-- Fail rollback rather than drop an unrecorded event.
SET LOCAL ROLE urmail_platform;
LOCK TABLE public.scheduled_audit_pending IN ACCESS EXCLUSIVE MODE;
INSERT INTO public.audit_logs(tenant_id,action,target_type,target_id,detail,created_at)
 SELECT tenant_id,action,'mailbox_scheduled_send',schedule_id::text,detail,occurred_at
 FROM public.scheduled_audit_pending ORDER BY id;
DROP TABLE public.scheduled_audit_pending;
RESET ROLE;
ALTER TABLE public.mailbox_scheduled_sends DROP COLUMN manual_copy_lease;
