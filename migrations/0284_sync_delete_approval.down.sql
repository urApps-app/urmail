ALTER TABLE workspace.sync_outbox DROP COLUMN approved_delete_gen,
    DROP COLUMN approved_delete_epoch, DROP COLUMN approved_delete_etag, DROP COLUMN approved_delete_path;
ALTER TABLE workspace.dav_sources DROP COLUMN pending_remote_deletes,
    DROP COLUMN remote_delete_approval, DROP COLUMN remote_delete_observation;
