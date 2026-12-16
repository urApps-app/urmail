-- F-d6297cebd6: identity.departments, department_members, groups and
-- group_members (migration 0192) carry tenant_id but had no row-level
-- security while urmail_app holds full DML on them, and the org store's
-- by-id queries match rows without a tenant predicate, so one tenant's
-- administrator could read, rename, reparent, delete or re-member another
-- tenant's departments and groups.
--
-- Enable/force RLS: departments and groups are scoped by tenant_id;
-- membership rows inherit their parent row's tenant through the policy
-- subqueries (which are themselves subject to the parent tables' policies).
-- identity.directory_settings intentionally keeps a single global row (no
-- tenant dimension); its write authorization is enforced in the org service
-- layer (platform admin only).
--
-- NOTE for later migrations: all four tables are now under FORCE ROW LEVEL
-- SECURITY; query them as urmail_platform (SET ROLE, cf. migration 0188)
-- when no urmail.tenant_id GUC is set.
ALTER TABLE identity.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.departments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS departments_tenant ON identity.departments;
CREATE POLICY departments_tenant ON identity.departments
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

ALTER TABLE identity.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.groups FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS groups_tenant ON identity.groups;
CREATE POLICY groups_tenant ON identity.groups
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

ALTER TABLE identity.department_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.department_members FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS department_members_tenant ON identity.department_members;
CREATE POLICY department_members_tenant ON identity.department_members
    USING (EXISTS (
        SELECT 1 FROM identity.departments d
        WHERE d.id = department_id
          AND d.tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM identity.departments d
        WHERE d.id = department_id
          AND d.tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint
    ));

ALTER TABLE identity.group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.group_members FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS group_members_tenant ON identity.group_members;
CREATE POLICY group_members_tenant ON identity.group_members
    USING (EXISTS (
        SELECT 1 FROM identity.groups g
        WHERE g.id = group_id
          AND g.tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM identity.groups g
        WHERE g.id = group_id
          AND g.tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint
    ));