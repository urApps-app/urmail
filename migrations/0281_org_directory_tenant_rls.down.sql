-- Remove the organization directory tenant row-level security added by 0281
-- (F-d6297cebd6).
DROP POLICY IF EXISTS departments_tenant ON identity.departments;
ALTER TABLE identity.departments NO FORCE ROW LEVEL SECURITY;
ALTER TABLE identity.departments DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS groups_tenant ON identity.groups;
ALTER TABLE identity.groups NO FORCE ROW LEVEL SECURITY;
ALTER TABLE identity.groups DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS department_members_tenant ON identity.department_members;
ALTER TABLE identity.department_members NO FORCE ROW LEVEL SECURITY;
ALTER TABLE identity.department_members DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS group_members_tenant ON identity.group_members;
ALTER TABLE identity.group_members NO FORCE ROW LEVEL SECURITY;
ALTER TABLE identity.group_members DISABLE ROW LEVEL SECURITY;