-- name: ListTenantNotifications :many
-- Only onboarding notices need aggregation. Keep the bounded cursor scan for
-- other kinds, including live archive grant checks, on the ordinary page path.
WITH visible AS NOT MATERIALIZED (
    SELECT n.id,n.tenant_id,n.user_id,n.kind,n.read_at,n.params
    FROM notification_outbox n
    WHERE n.tenant_id=$1 AND (n.user_id IS NULL OR n.user_id=nullif(current_setting('urmail.user_id',true),'')::bigint)
), grouped AS (
    SELECT max(v.id)::bigint AS latest_id,count(*)::bigint AS occurrences,
           count(*) FILTER (WHERE v.read_at IS NULL)::bigint AS unread_count,
           coalesce(e.domain,'')::text AS domain,coalesce(e.alert_state,'')::text AS alert_state
    FROM visible v
    LEFT JOIN onboarding_notice_events e ON e.tenant_id=v.tenant_id AND e.id=v.id
    WHERE v.kind='onboarding_requires_review'
      AND (sqlc.narg(allowed_domains)::bigint[] IS NULL OR e.domain_id=ANY(sqlc.narg(allowed_domains)::bigint[]))
    GROUP BY v.tenant_id,v.user_id,e.alert_key,e.episode,e.domain,e.alert_state,
             CASE WHEN e.episode IS NULL OR sqlc.arg(history)::boolean THEN v.id END
), page AS (
    -- Apply the cursor only to each group's newest ID. Older members must not
    -- reappear on a later page. Raw history partitions by individual ID.
    SELECT g.latest_id,g.occurrences,g.unread_count,g.domain,g.alert_state
    FROM grouped g WHERE sqlc.arg(before_id)::bigint=0 OR g.latest_id<sqlc.arg(before_id)
    UNION ALL
    (SELECT v.id,1::bigint,(v.read_at IS NULL)::int::bigint,''::text,''::text
     FROM visible v WHERE v.kind<>'onboarding_requires_review'
       AND (sqlc.arg(before_id)::bigint=0 OR v.id<sqlc.arg(before_id))
       AND urmail_archive_notification_visible(v.tenant_id,nullif(current_setting('urmail.user_id',true),'')::bigint,v.kind,v.params)
     ORDER BY v.id DESC LIMIT 50)
    ORDER BY latest_id DESC LIMIT 50
)
SELECT n.id,n.kind,n.message_key,n.params,n.channel,n.state,n.created_at,n.read_at,
       p.occurrences,p.unread_count,p.domain,p.alert_state
FROM page p JOIN notification_outbox n ON n.id=p.latest_id AND n.tenant_id=$1
ORDER BY n.id DESC;
