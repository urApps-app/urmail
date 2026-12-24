-- Revert M0-B2 identity.directory_state table and triggers.

DROP TRIGGER IF EXISTS trg_identity_group_members_dir_state ON identity.group_members;
DROP TRIGGER IF EXISTS trg_identity_department_members_dir_state ON identity.department_members;
DROP TRIGGER IF EXISTS trg_identity_groups_dir_state ON identity.groups;
DROP TRIGGER IF EXISTS trg_identity_departments_dir_state ON identity.departments;

DROP FUNCTION IF EXISTS identity.trg_group_members_directory_bump();
DROP FUNCTION IF EXISTS identity.trg_department_members_directory_bump();
DROP FUNCTION IF EXISTS identity.trg_directory_direct_bump();
DROP FUNCTION IF EXISTS identity.bump_directory_state(BIGINT);

DROP POLICY IF EXISTS directory_state_tenant_isolation ON identity.directory_state;
DROP TABLE IF EXISTS identity.directory_state;
