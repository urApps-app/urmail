-- Only expose alert facts attached to a visible in-app notice. The application
-- role cannot read operational_alerts and must not gain access to other keys.
CREATE VIEW public.onboarding_notice_events WITH (security_barrier=true) AS
WITH verified AS (
    SELECT n.id, n.tenant_id, n.user_id, t.domain_id, n.created_at, a.alert_key, a.first_seen_at,
           a.state, n.params->>'episode' AS episode,
           coalesce(n.params->>'domain', d.fqdn) AS domain
    FROM public.notification_outbox n
    JOIN public.operational_alerts a ON a.tenant_id=n.tenant_id AND a.kind=n.kind
        AND a.alert_key='onboarding:' || split_part(n.dedupe_key, ':', 2)
    JOIN public.onboarding_tasks t ON t.tenant_id=n.tenant_id AND a.alert_key='onboarding:' || t.id
    LEFT JOIN public.domains d ON d.tenant_id=t.tenant_id AND d.id=t.domain_id
    WHERE n.tenant_id=nullif(current_setting('urmail.tenant_id',true),'')::bigint
      AND (n.user_id IS NULL OR n.user_id=nullif(current_setting('urmail.user_id',true),'')::bigint)
      AND n.kind='onboarding_requires_review' AND n.message_key='notification.onboarding_requires_review'
      AND n.channel='in_app' AND n.state='delivered'
      AND n.dedupe_key=a.alert_key || ':' || coalesce((n.params->>'episode') || ':', '') ||
          to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD-HH24')
      AND (n.params='{"workflow":"onboarding"}'::jsonb OR (
          n.params->>'workflow'='onboarding' AND n.params->>'alert_key'=a.alert_key
          AND n.params->>'task_id'=t.id::text
          AND (n.params->>'domain') IS NOT DISTINCT FROM d.fqdn
          AND n.params->>'episode' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{6}Z$'
      ))
), series AS (
    -- Legacy keys were hourly. A missing hour or a known reopening breaks
    -- continuity. New explicit episode identifiers can span delivery gaps.
    SELECT v.*, date_trunc('hour', v.created_at AT TIME ZONE 'UTC') -
        row_number() OVER (PARTITION BY v.tenant_id, v.user_id, v.alert_key, v.episode,
                            v.created_at < v.first_seen_at ORDER BY v.created_at, v.id)
        * interval '1 hour' AS run
    FROM verified v
)
SELECT s.id, s.tenant_id, s.domain_id, s.alert_key, s.domain,
       coalesce(s.episode, to_char(min(s.created_at) OVER (
           PARTITION BY s.tenant_id, s.user_id, s.alert_key, s.episode, s.run,
                        s.created_at < s.first_seen_at
       ) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) AS episode,
       CASE WHEN s.created_at < s.first_seen_at THEN 'resolved' ELSE s.state END AS alert_state
FROM series s;
ALTER VIEW public.onboarding_notice_events OWNER TO urmail_platform;
REVOKE ALL ON public.onboarding_notice_events FROM PUBLIC,urmail_app,urmail_dovecot;
GRANT SELECT ON public.onboarding_notice_events TO urmail_app;
