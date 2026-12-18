-- name: PlatformImportContactGroup :one
SELECT g.addressbook_id FROM mailbox_contact_groups g
JOIN mailbox_addressbooks b ON b.id=g.addressbook_id AND b.tenant_id=g.tenant_id AND b.mailbox_id=g.mailbox_id
WHERE g.tenant_id=$1 AND g.mailbox_id=$2 AND g.id=$3 AND g.deleted_at IS NULL AND b.deleted_at IS NULL FOR SHARE;

-- name: PlatformImportCalendar :one
SELECT id FROM mailbox_calendars
WHERE tenant_id=$1 AND mailbox_id=$2 AND deleted_at IS NULL
AND (id=sqlc.arg(target_id)::bigint OR (sqlc.arg(target_id)::bigint=0 AND lower(name)=lower(sqlc.arg(default_name)::text)))
ORDER BY id LIMIT 1 FOR SHARE;

-- name: PlatformImportSource :one
SELECT direction FROM workspace.dav_sources
WHERE tenant_id=$1 AND mailbox_id=$2 AND kind=$3 AND collection_id=$4 AND revoked_at IS NULL FOR SHARE;

-- name: PlatformImportEventExists :one
SELECT EXISTS(SELECT 1 FROM mailbox_events WHERE tenant_id=$1 AND mailbox_id=$2 AND calendar_id=$3 AND uid=$4 AND deleted_at IS NULL);

-- name: PlatformWorkspaceScopeOptions :many
SELECT 'department'::text AS kind,d.id,d.name FROM identity.departments d JOIN identity.department_members m ON d.id=m.department_id WHERE d.tenant_id=$1 AND m.mailbox_id=$2
UNION ALL SELECT 'group'::text,g.id,g.name FROM identity.groups g JOIN identity.group_members m ON g.id=m.group_id WHERE g.tenant_id=$1 AND m.mailbox_id=$2 ORDER BY kind,name,id;

-- name: PlatformWorkspaceVisibleSpaces :many
SELECT t.* FROM workspace.note_spaces t
WHERE t.tenant_id=sqlc.arg(tenant_id) AND CASE t.visibility
        WHEN 'personal' THEN t.owner_mailbox_id = sqlc.arg(viewer)::bigint
        WHEN 'team' THEN EXISTS (SELECT 1 FROM public.mailboxes WHERE tenant_id=sqlc.arg(tenant_id) AND id=sqlc.arg(viewer) AND status='active')
        WHEN 'department' THEN t.scope_id IN (
            SELECT d.id FROM identity.departments d JOIN identity.department_members m ON d.id=m.department_id
            WHERE d.tenant_id=sqlc.arg(tenant_id) AND m.mailbox_id=sqlc.arg(viewer))
        WHEN 'group' THEN t.scope_id IN (
            SELECT g.id FROM identity.groups g JOIN identity.group_members m ON g.id=m.group_id
            WHERE g.tenant_id=sqlc.arg(tenant_id) AND m.mailbox_id=sqlc.arg(viewer))
        ELSE false
    END
ORDER BY t.id;

-- name: PlatformWorkspaceRecentNotes :many
SELECT sqlc.embed(n), t.name AS space_name
FROM workspace.notes n
JOIN workspace.note_spaces t ON n.tenant_id=t.tenant_id AND n.space_id=t.id
WHERE n.tenant_id=sqlc.arg(tenant_id) AND CASE t.visibility
        WHEN 'personal' THEN t.owner_mailbox_id = sqlc.arg(viewer)::bigint
        WHEN 'team' THEN EXISTS (SELECT 1 FROM public.mailboxes WHERE tenant_id=sqlc.arg(tenant_id) AND id=sqlc.arg(viewer) AND status='active')
        WHEN 'department' THEN t.scope_id IN (
            SELECT d.id FROM identity.departments d JOIN identity.department_members m ON d.id=m.department_id
            WHERE d.tenant_id=sqlc.arg(tenant_id) AND m.mailbox_id=sqlc.arg(viewer))
        WHEN 'group' THEN t.scope_id IN (
            SELECT g.id FROM identity.groups g JOIN identity.group_members m ON g.id=m.group_id
            WHERE g.tenant_id=sqlc.arg(tenant_id) AND m.mailbox_id=sqlc.arg(viewer))
        ELSE false
    END
