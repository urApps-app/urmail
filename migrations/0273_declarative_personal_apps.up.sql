-- 0273_declarative_personal_apps.up.sql
-- 支持成员自建个人声明式应用（user.<mailbox_id>.<slug>）与实例级声明式安全治理策略。

ALTER TABLE integration.plugins
    ADD COLUMN IF NOT EXISTS owner_mailbox_id BIGINT;

CREATE INDEX IF NOT EXISTS idx_integration_plugins_owner_mailbox
    ON integration.plugins (owner_mailbox_id)
    WHERE owner_mailbox_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS integration.declarative_policy (
    id                  SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    personal_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
    personal_http_policy TEXT NOT NULL DEFAULT 'public_https'
        CHECK (personal_http_policy IN ('public_https', 'allowlist_only', 'disabled')),
    http_host_allowlist TEXT[] NOT NULL DEFAULT '{}',
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO integration.declarative_policy (id, personal_enabled, personal_http_policy, http_host_allowlist)
VALUES (1, TRUE, 'public_https', '{}')
ON CONFLICT (id) DO NOTHING;

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_platform') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON integration.declarative_policy TO urmail_platform;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'urmail_app') THEN
        GRANT SELECT ON integration.declarative_policy TO urmail_app;
    END IF;
END
$grants$;
