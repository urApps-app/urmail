import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { CheckSquare, Plus } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  vellumInput,
  vellumTagAmber,
  vellumTagTerracotta,
} from "@/features/workspace/components/vellum";
import type { CoreHomeWidgetDefinition } from "@/features/workspace/home/workspace-home-widgets";
import type { WorkspaceTask } from "@/features/workspace/tasks/types";
import { cn } from "@/lib/utils";
import {
  btnSecondary,
  ListSkeleton,
  PaperCard,
  SectionError,
  WidgetEmptyState,
  type HomeTFn,
} from "./home-widget-chrome";

export function makeTasksWidget(input: {
  tasks: WorkspaceTask[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  startOfToday: Date;
  startOfTomorrow: Date;
  quickTaskTitle: string;
  onQuickTaskTitleChange: (value: string) => void;
  onQuickTaskSubmit: (event: FormEvent) => void;
  quickTaskPending: boolean;
  completingTaskId: number | null;
  onCompleteTask: (taskId: number) => void;
  t: HomeTFn;
}): CoreHomeWidgetDefinition {
  const {
    tasks,
    loading,
    error,
    onRetry,
    startOfToday,
    startOfTomorrow,
    quickTaskTitle,
    onQuickTaskTitleChange,
    onQuickTaskSubmit,
    quickTaskPending,
    completingTaskId,
    onCompleteTask,
    t,
  } = input;

  return {
    id: "core:my-tasks",
    titleKey: "workspace.home.section_my_tasks",
    icon: <CheckSquare className="h-3.5 w-3.5" />,
    defaultSize: "2x1",
    defaultEnabled: true,
    defaultConfig: { limit: 6 },
    configSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          title_key: "workspace.home.widget_opt_limit",
          minimum: 1,
          maximum: 20,
          default: 6,
        },
      },
    },
    render: ({ config }) => {
      const limit =
        typeof config.limit === "number" && config.limit > 0
          ? Math.min(20, config.limit)
          : 6;
      const items = tasks.slice(0, limit);

      return (
        <PaperCard
          testId="section-my-tasks"
          title={t("workspace.home.section_my_tasks")}
          linkTo="/workspace/tasks"
          linkLabel={t("workspace.home.view_all")}
        >
          <form
            onSubmit={onQuickTaskSubmit}
            className="flex items-center gap-2 border-b border-[var(--um-border)] pb-3 pt-2.5"
          >
            <input
              value={quickTaskTitle}
              onChange={(e) => onQuickTaskTitleChange(e.target.value)}
              placeholder={t("workspace.home.quick_task_placeholder")}
              data-testid="quick-task-input"
              aria-label={t("workspace.home.quick_task_placeholder")}
              className={cn(vellumInput, "min-w-0 flex-1")}
            />
            <button
              type="submit"
              disabled={!quickTaskTitle.trim() || quickTaskPending}
              data-testid="quick-task-add-btn"
              className={cn(
                btnSecondary,
                "shrink-0 disabled:cursor-not-allowed",
              )}
            >
              <Plus className="h-3.5 w-3.5" />
              {t("workspace.home.quick_task_add")}
            </button>
          </form>

          {loading ? (
            <div className="pt-3">
              <ListSkeleton rows={4} />
            </div>
          ) : error ? (
            <div className="pt-3">
              <SectionError testId="my-tasks-error" onRetry={onRetry} />
            </div>
          ) : items.length === 0 ? (
            <WidgetEmptyState
              icon={<CheckSquare className="h-5 w-5" />}
              title={t("workspace.home.empty_tasks")}
            />
          ) : (
            <ul>
              {items.map((task) => {
                const dueMs = task.due_at
                  ? new Date(task.due_at).getTime()
                  : NaN;
                const isOverdue =
                  !Number.isNaN(dueMs) && dueMs < startOfToday.getTime();
                const isDueToday =
                  !Number.isNaN(dueMs) &&
                  dueMs >= startOfToday.getTime() &&
                  dueMs < startOfTomorrow.getTime();

                const isCompleting = completingTaskId === task.id;

                return (
                  <li
                    key={task.id}
                    data-testid={`home-task-item-${task.id}`}
                    className="flex items-center justify-between gap-3 border-b border-[var(--um-border)] py-2.5 last:border-b-0"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Checkbox
                        aria-label={task.title}
                        data-testid={`home-task-checkbox-${task.id}`}
                        checked={isCompleting}
                        disabled={isCompleting}
                        onCheckedChange={() => onCompleteTask(task.id)}
                        className={cn(
                          "transition-transform duration-150",
                          isCompleting && "ws-check-pop",
                        )}
                      />
                      <Link
                        to={`/workspace/tasks?task=${task.id}`}
                        className={cn(
                          "truncate text-[13.5px] transition-colors hover:underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] rounded-[var(--um-radius-sm)]",
                          isCompleting
                            ? "line-through text-[var(--um-ink-muted)]"
                            : "text-[var(--um-ink)]",
                        )}
                      >
                        {task.title}
                      </Link>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {isOverdue ? (
                        <span className={vellumTagTerracotta}>
                          {t("workspace.home.task_due_overdue")}
                        </span>
                      ) : isDueToday ? (
                        <span className={vellumTagAmber}>
                          {t("workspace.home.task_due_today")}
                        </span>
                      ) : task.priority === "urgent" ||
                        task.priority === "high" ? (
                        <span
                          className={
                            task.priority === "urgent"
                              ? vellumTagTerracotta
                              : vellumTagAmber
                          }
                        >
                          {t(`workspace.tasks.priority.${task.priority}`, {
                            defaultValue: task.priority,
                          })}
                        </span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </PaperCard>
      );
    },
  };
}
