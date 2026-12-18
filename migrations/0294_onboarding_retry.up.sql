ALTER TABLE onboarding_tasks
    ADD COLUMN superseded_by_task_id bigint REFERENCES onboarding_tasks(id) ON DELETE SET NULL,
    ADD COLUMN previous_error_code text;

CREATE INDEX onboarding_domain_history_idx ON onboarding_tasks (tenant_id, domain_id, id DESC);

-- A retry must refer to the domain and outstanding work the operator reviewed.
-- Exclude lease renewals, which do not change the step or fence.
CREATE FUNCTION urmail_onboarding_version(p_tenant bigint, p_domain bigint) RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
    SELECT encode(sha256(convert_to(jsonb_build_array(
        d.tenant_id, d.id, d.status, d.provisioning_state, extract(epoch FROM d.updated_at),
        (SELECT jsonb_agg(jsonb_build_array(t.id, t.fence, t.status, t.step, t.last_error_code,
                                          extract(epoch FROM t.updated_at)) ORDER BY t.id)
         FROM onboarding_tasks t
         WHERE t.tenant_id = p_tenant AND t.domain_id = p_domain
           AND (t.status IN ('pending', 'running', 'blocked')
                OR (t.status = 'failed' AND t.last_error_code IS DISTINCT FROM 'SUPERSEDED_BY_EXPLICIT_RETRY')))
    )::text, 'UTF8')), 'hex')
    FROM domains d WHERE d.tenant_id = p_tenant AND d.id = p_domain;
$$;
ALTER FUNCTION urmail_onboarding_version(bigint, bigint) OWNER TO urmail_platform;
REVOKE ALL ON FUNCTION urmail_onboarding_version(bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION urmail_onboarding_version(bigint, bigint) TO urmail_app;

DROP FUNCTION urmail_request_onboarding(bigint, bigint, text);
CREATE FUNCTION urmail_request_onboarding(p_tenant bigint, p_domain bigint, p_intent text, p_version text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    current_state text;
    successor_id bigint;
BEGIN
    SELECT provisioning_state INTO current_state FROM domains
    WHERE tenant_id = p_tenant AND id = p_domain AND status = 'active' FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ONBOARDING_RETRY_INVALID' USING ERRCODE = '23514';
    END IF;
    PERFORM urmail_dns_actor(p_tenant, p_domain);

    -- A worker finishing protocol checks may already hold a task lock and
    -- need the domain lock. Reject this snapshot instead of waiting on it.
    PERFORM id FROM onboarding_tasks
    WHERE tenant_id = p_tenant AND domain_id = p_domain
      AND (status IN ('pending', 'running', 'blocked')
           OR (status = 'failed' AND last_error_code IS DISTINCT FROM 'SUPERSEDED_BY_EXPLICIT_RETRY'))
    FOR UPDATE NOWAIT;
    IF p_intent IS DISTINCT FROM (CASE WHEN current_state = 'ready' THEN 'reconfigure' ELSE 'retry' END)
       OR p_version IS DISTINCT FROM urmail_onboarding_version(p_tenant, p_domain) THEN
        RAISE EXCEPTION 'ONBOARDING_RETRY_STALE' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
        SELECT 1 FROM onboarding_tasks
        WHERE tenant_id = p_tenant AND domain_id = p_domain AND status = 'blocked'
          AND (coalesce(last_error_code, '') || coalesce(last_error, '')) LIKE '%RESTORE_RECONCILIATION_REQUIRED%'
    ) AND NOT EXISTS (
        SELECT 1 FROM dns_change_plans
        WHERE tenant_id = p_tenant AND domain_id = p_domain AND status = 'completed'
          AND updated_at > (SELECT max(updated_at) FROM onboarding_tasks WHERE tenant_id = p_tenant AND domain_id = p_domain AND status = 'blocked')
    ) THEN
        RAISE EXCEPTION 'RESTORE_DNS_RECONCILIATION_REQUIRED' USING ERRCODE = '23514';
    END IF;
    INSERT INTO onboarding_tasks (tenant_id, domain_id, status, step, max_attempts)
    VALUES (p_tenant, p_domain, 'pending', 'bootstrap_config', 12)
    RETURNING id INTO successor_id;

    UPDATE onboarding_tasks
    SET status = 'failed', fence = fence + 1, leased_until = NULL, leased_by = NULL,
        superseded_by_task_id = successor_id, previous_error_code = last_error_code,
        last_error_code = 'SUPERSEDED_BY_EXPLICIT_RETRY', updated_at = now()
    WHERE tenant_id = p_tenant AND domain_id = p_domain AND id <> successor_id
      AND (status IN ('pending', 'running', 'blocked')
           OR (status = 'failed' AND last_error_code IS DISTINCT FROM 'SUPERSEDED_BY_EXPLICIT_RETRY'));
    UPDATE domains SET provisioning_state = 'pending', updated_at = now()
    WHERE tenant_id = p_tenant AND id = p_domain;
EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'ONBOARDING_RETRY_STALE' USING ERRCODE = '23514';
END $$;
ALTER FUNCTION urmail_request_onboarding(bigint, bigint, text, text) OWNER TO urmail_platform;
REVOKE ALL ON FUNCTION urmail_request_onboarding(bigint, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION urmail_request_onboarding(bigint, bigint, text, text) TO urmail_app;
