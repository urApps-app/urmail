ALTER TABLE integration.plugins DROP COLUMN catalog_source_id;
ALTER TABLE integration.catalog_sources DROP COLUMN index_signature, DROP COLUMN signed_index;
ALTER TABLE integration.plugin_packages DROP COLUMN catalog_status;
