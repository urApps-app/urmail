import { useTranslation } from "react-i18next";
import { Mail } from "lucide-react";
import { toast } from "@/components/ui/toast";
import {
  mailReadEntryPath,
  POPOUT_BLOCKED_READ_KEY,
  useMailEntry,
} from "@/features/workspace/popout-entry";
import {
  wsBadgeDanger,
  wsBadgeNeutral,
  wsBadgeWarning,
  wsIconBtn,
  wsPopoverContent,
} from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import type { TaskPriority, TaskStatus, WorkspaceTask } from "./types";

export type TaskTFn = ReturnType<typeof useTranslation>["t"];

/** Compact inline status trigger on task rows & board cards (no wide empty gap). */
export const QUIET_SELECT =
  "inline-flex h-8 w-auto min-w-0 items-center justify-between gap-1.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-2.5 py-0 text-[12px] font-medium text-[var(--um-ink-secondary)] shadow-none whitespace-nowrap transition-colors hover:border-[var(--um-border-strong)] hover:bg-[var(--um-surface)] hover:text-[var(--um-ink)] focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]";

export const SELECT_CONTENT = wsPopoverContent;

export const ICON_BTN = wsIconBtn;

/** 16px ink-outlined checkbox with extended 44px hit area and tactile press. */
export const TASK_CB =
  "relative grid h-4 w-4 shrink-0 place-items-center rounded-[var(--um-radius-sm)] border-[1.5px] border-[var(--um-ink-muted)] bg-[var(--um-surface)] text-[var(--um-cta-foreground)] transition-colors ws-press after:absolute after:-inset-2.5 after:content-[''] hover:border-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]";

export const TASK_CB_DONE = "border-[var(--um-cta)] bg-[var(--um-cta)]";

/** Semantic status dot classes for board column headers (strictly within brand-blue budget). */
export const STATUS_DOT_CLASS: Record<TaskStatus, string> = {
  todo: "bg-[var(--um-ink-muted)]",
  in_progress: "bg-[var(--um-warning-text)]",
  done: "bg-[var(--um-success-text)]",
  archived: "bg-[var(--um-ink-disabled)]",
};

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

/** Animated checkmark path paired with `.ws-check-draw` stroke drawing. */
export function TaskCheckMark({ animate = false }: { animate?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="h-3 w-3">
      <path
        d="M3.25 8.25 6.5 11.5 12.75 4.75"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={animate ? "ws-check-draw" : undefined}
      />
    </svg>
  );
}

/** urgent = danger pill, high = warning/terracotta pill, others = neutral pill. */
export function PriorityTag({
  priority,
  t,
}: {
  priority: TaskPriority;
  t: TaskTFn;
}) {
  const cls =
    priority === "urgent"
      ? wsBadgeDanger
      : priority === "high"
        ? wsBadgeWarning
        : wsBadgeNeutral;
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
      <Mail className="h-3 w-3 shrink-0 text-[var(--um-ink-muted)]" />
      <span className="truncate">{task.source_subject}</span>
    </>
  );
  if (task.can_change_scope && task.source_folder && task.source_message_uid) {
    const readUrl = mailReadEntryPath(
      task.source_folder,
      task.source_message_uid,
    );
    return (
      <a
        href={readUrl}
        data-testid={`task-source-badge-${task.id}`}
        className={cn(
          wsBadgeNeutral,
          width,
          "ws-press transition-colors hover:border-[var(--um-border-strong)] hover:bg-[var(--um-surface)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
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
      className={cn(wsBadgeNeutral, width)}
    >
      {inner}
    </span>
  );
}
