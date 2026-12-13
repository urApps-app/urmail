import { memo } from "react";
import { Calendar, Edit3, Trash2, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkspaceUIActions } from "@/features/workspace/ui-actions";
import {
  vellumCard,
  vellumCardHead,
  vellumCardTitle,
  vellumTag,
  vellumTagTerracotta,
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

/** 看板卡片：同上。 */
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
        "space-y-2 rounded-lg border border-[var(--um-border)] bg-[var(--um-surface)] p-3",
        skipOffscreen &&
          "[contain-intrinsic-size:auto_150px] [content-visibility:auto]",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          data-testid={`task-card-title-${task.id}`}
          onClick={() => onOpen(task)}
          className={cn(
            "rounded-sm text-left text-[13.5px] font-medium leading-snug underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
            isDone
              ? "text-[var(--um-ink-muted)] line-through"
              : "text-[var(--um-ink)]",
          )}
        >
          {task.title}
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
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
            className={cn(ICON_BTN, "h-6 w-6")}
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
              "h-6 w-6 hover:text-[var(--um-danger-strong)]",
            )}
          >
            <Trash2 className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {task.description && (
        <p className="line-clamp-2 text-xs text-[var(--um-ink-muted)]">
          {task.description}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <PriorityTag priority={task.priority} t={t} />
        <span className={vellumTag}>
          {t(`workspace.tasks.scope.${task.scope_type}`)}
        </span>
        <SourceTag task={task} compact />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--um-border)] pt-2 text-[11px] text-[var(--um-ink-muted)]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {task.assignee_email && (
            <span className="inline-flex max-w-[140px] items-center gap-1 truncate">
              <User className="h-3 w-3 shrink-0" />
              {task.assignee_email}
            </span>
          )}
          {dueLabel && (
            <span
              className={cn(
                "inline-flex items-center gap-1 tabular-nums",
                overdue && vellumTagTerracotta,
              )}
            >
              <Calendar className="h-3 w-3 shrink-0" />
              {dueLabel}
            </span>
          )}
        </div>

        <TaskStatusSelect
          value={task.status}
          options={statusOptions}
          onValueChange={(v) => onStatusChange(task, v as TaskStatus)}
          triggerClassName={cn(QUIET_SELECT, "h-6 w-[105px] px-2 text-[11px]")}
          contentClassName={SELECT_CONTENT}
        />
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
      className="grid min-h-0 flex-1 grid-cols-1 content-start gap-4 overflow-auto pb-2 md:grid-cols-2 xl:grid-cols-4"
    >
      {BOARD_COLUMNS.map((columnStatus) => {
        const colTasks = tasksByStatus[columnStatus];
        return (
          <section
            key={columnStatus}
            data-testid={`tasks-board-column-${columnStatus}`}
            className={cn(
              vellumCard,
              "flex min-h-[200px] flex-col bg-[var(--um-surface-subtle)] px-3.5 pb-3.5 pt-3",
            )}
          >
            <div className={cn(vellumCardHead, "mb-3")}>
              <h2 className={vellumCardTitle}>
                {t(`workspace.tasks.status.${columnStatus}`)}
              </h2>
              <span className={cn(vellumTag, "tabular-nums")}>
                {colTasks.length}
              </span>
            </div>
            <div className="flex flex-1 flex-col gap-2.5">
              {colTasks.length === 0 ? (
                <div className="flex flex-1 items-center justify-center p-4 text-center text-xs text-[var(--um-ink-muted)]">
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
