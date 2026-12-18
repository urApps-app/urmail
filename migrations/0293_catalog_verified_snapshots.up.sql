-- JSONB loses the exact bytes covered by a detached Ed25519 signature.
-- Retain the JSONB projection for old consumers during rolling upgrades.
ALTER TABLE integration.catalog_sources
    ADD COLUMN signed_index bytea,
    ADD COLUMN index_signature text,
    ADD CONSTRAINT signed_index_pair CHECK ((signed_index IS NULL) = (index_signature IS NULL));

-- Removing and recreating a source must not silently transfer its subscribers.
-- Source IDs are never reused, even when the original source is removed.
ALTER TABLE integration.plugins ADD COLUMN catalog_source_id bigint;

-- Keep security revocations effective for retained local rollback packages.
ALTER TABLE integration.plugin_packages ADD COLUMN catalog_status text;
