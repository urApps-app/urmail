import { memo } from "react";
import { Calendar, Edit3, Trash2, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkspaceUIActions } from "@/features/workspace/ui-actions";
import {
  vellumCard,
  vellumCardHead,
  vellumCardTitle,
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
  STATUS_DOT_CLASS,
  type TaskTFn,
} from "./task-item-shared";
import type { TaskStatus, WorkspaceTask } from "./types";

const BOARD_COLUMNS: TaskStatus[] = ["todo", "in_progress", "done", "archived"];

export interface TaskBoardProps {
  tasks: WorkspaceTask[];
  statusOptions: TaskStatusOption[];
  onOpen: (task: WorkspaceTask) => void;
  onDelete: (task: WorkspaceTask) => void;
  onStatusChange: (task: WorkspaceTask, status: TaskStatus) => void;
  skipOffscreen?: boolean;
  t: TaskTFn;
}

interface TaskBoardCardProps {
  task: WorkspaceTask;
  t: TaskTFn;
  statusOptions: TaskStatusOption[];
  onOpen: (task: WorkspaceTask) => void;
  onDelete: (task: WorkspaceTask) => void;
  onStatusChange: (task: WorkspaceTask, status: TaskStatus) => void;
  skipOffscreen?: boolean;
}

/** 看板卡片：memo 化，与列表行共享状态与语义配方。 */
const TaskBoardCard = memo(function TaskBoardCard({
  task,
  t,
  statusOptions,
  onOpen,
  onDelete,
  onStatusChange,
  skipOffscreen,
}: TaskBoardCardProps) {
  const dueLabel = formatDueDate(task.due_at);
  const isDone = task.status === "done";
  const overdue = isOverdue(dueLabel, task.status);
  return (
    <div
      data-testid={`task-card-${task.id}`}
      className={cn(
        "group space-y-2.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] p-3 transition-[border-color,box-shadow] hover:border-[var(--um-border-strong)] hover:shadow-[var(--um-shadow-card)]",
        skipOffscreen &&
          "[contain-intrinsic-size:auto_150px] [content-visibility:auto]",
      )}
    >
      <button
        type="button"
        data-testid={`task-card-title-${task.id}`}
        onClick={() => onOpen(task)}
        className={cn(
          "block w-full rounded-[var(--um-radius-sm)] text-left text-[13.5px] font-medium leading-[1.4] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
          isDone
            ? "text-[var(--um-ink-muted)] line-through"
            : "text-[var(--um-ink)]",
        )}
      >
        {task.title}
      </button>

      {task.description && (
        <p className="line-clamp-2 text-xs leading-[1.45] text-[var(--um-ink-tertiary)]">
          {task.description}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <PriorityTag priority={task.priority} t={t} />
        <span className={wsBadgeNeutral}>
          {t(`workspace.tasks.scope.${task.scope_type}`)}
        </span>
        <SourceTag task={task} compact />
      </div>

      {(task.assignee_email || dueLabel) && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-[var(--um-ink-muted)]">
          {task.assignee_email && (
            <span className="inline-flex max-w-full items-center gap-1 truncate">
              <User className="h-3 w-3 shrink-0" />
              <span className="truncate">{task.assignee_email}</span>
            </span>
          )}
          {dueLabel && (
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 tabular-nums",
                overdue && wsBadgeWarning,
              )}
            >
              <Calendar className="h-3 w-3 shrink-0" />
              {dueLabel}
            </span>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 whitespace-nowrap border-t border-[var(--um-border-subtle)] pt-2">
        <TaskStatusSelect
          value={task.status}
          options={statusOptions}
          onValueChange={(v) => onStatusChange(task, v as TaskStatus)}
          triggerClassName={cn(QUIET_SELECT, "h-7 shrink-0 px-2 text-[11.5px]")}
          contentClassName={SELECT_CONTENT}
        />

        <div className="flex shrink-0 items-center gap-0.5 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          <WorkspaceUIActions
            point="tasks.item.actions"
            context={{ task_id: task.id }}
          />
          <Button
            type="button"
            size="icon"
            variant="ghost"
            data-testid={`task-card-edit-${task.id}`}
            aria-label={t("action.edit")}
            onClick={() => onOpen(task)}
            className={cn(ICON_BTN, "h-7 w-7 shrink-0")}
          >
            <Edit3 className="h-3 w-3" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            data-testid={`task-card-delete-${task.id}`}
            aria-label={t("action.delete")}
            onClick={() => onDelete(task)}
            className={cn(
              ICON_BTN,
              "h-7 w-7 shrink-0 hover:text-[var(--um-danger-strong)]",
            )}
          >
            <Trash2 className="h-3 w-3" />
          </Button>
        </div>
      </div>
    </div>
  );
});

export function TaskBoard({
  tasks,
  statusOptions,
  onOpen,
  onDelete,
  onStatusChange,
  skipOffscreen,
  t,
}: TaskBoardProps) {
  const tasksByStatus: Record<TaskStatus, WorkspaceTask[]> = {
    todo: [],
    in_progress: [],
    done: [],
    archived: [],
  };
  for (const task of tasks) {
    tasksByStatus[task.status]?.push(task);
  }

  return (
    <div
      data-testid="tasks-board-view"
      className="ws-view-enter grid min-h-0 flex-1 grid-cols-1 content-start gap-3.5 overflow-auto pb-2 md:grid-cols-2 xl:grid-cols-4"
    >
      {BOARD_COLUMNS.map((columnStatus) => {
        const colTasks = tasksByStatus[columnStatus];
        return (
          <section
            key={columnStatus}
            data-testid={`tasks-board-column-${columnStatus}`}
            className={cn(
              vellumCard,
              "flex min-h-[200px] flex-col bg-[var(--um-surface-subtle)] px-3 pb-3 pt-3 shadow-none",
            )}
          >
            <div className={cn(vellumCardHead, "mb-2.5 pb-2.5")}>
              <div className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-2 w-2 shrink-0 rounded-full",
                    STATUS_DOT_CLASS[columnStatus],
                  )}
                />
                <h2 className={cn(vellumCardTitle, "truncate")}>
                  {t(`workspace.tasks.status.${columnStatus}`)}
                </h2>
              </div>
              <span className={wsBadgeNeutral}>{colTasks.length}</span>
            </div>
            <div className="flex flex-1 flex-col gap-2">
              {colTasks.length === 0 ? (
                <div className="flex flex-1 items-center justify-center rounded-[var(--um-radius-md)] border border-dashed border-[var(--um-border)] p-4 text-center text-xs text-[var(--um-ink-muted)]">
                  {t("workspace.tasks.board.empty_column")}
                </div>
              ) : (
                colTasks.map((task) => (
                  <TaskBoardCard
                    key={task.id}
                    task={task}
                    t={t}
                    statusOptions={statusOptions}
                    onOpen={onOpen}
                    onDelete={onDelete}
                    onStatusChange={onStatusChange}
                    skipOffscreen={skipOffscreen}
                  />
                ))
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
