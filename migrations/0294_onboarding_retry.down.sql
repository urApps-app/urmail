DROP FUNCTION urmail_request_onboarding(bigint, bigint, text, text);
DROP FUNCTION urmail_onboarding_version(bigint, bigint);
DROP INDEX onboarding_domain_history_idx;
ALTER TABLE onboarding_tasks DROP COLUMN superseded_by_task_id, DROP COLUMN previous_error_code;

CREATE OR REPLACE FUNCTION urmail_request_onboarding(p_tenant bigint, p_domain bigint, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
    PERFORM urmail_dns_actor(p_tenant, p_domain);
    IF NOT EXISTS (SELECT 1 FROM domains WHERE tenant_id = p_tenant AND id = p_domain AND status = 'active') THEN
        RAISE EXCEPTION 'ONBOARDING_RETRY_INVALID' USING ERRCODE = '23514';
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
    UPDATE onboarding_tasks
    SET status = 'failed', fence = fence + 1, leased_until = NULL, leased_by = NULL,
        last_error_code = 'SUPERSEDED_BY_EXPLICIT_RETRY', updated_at = now()
    WHERE tenant_id = p_tenant AND domain_id = p_domain AND status IN ('pending', 'running', 'failed', 'blocked');
    INSERT INTO onboarding_tasks (tenant_id, domain_id, status, step, max_attempts)
    VALUES (p_tenant, p_domain, 'pending', 'bootstrap_config', 12);
    UPDATE domains SET provisioning_state = 'pending' WHERE tenant_id = p_tenant AND id = p_domain;
END $$;
ALTER FUNCTION urmail_request_onboarding(bigint, bigint, text) OWNER TO urmail_platform;
REVOKE ALL ON FUNCTION urmail_request_onboarding(bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION urmail_request_onboarding(bigint, bigint, text) TO urmail_app;
