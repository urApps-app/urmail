-- X-3745258a77: urmail_bind_domain_dns_credential (migration 0179) activated
-- pending_dns domains (status='active', verified_at=now()) whenever a DNS
-- provider credential was saved with auto_verify=true. A provider zone lookup
-- is NOT ownership proof: the provider may return the target zone name even
-- when the caller does not control the domain's nameservers, so a tenant
-- could claim an arbitrary pending domain without publishing the DNS TXT
-- verification token, pulling it into the platform Postfix/DKIM snapshots.
--
-- Keep credential binding (pre-provisioning) but drop the activation branch:
-- only the DNS TXT ownership challenge (VerifyDomainChallenge) may activate a
-- pending_dns domain.
CREATE OR REPLACE FUNCTION urmail_bind_domain_dns_credential(
    p_tenant bigint,
    p_domain bigint,
    p_provider text,
    p_zone text,
    p_zone_id text,
    p_secret text,
    p_platform_cred_id bigint,
    p_auto_verify boolean
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    uid bigint := nullif(current_setting('urmail.user_id', true), '')::bigint;
    has_perm boolean := false;
    in_scope boolean := false;
    d_row domains%ROWTYPE;
    resolved_secret text := p_secret;
    resolved_provider text := p_provider;
    cid bigint;
BEGIN
    IF p_tenant IS DISTINCT FROM nullif(current_setting('urmail.tenant_id', true), '')::bigint OR uid IS NULL THEN
        RAISE EXCEPTION 'DNS_AUTHORIZATION_REQUIRED' USING ERRCODE = '42501';
    END IF;
    has_perm := public.urmail_admin_has_permission(uid, 'domains:write')
        OR EXISTS (SELECT 1 FROM user_tenant_roles WHERE tenant_id = p_tenant AND user_id = uid AND role IN ('owner', 'admin'));
    IF NOT has_perm THEN
        RAISE EXCEPTION 'DNS_AUTHORIZATION_REQUIRED' USING ERRCODE = '42501';
    END IF;
    in_scope := NOT EXISTS (SELECT 1 FROM identity.admin_profiles ap WHERE ap.user_id = uid AND ap.domain_scope = 'selected')
        OR EXISTS (SELECT 1 FROM identity.admin_domain_scopes ads WHERE ads.user_id = uid AND ads.domain_id = p_domain);
    IF NOT in_scope THEN
        RAISE EXCEPTION 'DNS_AUTHORIZATION_REQUIRED' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO d_row FROM domains WHERE tenant_id = p_tenant AND id = p_domain FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'DOMAIN_NOT_FOUND' USING ERRCODE = '23514';
    END IF;
    IF d_row.status = 'disabled' THEN
        RAISE EXCEPTION 'DNS_DOMAIN_DISABLED' USING ERRCODE = '23514';
    END IF;
    IF d_row.status = 'pending_dns' AND NOT p_auto_verify THEN
        RAISE EXCEPTION 'DNS_AUTHORIZATION_REQUIRED' USING ERRCODE = '42501';
    END IF;
    IF p_zone = '' OR p_zone_id = '' OR (d_row.fqdn <> p_zone AND right(d_row.fqdn, length(p_zone) + 1) <> '.' || p_zone) THEN
        RAISE EXCEPTION 'DNS_ZONE_MISMATCH' USING ERRCODE = '23514';
    END IF;

    IF p_platform_cred_id IS NOT NULL THEN
        SELECT provider, encrypted_secret INTO resolved_provider, resolved_secret
        FROM platform_dns_credentials
        WHERE tenant_id = p_tenant AND id = p_platform_cred_id AND enabled;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'DNS_CREDENTIAL_UNAVAILABLE' USING ERRCODE = '23514';
        END IF;
    END IF;

    IF resolved_secret NOT LIKE 'enc:v1:%' THEN
        RAISE EXCEPTION 'DNS_CREDENTIAL_INVALID' USING ERRCODE = '23514';
    END IF;

    -- SECURITY (X-3745258a77): a pending_dns domain is NOT activated here.
    -- auto_verify only pre-provisions the credential; ownership still
    -- requires the DNS TXT verification challenge. Only already-verified
    -- delegated domains refresh their DNS setup mode.
    IF d_row.status <> 'pending_dns' AND d_row.mode = 'delegated' THEN
        UPDATE domains
        SET dns_setup_mode = 'provider',
            updated_at = now()
        WHERE tenant_id = p_tenant AND id = p_domain;
    END IF;

    PERFORM pg_advisory_xact_lock(51, hashtext(p_domain::text));
    INSERT INTO dns_credentials (tenant_id, domain_id, provider, zone_name, zone_id, encrypted_secret, platform_credential_id)
    VALUES (p_tenant, p_domain, resolved_provider, p_zone, p_zone_id, resolved_secret, p_platform_cred_id)
    ON CONFLICT (tenant_id, domain_id) DO UPDATE
        SET provider = EXCLUDED.provider,
            zone_name = EXCLUDED.zone_name,
            zone_id = EXCLUDED.zone_id,
            encrypted_secret = EXCLUDED.encrypted_secret,
            platform_credential_id = EXCLUDED.platform_credential_id,
            version = dns_credentials.version + 1,
            enabled = true,
            revoked_at = NULL,
            verified_at = now(),
            updated_at = now()
    RETURNING id INTO cid;

    UPDATE dns_change_plans
    SET status = CASE WHEN status = 'draft' THEN 'canceled' ELSE 'uncertain' END,
        fence = fence + 1,
        lease_owner = NULL,
        lease_until = NULL,
        last_error_code = 'DNS_CREDENTIAL_CHANGED',
        updated_at = now()
    WHERE tenant_id = p_tenant AND domain_id = p_domain AND status IN ('draft', 'confirmed', 'applying', 'rollback_pending');

    RETURN cid;
END $$;
ALTER FUNCTION urmail_bind_domain_dns_credential(bigint, bigint, text, text, text, text, bigint, boolean) OWNER TO urmail_platform;
REVOKE ALL ON FUNCTION urmail_bind_domain_dns_credential(bigint, bigint, text, text, text, text, bigint, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION urmail_bind_domain_dns_credential(bigint, bigint, text, text, text, text, bigint, boolean) TO urmail_app;