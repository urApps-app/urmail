-- Restore the migration 0178 tenant-admin backfill removed by 0276
-- (F-6d97afeb5a), then drop the purge helper.
--
-- Note: the re-created profiles lose the identity.admin_profiles.mailbox_id
-- bindings added by migrations 0191/0195; run those migrations' backfill
-- logic again if the old state must be reproduced faithfully.
DROP FUNCTION IF EXISTS public.urmail_purge_backfilled_admin_profiles();

INSERT INTO identity.admin_profiles (user_id, role_preset, is_super_admin, permissions, domain_scope)
SELECT DISTINCT utr.user_id,
       'mail_admin',
       false,
       ARRAY[
           'domains:read', 'domains:write',
           'mailboxes:read', 'mailboxes:write',
           'aliases:read', 'aliases:write',
           'delivery:read',
           'notifications:read'
       ]::text[],
       'all'
FROM public.user_tenant_roles utr
JOIN public.users u ON u.id = utr.user_id
WHERE u.status = 'active'
  AND utr.role IN ('owner', 'admin')
  AND NOT EXISTS (
      SELECT 1 FROM identity.admin_profiles ap WHERE ap.user_id = utr.user_id
  )
ON CONFLICT (user_id) DO NOTHING;