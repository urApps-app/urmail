-- M0-B2: Workspace monotonic change log + tasks.version + pg_notify('urmail_client_events', IDs-only).

ALTER TABLE workspace.tasks
    ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS workspace.change_log (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id        BIGINT NOT NULL,
    resource_type    TEXT NOT NULL CHECK (resource_type IN ('task', 'note_space', 'note', 'note_comment', 'notification')),
    resource_id      BIGINT NOT NULL,
    owner_mailbox_id BIGINT,
    scope_type       TEXT NOT NULL DEFAULT 'personal',
    scope_id         BIGINT,
    version          INT NOT NULL DEFAULT 1,
    op               TEXT NOT NULL CHECK (op IN ('upsert', 'delete', 'trash', 'restore', 'purge', 'resync')),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspace_change_log_tenant_id
    ON workspace.change_log (tenant_id, id);

CREATE INDEX IF NOT EXISTS idx_workspace_change_log_tenant_owner_id
    ON workspace.change_log (tenant_id, owner_mailbox_id, id);

CREATE INDEX IF NOT EXISTS idx_workspace_change_log_created_at
    ON workspace.change_log (created_at);

ALTER TABLE workspace.change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace.change_log FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS workspace_change_log_tenant_isolation ON workspace.change_log;
CREATE POLICY workspace_change_log_tenant_isolation ON workspace.change_log
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

-- Trigger helper for workspace.tasks.
CREATE OR REPLACE FUNCTION workspace.trg_tasks_change_log()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_op TEXT := 'upsert';
BEGIN
    IF TG_OP = 'DELETE' THEN
        INSERT INTO workspace.change_log (tenant_id, resource_type, resource_id, owner_mailbox_id, scope_type, scope_id, version, op)
        VALUES (OLD.tenant_id, 'task', OLD.id, OLD.creator_mailbox_id, OLD.scope_type, OLD.scope_id, OLD.version, 'delete');
        PERFORM pg_notify('urmail_client_events', OLD.tenant_id::text || ':' || COALESCE(OLD.creator_mailbox_id, 0)::text || ':tasks');
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' AND (OLD.scope_type IS DISTINCT FROM NEW.scope_type OR OLD.scope_id IS DISTINCT FROM NEW.scope_id) THEN
        v_op := 'resync';
    END IF;
    INSERT INTO workspace.change_log (tenant_id, resource_type, resource_id, owner_mailbox_id, scope_type, scope_id, version, op)
    VALUES (NEW.tenant_id, 'task', NEW.id, NEW.creator_mailbox_id, NEW.scope_type, NEW.scope_id, NEW.version, v_op);
    PERFORM pg_notify('urmail_client_events', NEW.tenant_id::text || ':' || COALESCE(NEW.creator_mailbox_id, 0)::text || ':tasks');
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspace_tasks_change_log ON workspace.tasks;
CREATE TRIGGER trg_workspace_tasks_change_log
    AFTER INSERT OR UPDATE OR DELETE ON workspace.tasks
    FOR EACH ROW EXECUTE FUNCTION workspace.trg_tasks_change_log();

-- Trigger helper for workspace.note_spaces.
CREATE OR REPLACE FUNCTION workspace.trg_note_spaces_change_log()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_op TEXT := 'upsert';
BEGIN
    IF TG_OP = 'DELETE' THEN
        INSERT INTO workspace.change_log (tenant_id, resource_type, resource_id, owner_mailbox_id, scope_type, scope_id, version, op)
        VALUES (OLD.tenant_id, 'note_space', OLD.id, OLD.owner_mailbox_id, OLD.visibility, OLD.scope_id, 1, 'delete');
        PERFORM pg_notify('urmail_client_events', OLD.tenant_id::text || ':' || COALESCE(OLD.owner_mailbox_id, 0)::text || ':notes');
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' AND (OLD.visibility IS DISTINCT FROM NEW.visibility OR OLD.scope_id IS DISTINCT FROM NEW.scope_id) THEN
        v_op := 'resync';
    END IF;
    INSERT INTO workspace.change_log (tenant_id, resource_type, resource_id, owner_mailbox_id, scope_type, scope_id, version, op)
    VALUES (NEW.tenant_id, 'note_space', NEW.id, NEW.owner_mailbox_id, NEW.visibility, NEW.scope_id, 1, v_op);
    PERFORM pg_notify('urmail_client_events', NEW.tenant_id::text || ':' || COALESCE(NEW.owner_mailbox_id, 0)::text || ':notes');
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspace_note_spaces_change_log ON workspace.note_spaces;
CREATE TRIGGER trg_workspace_note_spaces_change_log
    AFTER INSERT OR UPDATE OR DELETE ON workspace.note_spaces
    FOR EACH ROW EXECUTE FUNCTION workspace.trg_note_spaces_change_log();

-- Trigger helper for workspace.notes.
CREATE OR REPLACE FUNCTION workspace.trg_notes_change_log()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_scope_type TEXT := 'personal';
    v_scope_id   BIGINT := NULL;
    v_space_id   BIGINT;
    v_tenant_id  BIGINT;
    v_owner_id   BIGINT;
    v_res_id     BIGINT;
    v_ver        INT;
    v_op         TEXT := 'upsert';
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_space_id := OLD.space_id;
        v_tenant_id := OLD.tenant_id;
        v_owner_id := OLD.author_mailbox_id;
        v_res_id := OLD.id;
        v_ver := OLD.version;
        v_op := 'delete';
    ELSE
        v_space_id := NEW.space_id;
        v_tenant_id := NEW.tenant_id;
        v_owner_id := NEW.author_mailbox_id;
        v_res_id := NEW.id;
        v_ver := NEW.version;
    END IF;

    SELECT ns.visibility, ns.scope_id
      INTO v_scope_type, v_scope_id
      FROM workspace.note_spaces ns
     WHERE ns.id = v_space_id;

    INSERT INTO workspace.change_log (tenant_id, resource_type, resource_id, owner_mailbox_id, scope_type, scope_id, version, op)
    VALUES (v_tenant_id, 'note', v_res_id, v_owner_id, COALESCE(v_scope_type, 'personal'), v_scope_id, v_ver, v_op);
    PERFORM pg_notify('urmail_client_events', v_tenant_id::text || ':' || COALESCE(v_owner_id, 0)::text || ':notes');

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspace_notes_change_log ON workspace.notes;
CREATE TRIGGER trg_workspace_notes_change_log
    AFTER INSERT OR UPDATE OR DELETE ON workspace.notes
    FOR EACH ROW EXECUTE FUNCTION workspace.trg_notes_change_log();

-- Trigger helper for workspace.note_comments.
CREATE OR REPLACE FUNCTION workspace.trg_note_comments_change_log()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_tenant_id  BIGINT;
    v_scope_type TEXT := 'personal';
    v_scope_id   BIGINT := NULL;
    v_note_id    BIGINT;
    v_owner_id   BIGINT;
    v_res_id     BIGINT;
    v_op         TEXT := 'upsert';
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_note_id := OLD.note_id;
        v_owner_id := OLD.author_mailbox_id;
        v_res_id := OLD.id;
        v_op := 'delete';
    ELSE
        v_note_id := NEW.note_id;
        v_owner_id := NEW.author_mailbox_id;
        v_res_id := NEW.id;
    END IF;

    SELECT n.tenant_id, COALESCE(ns.visibility, 'personal'), ns.scope_id
      INTO v_tenant_id, v_scope_type, v_scope_id
      FROM workspace.notes n
      LEFT JOIN workspace.note_spaces ns ON ns.id = n.space_id
     WHERE n.id = v_note_id;

    IF v_tenant_id IS NOT NULL THEN
        INSERT INTO workspace.change_log (tenant_id, resource_type, resource_id, owner_mailbox_id, scope_type, scope_id, version, op)
        VALUES (v_tenant_id, 'note_comment', v_res_id, v_owner_id, v_scope_type, v_scope_id, 1, v_op);
        PERFORM pg_notify('urmail_client_events', v_tenant_id::text || ':' || COALESCE(v_owner_id, 0)::text || ':notes');
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspace_note_comments_change_log ON workspace.note_comments;
CREATE TRIGGER trg_workspace_note_comments_change_log
    AFTER INSERT OR UPDATE OR DELETE ON workspace.note_comments
    FOR EACH ROW EXECUTE FUNCTION workspace.trg_note_comments_change_log();

-- Trigger helper for workspace.notifications.
CREATE OR REPLACE FUNCTION workspace.trg_notifications_change_log()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        INSERT INTO workspace.change_log (tenant_id, resource_type, resource_id, owner_mailbox_id, scope_type, version, op)
        VALUES (OLD.tenant_id, 'notification', OLD.id, OLD.mailbox_id, 'personal', 1, 'delete');
        PERFORM pg_notify('urmail_client_events', OLD.tenant_id::text || ':' || OLD.mailbox_id::text || ':notifications');
        RETURN OLD;
    END IF;
    INSERT INTO workspace.change_log (tenant_id, resource_type, resource_id, owner_mailbox_id, scope_type, version, op)
    VALUES (NEW.tenant_id, 'notification', NEW.id, NEW.mailbox_id, 'personal', 1, 'upsert');
    PERFORM pg_notify('urmail_client_events', NEW.tenant_id::text || ':' || NEW.mailbox_id::text || ':notifications');
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspace_notifications_change_log ON workspace.notifications;
CREATE TRIGGER trg_workspace_notifications_change_log
    AFTER INSERT OR UPDATE OR DELETE ON workspace.notifications
    FOR EACH ROW EXECUTE FUNCTION workspace.trg_notifications_change_log();

DO $$
DECLARE
    role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['urmail_app', 'urmail_platform', 'urmail_svc_mailbox']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON workspace.change_log TO %I', role_name);
        END IF;
    END LOOP;
END $$;
