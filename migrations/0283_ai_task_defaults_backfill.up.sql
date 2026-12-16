-- Backfill unassigned AI task defaults when exactly one enabled running plugin
-- declares support for that task type. Existing operator selections are never
-- overwritten, and ambiguous multi-provider setups remain explicit.
WITH declared AS (
    SELECT
        t.value->>'task_type' AS task_type,
        p.id AS app_id
    FROM integration.plugins p
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE
            WHEN jsonb_typeof(p.manifest->'providers'->'ai_tasks') = 'array'
                THEN p.manifest->'providers'->'ai_tasks'
            ELSE '[]'::jsonb
        END
    ) AS t(value)
    WHERE p.enabled = true
      AND (
          p.status = 'running'
          OR (p.status = 'pending_reapproval' AND p.active_version <> '' AND p.approved_by_operator)
      )
      AND (t.value->>'task_type') IN (
          'summary@1', 'translate@1', 'improve@1', 'draft@1', 'classify@1', 'risk@1'
      )
),
unambiguous AS (
    SELECT task_type, min(app_id) AS app_id
    FROM declared
    GROUP BY task_type
    HAVING count(DISTINCT app_id) = 1
)
INSERT INTO workspace.ai_task_defaults (task_type, app_id)
SELECT u.task_type, u.app_id
FROM unambiguous u
ON CONFLICT (task_type) DO NOTHING;
