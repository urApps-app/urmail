-- Copy workers can reclaim a failed manual attempt. Record the current lease
-- owner, not the actor from a previous attempt.
ALTER TABLE public.mailbox_scheduled_sends ADD COLUMN manual_copy_lease boolean NOT NULL DEFAULT false;

-- A journal is needed only when the audit sink is unavailable. It contains
-- no message, grant, SMTP data or raw error, and survives schedule deletion.
CREATE TABLE public.scheduled_audit_pending (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id bigint REFERENCES public.tenants(id) ON DELETE SET NULL,
    schedule_id bigint NOT NULL,
    action text NOT NULL CHECK (starts_with(action,'mailbox.scheduled_send.')),
    detail jsonb NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.scheduled_audit_pending ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_audit_pending FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.scheduled_audit_pending FROM PUBLIC,urmail_app;
CREATE POLICY platform_scheduled_audit ON public.scheduled_audit_pending TO urmail_platform USING (true) WITH CHECK (true);
ALTER TABLE public.scheduled_audit_pending OWNER TO urmail_platform;

CREATE FUNCTION public.urmail_record_scheduled_audit()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    event text;
    outcome text;
    actor text := 'system';
    phase text := 'schedule';
    facts jsonb := '{}';
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'pending' THEN RETURN NEW; END IF;
        event := 'created'; outcome := 'queued'; actor := 'mailbox';
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
        CASE
        WHEN NEW.status='pending' AND OLD.status='review' THEN
            event := 'reconfirmed'; outcome := 'reconfirmed'; actor := 'mailbox';
        WHEN NEW.status='pending' AND OLD.status IN ('preparing','submitting') THEN
            event := 'retry'; outcome := 'retrying';
        WHEN NEW.status='review' THEN
            event := 'review'; outcome := 'review_required';
        WHEN NEW.status='cancelled' AND OLD.status IN ('uncertain','held') THEN
            event := 'acknowledged'; outcome := 'acknowledged'; actor := 'mailbox';
        WHEN NEW.status='cancelled' THEN
            event := 'cancelled'; outcome := 'cancelled'; actor := 'mailbox';
        WHEN NEW.status='failed' THEN event := 'failed'; outcome := 'stopped';
        WHEN NEW.status='held' THEN event := 'held'; outcome := 'held';
        WHEN NEW.status='uncertain' THEN
            event := 'uncertain'; outcome := 'delivery_uncertain'; phase := 'submission';
            facts := jsonb_build_object('result_code','SCHEDULE_DELIVERY_UNCERTAIN');
        WHEN OLD.status='submitting' AND NEW.status='sent' AND NEW.sent_copy_state='pending' THEN
            event := 'sent'; outcome := 'accepted_copy_pending'; phase := 'submission';
            facts := jsonb_build_object('result_code','SENT_COPY_PENDING');
        ELSE RETURN NEW;
        END CASE;
    ELSIF NEW.status='pending' AND NEW.send_at IS DISTINCT FROM OLD.send_at THEN
        event := 'rescheduled'; outcome := 'rescheduled'; actor := 'mailbox';
        facts := jsonb_build_object('send_at',NEW.send_at);
    ELSIF NEW.status='sent' AND NEW.sent_copy_state IS DISTINCT FROM OLD.sent_copy_state THEN
        phase := 'sent_copy';
        IF NEW.sent_copy_state='complete' THEN
            IF NEW.manual_copy_lease OR NEW.copy_attempts>0 THEN
                event := 'sent_copy_repaired'; outcome := 'copy_repaired';
                IF NEW.manual_copy_lease THEN actor := 'mailbox'; END IF;
            ELSE
                event := 'sent_copy_saved'; outcome := 'copy_saved';
            END IF;
            facts := jsonb_build_object('result','complete');
        ELSIF NEW.sent_copy_state='held' THEN
            event := 'sent_copy_held'; outcome := 'copy_held';
        ELSE RETURN NEW;
        END IF;
    ELSE RETURN NEW;
    END IF;
    IF actor='mailbox' AND event IN ('created','cancelled') AND starts_with(NEW.idempotency_key,'app.') THEN
        actor := 'delegated';
    END IF;
    facts := facts || jsonb_build_object('actor_type',actor,'mailbox_id',NEW.mailbox_id,
        'schedule_id',NEW.id,'phase',phase,'outcome',outcome);
    event := 'mailbox.scheduled_send.' || event;
    BEGIN
        -- Never wait behind audit DDL when SMTP has already accepted.
        LOCK TABLE public.audit_logs IN ROW EXCLUSIVE MODE NOWAIT;
        INSERT INTO public.audit_logs(tenant_id,action,target_type,target_id,detail)
        VALUES (NEW.tenant_id,event,'mailbox_scheduled_send',NEW.id::text,facts);
    EXCEPTION WHEN OTHERS THEN
        INSERT INTO public.scheduled_audit_pending(tenant_id,schedule_id,action,detail)
        VALUES (NEW.tenant_id,NEW.id,event,facts);
    END;
    RETURN NEW;
END $$;
CREATE TRIGGER urmail_record_scheduled_audit
 AFTER INSERT OR UPDATE OF status,send_at,sent_copy_state ON public.mailbox_scheduled_sends
 FOR EACH ROW EXECUTE FUNCTION public.urmail_record_scheduled_audit();