ORDER BY n.updated_at DESC, n.id DESC LIMIT sqlc.arg(max_rows)::int;

-- name: PlatformWorkspaceVisibleTasks :many
SELECT t.* FROM workspace.tasks t
WHERE t.tenant_id=sqlc.arg(tenant_id)
    AND (sqlc.arg(task_status)::text='' OR t.status=sqlc.arg(task_status))
    AND (sqlc.arg(scope_kind)::text='' OR t.scope_type=sqlc.arg(scope_kind))
    AND (sqlc.narg(scope_id)::bigint IS NULL OR t.scope_id=sqlc.narg(scope_id))
    AND (sqlc.narg(assignee)::bigint IS NULL OR t.assignee_mailbox_id=sqlc.narg(assignee))
    AND CASE t.scope_type
        WHEN 'personal' THEN t.creator_mailbox_id = sqlc.arg(viewer)::bigint
        WHEN 'team' THEN EXISTS (SELECT 1 FROM public.mailboxes WHERE tenant_id=sqlc.arg(tenant_id) AND id=sqlc.arg(viewer) AND status='active')
        WHEN 'department' THEN t.scope_id IN (
            SELECT d.id FROM identity.departments d JOIN identity.department_members m ON d.id=m.department_id
            WHERE d.tenant_id=sqlc.arg(tenant_id) AND m.mailbox_id=sqlc.arg(viewer))
        WHEN 'group' THEN t.scope_id IN (
            SELECT g.id FROM identity.groups g JOIN identity.group_members m ON g.id=m.group_id
            WHERE g.tenant_id=sqlc.arg(tenant_id) AND m.mailbox_id=sqlc.arg(viewer))
        ELSE false
    END
ORDER BY t.position, t.id;

-- name: PlatformWorkspaceTaskSummary :many
WITH deadlines AS (
    SELECT t.id,t.position,t.priority,t.updated_at,
        CASE WHEN t.due_date IS NOT NULL THEN
            CASE WHEN t.due_date < (now() AT TIME ZONE t.due_timezone)::date THEN 0
                 WHEN t.due_date = (now() AT TIME ZONE t.due_timezone)::date THEN 1 ELSE 2 END
        WHEN t.due_at < sqlc.arg(day_start)::text::timestamptz THEN 0
        WHEN t.due_at < sqlc.arg(day_end)::text::timestamptz THEN 1 ELSE 2 END AS bucket
    FROM workspace.tasks t
    WHERE t.tenant_id=sqlc.arg(tenant_id) AND t.status NOT IN ('done','archived') AND CASE t.scope_type
        WHEN 'personal' THEN t.creator_mailbox_id = sqlc.arg(viewer)::bigint
        WHEN 'team' THEN EXISTS (SELECT 1 FROM public.mailboxes WHERE tenant_id=sqlc.arg(tenant_id) AND id=sqlc.arg(viewer) AND status='active')
        WHEN 'department' THEN t.scope_id IN (
            SELECT d.id FROM identity.departments d JOIN identity.department_members m ON d.id=m.department_id
            WHERE d.tenant_id=sqlc.arg(tenant_id) AND m.mailbox_id=sqlc.arg(viewer))
        WHEN 'group' THEN t.scope_id IN (
            SELECT g.id FROM identity.groups g JOIN identity.group_members m ON g.id=m.group_id
            WHERE g.tenant_id=sqlc.arg(tenant_id) AND m.mailbox_id=sqlc.arg(viewer))
        ELSE false
    END
), visible AS (
    SELECT d.*,count(*) OVER () AS total,
        count(*) FILTER (WHERE d.bucket=0) OVER () AS overdue
    FROM deadlines d
), ranked AS (
    SELECT v.id,v.total,v.overdue,row_number() OVER (
        ORDER BY v.bucket,
        CASE v.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
        v.updated_at DESC,v.position,v.id
    ) AS rank FROM visible v
)
SELECT sqlc.embed(t), r.total::bigint AS total,r.overdue::bigint AS overdue,(r.overdue>0)::boolean AS past
FROM ranked r JOIN workspace.tasks t ON t.id=r.id AND t.tenant_id=sqlc.arg(tenant_id)
WHERE r.rank<=6 ORDER BY r.rank;
