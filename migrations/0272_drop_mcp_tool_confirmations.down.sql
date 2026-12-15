-- Restore integration.mcp_tool_confirmations (migrations 0245 + 0246).
CREATE TABLE integration.mcp_tool_confirmations (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    bigint NOT NULL DEFAULT 1,
    confirm_id   text   NOT NULL CHECK (confirm_id ~ '^mc_[a-f0-9]{24}$'),
    mailbox_id   bigint NOT NULL,
    plugin_id    text   NOT NULL REFERENCES integration.plugins(id) ON DELETE CASCADE,
    tool_id      text   NOT NULL CHECK (tool_id ~ '^[a-z][a-z0-9_]{0,39}$'),
    risk         text   NOT NULL CHECK (risk IN ('write', 'destructive')),
    args_sha256  text   NOT NULL CHECK (args_sha256 ~ '^[a-f0-9]{64}$'),
    args         jsonb  NOT NULL DEFAULT '{}'::jsonb,
    summary      text   NOT NULL DEFAULT '' CHECK (length(summary) <= 512),
    auth_type    text   NOT NULL DEFAULT '' CHECK (length(auth_type) <= 32),
    status       text   NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'executed', 'expired')),
    expires_at   timestamptz NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    decided_at   timestamptz,
    executed_at  timestamptz,
    UNIQUE (tenant_id, confirm_id)
);
CREATE INDEX mcp_tool_confirmations_mailbox ON integration.mcp_tool_confirmations (tenant_id, mailbox_id, status, expires_at);

ALTER TABLE integration.mcp_tool_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.mcp_tool_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON integration.mcp_tool_confirmations
    USING (tenant_id = nullif(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = nullif(current_setting('urmail.tenant_id', true), '')::bigint);

DO $$
DECLARE grantee text;
BEGIN
    FOREACH grantee IN ARRAY ARRAY['urmail_app', 'urmail_platform', 'urmail_svc_integration'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = grantee) THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON integration.mcp_tool_confirmations TO %I', grantee);
            EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE integration.mcp_tool_confirmations_id_seq TO %I', grantee);
        END IF;
    END LOOP;
END $$;
