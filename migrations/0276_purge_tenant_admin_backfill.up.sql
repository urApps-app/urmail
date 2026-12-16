-- F-6d97afeb5a: Migration 0178 backfilled every active owner/admin of ANY
-- tenant into a GLOBAL platform admin profile (role_preset='mail_admin',
-- domains/mailboxes/aliases write permissions, domain_scope='all'), promoting
-- tenant-scoped administrators to platform-wide console administrators whose
-- session is bound to the primary tenant.
--
-- Forward remediation: remove only the over-broad backfilled profiles.
-- Profiles are kept when they are backed by public.platform_admins, by
-- owner/admin membership in the primary (lowest-id active) tenant, or by an
-- explicit console action (created_by set, or a permission set that differs
-- from the exact 0178 backfill array). The purge is idempotent and exposed as
-- a function so deployments can re-run it after audits.
CREATE OR REPLACE FUNCTION public.urmail_purge_backfilled_admin_profiles()
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, identity AS $$
DECLARE
    primary_tenant bigint;
    removed bigint;
BEGIN
    SELECT t.id INTO primary_tenant
    FROM public.tenants t
    WHERE t.status = 'active'
    ORDER BY t.id ASC
    LIMIT 1;

    WITH doomed AS (
        SELECT ap.user_id
        FROM identity.admin_profiles ap
        WHERE ap.role_preset = 'mail_admin'
          AND ap.is_super_admin = false
          AND ap.domain_scope = 'all'
          AND ap.created_by IS NULL
          AND ap.permissions = ARRAY[
                'domains:read', 'domains:write',
                'mailboxes:read', 'mailboxes:write',
                'aliases:read', 'aliases:write',
                'delivery:read',
                'notifications:read'
              ]::text[]
          AND NOT EXISTS (
                SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = ap.user_id)
          AND NOT EXISTS (
                SELECT 1
                FROM public.user_tenant_roles r
                WHERE r.user_id = ap.user_id
                  AND r.tenant_id = primary_tenant
                  AND r.role IN ('owner', 'admin'))
    )
    DELETE FROM identity.admin_profiles ap
    USING doomed d
    WHERE ap.user_id = d.user_id;

    GET DIAGNOSTICS removed = ROW_COUNT;
    RETURN removed;
END
$$;
ALTER FUNCTION public.urmail_purge_backfilled_admin_profiles() OWNER TO urmail_platform;
REVOKE ALL ON FUNCTION public.urmail_purge_backfilled_admin_profiles() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.urmail_purge_backfilled_admin_profiles() TO urmail_platform;

SELECT public.urmail_purge_backfilled_admin_profiles();