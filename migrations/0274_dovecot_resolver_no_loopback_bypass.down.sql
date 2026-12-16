-- Restore the migration 0161 resolver body, including the loopback
-- exemptions removed by 0274 (F-275f25f590).
CREATE OR REPLACE FUNCTION public.urmail_dovecot_password_hash(
  p_tenant bigint,
  p_mailbox bigint,
  p_main_hash text,
  p_mfa_enabled boolean,
  p_prefix text,
  p_remote_ip text
) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN ap.id IS NOT NULL THEN CASE
      WHEN p_remote_ip IN ('127.0.0.1', '::1') OR 'mail' = ANY(string_to_array(ap.scopes, ','))
      THEN ap.password_hash
    END
    WHEN NOT p_mfa_enabled OR p_remote_ip IN ('127.0.0.1', '::1') THEN p_main_hash
  END
  FROM (SELECT 1) AS input
  LEFT JOIN mailbox_app_passwords ap
    ON ap.tenant_id = p_tenant
   AND ap.mailbox_id = p_mailbox
   AND ap.prefix = p_prefix
   AND ap.revoked_at IS NULL
   AND (ap.expires_at IS NULL OR ap.expires_at > now());
$$;
ALTER FUNCTION public.urmail_dovecot_password_hash(bigint, bigint, text, boolean, text, text) OWNER TO urmail_platform;
REVOKE ALL ON FUNCTION public.urmail_dovecot_password_hash(bigint, bigint, text, boolean, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.urmail_dovecot_password_hash(bigint, bigint, text, boolean, text, text) TO urmail_app, urmail_dovecot;