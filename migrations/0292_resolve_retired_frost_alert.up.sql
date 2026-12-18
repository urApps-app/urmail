-- External themes were retired by 0220. Keep the original observation times.
UPDATE public.operational_alerts
SET state = 'resolved', resolved_at = statement_timestamp()
WHERE alert_key = 'theme_incompatible:frost'
  AND kind = 'theme_incompatible'
  AND tenant_id IS NULL
  AND state = 'firing' AND resolved_at IS NULL
  AND to_regclass('integration.themes') IS NULL
  AND to_regclass('integration.theme_packages') IS NULL
  AND to_regclass('integration.theme_assignments') IS NULL;
