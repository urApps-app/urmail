-- M0-B1: Durable PostgreSQL idempotency ledger for POST /api/client/v1/sync/batch.
-- Replaces process-local memory map; enforces FORCE RLS on tenant_id.

CREATE TABLE IF NOT EXISTS mailbox.client_batch_idempotency (
    tenant_id          BIGINT NOT NULL,
    account_profile_id BIGINT NOT NULL,
    key_sha256         BYTEA NOT NULL,
    op_ids             TEXT[] NOT NULL DEFAULT '{}',
    status_code        INTEGER NOT NULL,
    response           JSONB NOT NULL,
    expires_at         TIMESTAMPTZ NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, account_profile_id, key_sha256)
);

CREATE INDEX IF NOT EXISTS idx_client_batch_idempotency_expires
    ON mailbox.client_batch_idempotency (expires_at);

ALTER TABLE mailbox.client_batch_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE mailbox.client_batch_idempotency FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS client_batch_idempotency_tenant_isolation ON mailbox.client_batch_idempotency;
CREATE POLICY client_batch_idempotency_tenant_isolation ON mailbox.client_batch_idempotency
    USING (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint)
    WITH CHECK (tenant_id = NULLIF(current_setting('urmail.tenant_id', true), '')::bigint);

DO $$
DECLARE
    role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['urmail_app', 'urmail_platform', 'urmail_svc_mailbox']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON mailbox.client_batch_idempotency TO %I', role_name);
        END IF;
    END LOOP;
END $$;
