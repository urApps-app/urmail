import { useTranslation } from "react-i18next";
import { Mail } from "lucide-react";
import { toast } from "@/components/ui/toast";
import {
  mailReadEntryPath,
  POPOUT_BLOCKED_READ_KEY,
  useMailEntry,
} from "@/features/workspace/popout-entry";
import {
  vellumTag,
  vellumTagAmber,
  vellumTagTerracotta,
} from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import type { TaskPriority, TaskStatus, WorkspaceTask } from "./types";

export type TaskTFn = ReturnType<typeof useTranslation>["t"];

export const QUIET_SELECT =
  "rounded-lg border-transparent bg-transparent px-2 text-xs text-[var(--um-ink-secondary)] shadow-none hover:border-[var(--um-border-strong)] hover:bg-[var(--um-surface)] focus-visible:ring-[var(--brand-primary)]";
export const SELECT_CONTENT =
  "border-[var(--um-border)] bg-[var(--um-surface)] text-[var(--um-ink)]";
export const ICON_BTN =
  "h-8 w-8 rounded-lg text-[var(--um-ink-muted)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]";
/** 16px / 5px radius ink-outlined checkbox; hit area extended for touch. */
export const TASK_CB =
  "relative grid h-4 w-4 shrink-0 place-items-center rounded-[5px] border-[1.5px] border-[var(--um-ink-muted)] text-[var(--um-ground)] transition-colors after:absolute after:-inset-2 after:content-[''] hover:border-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]";
export const TASK_CB_DONE = "border-[var(--um-ink)] bg-[var(--um-ink)]";

export function formatDueDate(iso?: string | null): string | null {
  if (!iso) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return match ? match[1] : iso;
}

function todayIso(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function isOverdue(
  dueLabel: string | null,
  status: TaskStatus,
): boolean {
  if (!dueLabel || status === "done" || status === "archived") return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(dueLabel) && dueLabel < todayIso();
}

/** urgent = terracotta, high = amber, others = neutral soft tag. */
export function PriorityTag({
  priority,
  t,
}: {
  priority: TaskPriority;
  t: TaskTFn;
}) {
  const cls =
    priority === "urgent"
      ? vellumTagTerracotta
      : priority === "high"
        ? vellumTagAmber
        : vellumTag;
  return (
    <span className={cls}>{t(`workspace.tasks.priority.${priority}`)}</span>
  );
}

export function SourceTag({
  task,
  compact = false,
}: {
  task: WorkspaceTask;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const { openRead } = useMailEntry();
  if (!task.source_subject) return null;
  const width = compact ? "max-w-full" : "max-w-[260px]";
  const inner = (
    <>
      <Mail className="mr-1 h-3 w-3 shrink-0" />
      <span className="truncate">{task.source_subject}</span>
    </>
  );
  if (task.source_folder && task.source_message_uid) {
    const readUrl = mailReadEntryPath(
      task.source_folder,
      task.source_message_uid,
    );
    return (
      <a
        href={readUrl}
        data-testid={`task-source-badge-${task.id}`}
        className={cn(
          vellumTag,
          width,
          "underline-offset-4 transition-colors hover:text-[var(--um-ink)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
        )}
        onClick={(event) => {
          const result = openRead(
            event,
            task.source_folder!,
            task.source_message_uid!,
          );
          if (result === "blocked") {
            toast({
              title: t(POPOUT_BLOCKED_READ_KEY, {
                defaultValue:
                  "Allow pop-up windows to open mail in a new window",
              }),
              variant: "warning",
            });
          }
        }}
      >
        {inner}
      </a>
    );
  }
  return (
    <span
      data-testid={`task-source-badge-${task.id}`}
      className={cn(vellumTag, width)}
    >
      {inner}
    </span>
  );
}
