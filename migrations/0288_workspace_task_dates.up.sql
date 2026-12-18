-- Legacy timestamps remain precise instants, including UTC end-of-day values.
ALTER TABLE workspace.tasks
    ADD COLUMN due_date date,
    ADD COLUMN due_timezone text,
    ADD CONSTRAINT tasks_date_pair CHECK (
        (due_date IS NULL AND due_timezone IS NULL) OR
        (due_date IS NOT NULL AND due_timezone IS NOT NULL AND due_timezone <> '' AND due_at IS NOT NULL)
    );

-- An older client writing a different instant cannot leave stale date metadata.
CREATE FUNCTION workspace.guard_task_date() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF NEW.due_at IS DISTINCT FROM OLD.due_at
       AND NEW.due_date IS NOT DISTINCT FROM OLD.due_date
       AND NEW.due_timezone IS NOT DISTINCT FROM OLD.due_timezone THEN
        NEW.due_date := NULL;
        NEW.due_timezone := NULL;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER guard_task_date BEFORE UPDATE OF due_at ON workspace.tasks
    FOR EACH ROW EXECUTE FUNCTION workspace.guard_task_date();

-- A retried read-all request cannot include newly visible or late-committed
-- notifications below its original ID horizon. Keep only the committed count.
CREATE TABLE workspace.notification_read_receipts (
    tenant_id bigint NOT NULL,
    mailbox_id bigint NOT NULL,
    operation_id uuid NOT NULL,
    through_id bigint NOT NULL CHECK(through_id>0),
    affected bigint NOT NULL DEFAULT 0 CHECK(affected>=0),
    expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
    PRIMARY KEY (tenant_id,mailbox_id,operation_id),
    FOREIGN KEY (tenant_id,mailbox_id) REFERENCES public.mailboxes(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX notification_read_receipts_expiry ON workspace.notification_read_receipts(tenant_id,mailbox_id,expires_at);
ALTER TABLE workspace.notification_read_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace.notification_read_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY member_scope ON workspace.notification_read_receipts
 USING (tenant_id=nullif(current_setting('urmail.tenant_id',true),'')::bigint
    AND mailbox_id=nullif(current_setting('urmail.mailbox_id',true),'')::bigint);
REVOKE ALL ON workspace.notification_read_receipts FROM PUBLIC, urmail_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace.notification_read_receipts TO urmail_platform;
DO $$ BEGIN
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='urmail_svc_workspace') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON workspace.notification_read_receipts TO urmail_svc_workspace;
    END IF;
END $$;
