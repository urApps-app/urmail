import { memo } from "react";
import { Calendar, Edit3, Trash2, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkspaceUIActions } from "@/features/workspace/ui-actions";
import {
  wsBadgeNeutral,
  wsBadgeWarning,
} from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import { TaskStatusSelect, type TaskStatusOption } from "./task-status-select";
import {
  formatDueDate,
  ICON_BTN,
  isOverdue,
  PriorityTag,
  QUIET_SELECT,
  SELECT_CONTENT,
  SourceTag,
  TASK_CB,
  TASK_CB_DONE,
  TaskCheckMark,
  type TaskTFn,
} from "./task-item-shared";
import type { TaskStatus, WorkspaceTask } from "./types";

export interface TaskListProps {
  tasks: WorkspaceTask[];
  statusOptions: TaskStatusOption[];
  onOpen: (task: WorkspaceTask) => void;
  onDelete: (task: WorkspaceTask) => void;
  onStatusChange: (task: WorkspaceTask, status: TaskStatus) => void;
  /** 长列表时启用 content-visibility，屏外行跳过样式 / 布局 / 绘制。 */
  skipOffscreen?: boolean;
  t: TaskTFn;
}

interface TaskListRowProps {
  task: WorkspaceTask;
  t: TaskTFn;
  statusOptions: TaskStatusOption[];
  onOpen: (task: WorkspaceTask) => void;
  onDelete: (task: WorkspaceTask) => void;
  onStatusChange: (task: WorkspaceTask, status: TaskStatus) => void;
  skipOffscreen?: boolean;
}

/** 列表行：memo + 稳定回调，筛选/输入时只重渲染真正变化的行。 */
const TaskListRow = memo(function TaskListRow({
  task,
  t,
  statusOptions,
  onOpen,
  onDelete,
  onStatusChange,
  skipOffscreen,
}: TaskListRowProps) {
  const dueLabel = formatDueDate(task.due_at);
  const isDone = task.status === "done";
  const overdue = isOverdue(dueLabel, task.status);
  return (
    <div
      data-testid={`task-row-${task.id}`}
      className={cn(
        "group flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[var(--um-border)] px-3.5 py-3 transition-colors last:border-b-0 hover:bg-[var(--um-row-hover)]",
        skipOffscreen &&
          "[contain-intrinsic-size:auto_72px] [content-visibility:auto]",
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <button
          type="button"
          role="checkbox"
          aria-checked={isDone}
          data-testid={`task-toggle-${task.id}`}
          aria-label={t("workspace.tasks.action.toggle_done")}
          onClick={() => onStatusChange(task, isDone ? "todo" : "done")}
          className={cn(
            TASK_CB,
            "mt-0.5",
            isDone && TASK_CB_DONE,
            isDone && "ws-check-pop",
          )}
        >
          {isDone && <TaskCheckMark animate />}
        </button>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <button
              type="button"
              data-testid={`task-title-${task.id}`}
              onClick={() => onOpen(task)}
              className={cn(
                "rounded-[var(--um-radius-sm)] text-left text-[13.5px] font-medium leading-[1.45] underline-offset-4 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
                isDone
                  ? "text-[var(--um-ink-muted)] line-through"
                  : "text-[var(--um-ink)]",
              )}
            >
              {task.title}
            </button>

            <PriorityTag priority={task.priority} t={t} />

            <span className={wsBadgeNeutral}>
              {t(`workspace.tasks.scope.${task.scope_type}`)}
            </span>

            <SourceTag task={task} />
          </div>

          {task.description && (
            <p className="line-clamp-1 text-xs leading-[1.45] text-[var(--um-ink-tertiary)]">
              {task.description}
            </p>
          )}

          {(task.assignee_email || dueLabel) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--um-ink-muted)]">
              {task.assignee_email && (
                <span className="inline-flex items-center gap-1">
                  <User className="h-3 w-3 shrink-0" />
                  <span className="truncate">{task.assignee_email}</span>
                </span>
              )}
              {dueLabel && (
                <span
                  className={cn(
                    "inline-flex items-center gap-1 tabular-nums",
                    overdue && wsBadgeWarning,
                  )}
                >
                  <Calendar className="h-3 w-3 shrink-0" />
                  {dueLabel}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 max-md:w-full max-md:pl-7">
        <WorkspaceUIActions
          point="tasks.item.actions"
          context={{ task_id: task.id }}
        />
        <TaskStatusSelect
          value={task.status}
          options={statusOptions}
          onValueChange={(v) => onStatusChange(task, v as TaskStatus)}
          testId={`task-row-status-${task.id}`}
          triggerClassName={QUIET_SELECT}
          contentClassName={SELECT_CONTENT}
        />

        <div className="flex items-center gap-0.5 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            data-testid={`task-edit-${task.id}`}
            aria-label={t("action.edit")}
            onClick={() => onOpen(task)}
            className={ICON_BTN}
          >
            <Edit3 className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            data-testid={`task-delete-${task.id}`}
            aria-label={t("action.delete")}
            onClick={() => onDelete(task)}
            className={cn(ICON_BTN, "hover:text-[var(--um-danger-strong)]")}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
});

export function TaskList({
  tasks,
  statusOptions,
  onOpen,
  onDelete,
  onStatusChange,
  skipOffscreen,
  t,
}: TaskListProps) {
  return (
    <>
      {tasks.map((task) => (
        <TaskListRow
          key={task.id}
          task={task}
          t={t}
          statusOptions={statusOptions}
          onOpen={onOpen}
          onDelete={onDelete}
          onStatusChange={onStatusChange}
          skipOffscreen={skipOffscreen}
        />
      ))}
    </>
  );
}
