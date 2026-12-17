DROP TRIGGER IF EXISTS urmail_scheduled_mail_failure_notice ON public.mailbox_scheduled_sends;
DROP FUNCTION IF EXISTS public.urmail_scheduled_mail_failure_notice();
-- Keep existing history and its type when rolling back.
DELETE FROM workspace.notification_types t
WHERE t.source_app='core:mail' AND t.type_id='mail.schedule_failed'
    AND NOT EXISTS (SELECT 1 FROM workspace.notifications n
        WHERE n.source_app=t.source_app AND n.type_id=t.type_id)
    AND NOT EXISTS (SELECT 1 FROM workspace.notification_preferences p
        WHERE p.source_app=t.source_app AND p.type_id=t.type_id);
