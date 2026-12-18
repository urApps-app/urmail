export type TaskStatus = "todo" | "in_progress" | "done" | "archived";

export type TaskPriority = "low" | "medium" | "high" | "urgent";

export type TaskScopeType = "personal" | "department" | "group" | "team";

export interface WorkspaceTask {
  can_change_scope?: boolean;
  id: number;
  tenant_id?: number;
  creator_mailbox_id?: number;
  creator_email?: string;
  assignee_mailbox_id?: number | null;
  assignee_email?: string | null;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  due_at?: string | null;
  due_date?: string;
  due_timezone?: string;
  position?: number;
  scope_type: TaskScopeType;
  scope_id?: number | null;
  source_folder?: string | null;
  source_message_uid?: number | null;
  source_subject?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskListParams {
  status?: TaskStatus;
  priority?: TaskPriority;
  scope_type?: TaskScopeType;
  assignee?: string;
  q?: string;
}

export interface TaskCreateInput {
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  due_at?: string | null;
  due_date?: string;
  due_timezone?: string;
  assignee_email?: string | null;
  assignee_mailbox_id?: number | null;
  scope_type?: TaskScopeType;
  scope_id?: number | null;
  source_folder?: string | null;
  source_message_uid?: number | null;
  source_subject?: string | null;
}

export interface TaskFromEmailInput {
  assignee_mailbox_id?: number;
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  due_at?: string | null;
  due_date?: string;
  due_timezone?: string;
  assignee_email?: string | null;
  scope_type?: TaskScopeType;
  scope_id?: number | null;
  source_folder?: string | null;
  source_message_uid?: number | null;
  source_subject: string;
}

export interface TaskUpdateInput {
  expected_updated_at?: string;
  clear_assignee?: boolean;
  clear_due_at?: boolean;
  title?: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  due_at?: string | null;
  due_date?: string;
  due_timezone?: string;
  position?: number;
  assignee_email?: string | null;
  assignee_mailbox_id?: number | null;
  scope_type?: TaskScopeType;
  scope_id?: number | null;
}
