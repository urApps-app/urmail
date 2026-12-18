DROP TRIGGER guard_task_date ON workspace.tasks;
DROP FUNCTION workspace.guard_task_date();
ALTER TABLE workspace.tasks DROP CONSTRAINT tasks_date_pair, DROP COLUMN due_timezone, DROP COLUMN due_date;
DROP TABLE workspace.notification_read_receipts;
