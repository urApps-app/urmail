-- name: ListWorkspaceChangeLogAfter :many
SELECT id, tenant_id, resource_type, resource_id, owner_mailbox_id, scope_type, scope_id, version, op, created_at
FROM workspace.change_log
WHERE tenant_id = $1
  AND id > $2
ORDER BY id ASC
LIMIT $3;

-- name: GetDirectoryStateVersion :one
SELECT version
FROM identity.directory_state
WHERE tenant_id = $1;

-- name: ListMailboxChangesAfter :many
SELECT id, tenant_id, mailbox_id, resource_type, resource_id, version, deleted, trashed, created_at
FROM public.mailbox_changes
WHERE tenant_id = $1
  AND mailbox_id = $2
  AND id > $3
ORDER BY id ASC
LIMIT $4;

-- name: GetMinMailboxChangeID :one
SELECT COALESCE(MIN(id), 0)::bigint AS min_id
FROM public.mailbox_changes
WHERE tenant_id = $1
  AND mailbox_id = $2;
