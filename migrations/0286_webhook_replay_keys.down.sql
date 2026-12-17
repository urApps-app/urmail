DROP INDEX integration.webhook_replay_once;
ALTER TABLE integration.webhook_deliveries DROP COLUMN replay_key, DROP COLUMN replay_of;
