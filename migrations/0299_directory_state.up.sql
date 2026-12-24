-- M0-B2: Organization directory invalidation version state (identity schema only).

CREATE TABLE IF NOT EXISTS identity.directory_state (
    tenant_id  BIGINT PRIMARY KEY,
    version    BIGINT NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE identity.directory_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.directory_state FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS directory_state_tenant_isolation ON identity.directory_state;
CREATE POLICY directory_state_tenant_isolation ON identity.directory_state
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

-- A missing row is version 1 for every tenant. The first directory write
-- materializes version 2 under the caller's tenant policy.

CREATE OR REPLACE FUNCTION identity.bump_directory_state(p_tenant_id BIGINT)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF p_tenant_id IS NULL OR p_tenant_id <= 0 THEN
        RETURN;
    END IF;
    INSERT INTO identity.directory_state (tenant_id, version, updated_at)
    VALUES (p_tenant_id, 2, now())
    ON CONFLICT (tenant_id) DO UPDATE
        SET version = identity.directory_state.version + 1,
            updated_at = now();
    PERFORM pg_notify('urmail_client_events', p_tenant_id::text || ':0:directory');
END;
$$;

CREATE OR REPLACE FUNCTION identity.trg_directory_direct_bump()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM identity.bump_directory_state(OLD.tenant_id);
        RETURN OLD;
    END IF;
    PERFORM identity.bump_directory_state(NEW.tenant_id);
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION identity.trg_department_members_directory_bump()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_tenant_id BIGINT;
    v_dept_id   BIGINT;
BEGIN
    v_dept_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.department_id ELSE NEW.department_id END;
    SELECT tenant_id INTO v_tenant_id FROM identity.departments WHERE id = v_dept_id;
    PERFORM identity.bump_directory_state(v_tenant_id);
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION identity.trg_group_members_directory_bump()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_tenant_id BIGINT;
    v_group_id  BIGINT;
BEGIN
    v_group_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.group_id ELSE NEW.group_id END;
    SELECT tenant_id INTO v_tenant_id FROM identity.groups WHERE id = v_group_id;
    PERFORM identity.bump_directory_state(v_tenant_id);
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_identity_departments_dir_state ON identity.departments;
CREATE TRIGGER trg_identity_departments_dir_state
    AFTER INSERT OR UPDATE OR DELETE ON identity.departments
    FOR EACH ROW EXECUTE FUNCTION identity.trg_directory_direct_bump();

DROP TRIGGER IF EXISTS trg_identity_groups_dir_state ON identity.groups;
CREATE TRIGGER trg_identity_groups_dir_state
    AFTER INSERT OR UPDATE OR DELETE ON identity.groups
    FOR EACH ROW EXECUTE FUNCTION identity.trg_directory_direct_bump();

DROP TRIGGER IF EXISTS trg_identity_department_members_dir_state ON identity.department_members;
CREATE TRIGGER trg_identity_department_members_dir_state
    AFTER INSERT OR UPDATE OR DELETE ON identity.department_members
    FOR EACH ROW EXECUTE FUNCTION identity.trg_department_members_directory_bump();

DROP TRIGGER IF EXISTS trg_identity_group_members_dir_state ON identity.group_members;
CREATE TRIGGER trg_identity_group_members_dir_state
    AFTER INSERT OR UPDATE OR DELETE ON identity.group_members
    FOR EACH ROW EXECUTE FUNCTION identity.trg_group_members_directory_bump();

DO $$
DECLARE
    role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['urmail_app', 'urmail_platform', 'urmail_svc_identity']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON identity.directory_state TO %I', role_name);
        END IF;
    END LOOP;
END $$;
