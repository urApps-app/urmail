-- Revert M0-B1 mailbox.client_batch_idempotency table.

DROP POLICY IF EXISTS client_batch_idempotency_tenant_isolation ON mailbox.client_batch_idempotency;
DROP INDEX IF EXISTS mailbox.idx_client_batch_idempotency_expires;
DROP TABLE IF EXISTS mailbox.client_batch_idempotency;
