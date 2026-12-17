-- The original delivery and key identify one operator action across retries.
ALTER TABLE integration.webhook_deliveries
    ADD COLUMN replay_of bigint,
    ADD COLUMN replay_key text;
CREATE UNIQUE INDEX webhook_replay_once ON integration.webhook_deliveries
    (tenant_id, replay_key) WHERE replay_key IS NOT NULL;
