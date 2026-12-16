-- M0-B2: Real-time wake trigger on mailbox_changes + optional trashed flag.

ALTER TABLE public.mailbox_changes
    ADD COLUMN IF NOT EXISTS trashed BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.trg_mailbox_changes_notify()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_collection TEXT;
BEGIN
    IF NEW.resource_type IN ('calendar', 'event') THEN
        v_collection := 'calendar';
    ELSE
        v_collection := 'contacts';
    END IF;
    PERFORM pg_notify('urmail_client_events', NEW.tenant_id::text || ':' || NEW.mailbox_id::text || ':' || v_collection);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_public_mailbox_changes_notify ON public.mailbox_changes;
CREATE TRIGGER trg_public_mailbox_changes_notify
    AFTER INSERT ON public.mailbox_changes
    FOR EACH ROW EXECUTE FUNCTION public.trg_mailbox_changes_notify();
