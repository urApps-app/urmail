-- Revert M0-B2 workspace.change_log, triggers, and workspace.tasks.version.

DROP TRIGGER IF EXISTS trg_workspace_notifications_change_log ON workspace.notifications;
DROP FUNCTION IF EXISTS workspace.trg_notifications_change_log();

DROP TRIGGER IF EXISTS trg_workspace_note_comments_change_log ON workspace.note_comments;
DROP FUNCTION IF EXISTS workspace.trg_note_comments_change_log();

DROP TRIGGER IF EXISTS trg_workspace_notes_change_log ON workspace.notes;
DROP FUNCTION IF EXISTS workspace.trg_notes_change_log();

DROP TRIGGER IF EXISTS trg_workspace_note_spaces_change_log ON workspace.note_spaces;
DROP FUNCTION IF EXISTS workspace.trg_note_spaces_change_log();

DROP TRIGGER IF EXISTS trg_workspace_tasks_change_log ON workspace.tasks;
DROP FUNCTION IF EXISTS workspace.trg_tasks_change_log();

DROP POLICY IF EXISTS workspace_change_log_tenant_isolation ON workspace.change_log;
DROP TABLE IF EXISTS workspace.change_log;

ALTER TABLE workspace.tasks
    DROP COLUMN IF EXISTS version;
