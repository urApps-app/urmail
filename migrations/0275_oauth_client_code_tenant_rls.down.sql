-- Remove the tenant row-level security added by 0275 (F-b4e4016933).
DROP POLICY IF EXISTS oauth_clients_tenant_select ON identity.oauth_clients;
DROP POLICY IF EXISTS oauth_clients_tenant_insert ON identity.oauth_clients;
DROP POLICY IF EXISTS oauth_clients_tenant_update ON identity.oauth_clients;
DROP POLICY IF EXISTS oauth_clients_tenant_delete ON identity.oauth_clients;
ALTER TABLE identity.oauth_clients NO FORCE ROW LEVEL SECURITY;
ALTER TABLE identity.oauth_clients DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS oauth_authorization_codes_tenant ON identity.oauth_authorization_codes;
ALTER TABLE identity.oauth_authorization_codes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE identity.oauth_authorization_codes DISABLE ROW LEVEL SECURITY;