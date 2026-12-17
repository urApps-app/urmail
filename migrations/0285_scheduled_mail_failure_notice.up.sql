-- The worker and the notification commit together. No message content,
-- application credentials or recipient addresses enter the notification.
INSERT INTO workspace.notification_types (source_app, type_id)
VALUES ('core:mail','mail.schedule_failed') ON CONFLICT DO NOTHING;

CREATE FUNCTION public.urmail_scheduled_mail_failure_notice()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
    INSERT INTO workspace.notifications (
        tenant_id, mailbox_id, source_app, type_id, event_key, title_key, body_key, link, inapp
    ) VALUES (
        NEW.tenant_id, NEW.mailbox_id, 'core:mail', 'mail.schedule_failed', 'schedule:' || NEW.id,
        'webmail_next.schedule_failed_title', 'webmail_next.schedule_failed_body',
        '/workspace/mail?folder=__scheduled__', true
    ) ON CONFLICT (tenant_id, mailbox_id, source_app, type_id, event_key) DO NOTHING;
    RETURN NEW;
END $$;

CREATE TRIGGER urmail_scheduled_mail_failure_notice
    AFTER UPDATE OF status ON public.mailbox_scheduled_sends
    FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'failed')
    EXECUTE FUNCTION public.urmail_scheduled_mail_failure_notice();
