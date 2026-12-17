-- A reviewed delete is valid for a single outbox version and recovery epoch.
-- Inbound observations are scoped independently to the source.
ALTER TABLE workspace.sync_outbox ADD COLUMN approved_delete_gen bigint,
    ADD COLUMN approved_delete_epoch bigint,
    ADD COLUMN approved_delete_etag text, ADD COLUMN approved_delete_path text;
ALTER TABLE workspace.dav_sources ADD COLUMN pending_remote_deletes bigint[],
    ADD COLUMN remote_delete_approval text, ADD COLUMN remote_delete_observation bigint NOT NULL DEFAULT 0;
UPDATE workspace.dav_sources SET stats=stats-'confirm_mass_delete'
 WHERE stats ? 'confirm_mass_delete';
