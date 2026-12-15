-- 0273_declarative_personal_apps.down.sql

DROP TABLE IF EXISTS integration.declarative_policy;

DROP INDEX IF EXISTS integration.idx_integration_plugins_owner_mailbox;

ALTER TABLE integration.plugins
    DROP COLUMN IF EXISTS owner_mailbox_id;
