-- F-b4e4016933: identity.oauth_clients and identity.oauth_authorization_codes
-- (migration 0171) carry tenant_id but had no row-level security, while
-- urmail_app holds full DML on both tables (granted by migration 0174), so a
-- tenant administrator could reach another tenant's OAuth clients and
-- authorization codes.
--
-- Tenant sessions may READ globally-shared (tenant_id IS NULL) clients but may
-- only write rows of their own tenant. Platform-wide administration keeps
-- running under urmail_platform (BYPASSRLS).
--
-- NOTE for later migrations: both tables are now under FORCE ROW LEVEL
-- SECURITY; query them as urmail_platform (SET ROLE, cf. migration 0188) when
-- no urmail.tenant_id GUC is set.
ALTER TABLE identity.oauth_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.oauth_clients FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS oauth_clients_tenant_select ON identity.oauth_clients;
CREATE POLICY oauth_clients_tenant_select ON identity.oauth_clients
    FOR SELECT
    USING (
        NULLIF(current_setting('urmail.tenant_id', true), '') IS NULL
        OR tenant_id IS NULL
        OR tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint
    );

DROP POLICY IF EXISTS oauth_clients_tenant_insert ON identity.oauth_clients;
CREATE POLICY oauth_clients_tenant_insert ON identity.oauth_clients
    FOR INSERT
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

DROP POLICY IF EXISTS oauth_clients_tenant_update ON identity.oauth_clients;
CREATE POLICY oauth_clients_tenant_update ON identity.oauth_clients
    FOR UPDATE
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

DROP POLICY IF EXISTS oauth_clients_tenant_delete ON identity.oauth_clients;
CREATE POLICY oauth_clients_tenant_delete ON identity.oauth_clients
    FOR DELETE
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

ALTER TABLE identity.oauth_authorization_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.oauth_authorization_codes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS oauth_authorization_codes_tenant ON identity.oauth_authorization_codes;
CREATE POLICY oauth_authorization_codes_tenant ON identity.oauth_authorization_codes
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);