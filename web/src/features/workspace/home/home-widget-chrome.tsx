import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { AlertCircle, ArrowRight, RefreshCw } from "lucide-react";
import { formatFrom } from "@/features/mailbox/mailbox-api";
import {
  vellumCard,
  vellumCardHead,
  vellumCardTitle,
  vellumLink,
  wsBtnPrimary,
  wsBtnQuiet,
  wsBtnSecondary,
  wsBtnSecondarySm,
  wsSkeleton,
} from "@/features/workspace/components/vellum";
import { formatH23Date, formatH23TimeShort } from "@/lib/format-h23";
import { cn } from "@/lib/utils";

export type HomeTFn = ReturnType<typeof useTranslation>["t"];

export const btnSecondary = wsBtnSecondary;
export const btnPrimary = wsBtnPrimary;
export const btnQuiet = wsBtnQuiet;
/** Hairline-divided list row with a quiet hover wash. */
export const rowLinkClass =
  "flex -mx-2 rounded-[var(--um-radius-md)] px-2 py-2.5 transition-colors hover:bg-[var(--um-row-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]";

export const kpiCellClass =
  "group relative flex h-full min-w-0 flex-col justify-center px-5 py-4 transition-[background-color,transform] duration-[160ms] ease-[var(--ws-ease-out,cubic-bezier(0.22,1,0.36,1))] hover:bg-[var(--um-surface-subtle)] hover:-translate-y-[1px] active:translate-y-0 focus:outline-none focus-visible:bg-[var(--um-surface-subtle)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-primary)]";
export const kpiLabelClass =
  "mb-1.5 flex items-center justify-between gap-1.5 text-xs font-medium text-[var(--um-ink-muted)]";
export const kpiNumClass =
  "text-2xl font-semibold leading-[1.15] tracking-[-0.02em] tabular-nums";

export function PaperCard({
  testId,
  title,
  linkTo,
  linkLabel,
  children,
}: {
  testId: string;
  title: string;
  linkTo: string;
  linkLabel: string;
  children: ReactNode;
}) {
  return (
    <section
      data-testid={testId}
      className={cn(vellumCard, "px-[22px] py-[18px]")}
    >
      <div className={vellumCardHead}>
        <h2 className={vellumCardTitle}>{title}</h2>
        <Link
          to={linkTo}
          className={cn(
            vellumLink,
            "group/link inline-flex items-center gap-1 rounded-[var(--um-radius-sm)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
          )}
        >
          {linkLabel}
          <ArrowRight
            className="h-3 w-3 transition-transform duration-150 group-hover/link:translate-x-0.5"
            aria-hidden="true"
          />
        </Link>
      </div>
      {children}
    </section>
  );
}

export function WidgetEmptyState({
  icon,
  title,
  action,
}: {
  icon: ReactNode;
  title: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center py-6 text-center">
      <div className="mb-2 text-[var(--um-ink-muted)]">{icon}</div>
      <p className="text-sm text-[var(--um-ink-muted)]">{title}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function SectionError({
  onRetry,
  testId,
}: {
  onRetry: () => void;
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid={testId}
      className="flex flex-col items-center justify-center gap-3 rounded-[var(--um-radius-md)] border border-dashed border-[var(--um-border-strong)] bg-[var(--um-surface-subtle)] px-4 py-8 text-center"
    >
      <div className="flex items-center gap-2 text-sm text-[var(--um-ink-muted)]">
        <AlertCircle className="h-4 w-4 text-[var(--um-danger-strong)]" />
        <span>{t("workspace.home.load_error")}</span>
      </div>
      <button type="button" onClick={onRetry} className={wsBtnSecondarySm}>
        <RefreshCw className="h-3.5 w-3.5" />
        {t("workspace.home.retry")}
      </button>
    </div>
  );
}

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3 py-1" aria-hidden="true">
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="flex items-center justify-between gap-3">
          <div className="flex-1 space-y-1.5">
            <div className={cn(wsSkeleton, "h-4 w-3/5")} />
            <div className={cn(wsSkeleton, "h-3 w-2/5")} />
          </div>
          <div className={cn(wsSkeleton, "h-3 w-12")} />
        </div>
      ))}
    </div>
  );
}

export function formatMessageTime(value?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return isToday ? formatH23TimeShort(date) : formatH23Date(date);
}

function parseSenderDisplay(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const angleMatch = trimmed.match(/^(.*?)<([^>]+)>$/);
  if (angleMatch) {
    const display = angleMatch[1]
      .trim()
      .replace(/^["']+|["']+$/g, "")
      .trim();
    const email = angleMatch[2].trim();
    return display || email;
  }
  return trimmed.replace(/^["']+|["']+$/g, "").trim();
}

export function formatSenderName(
  from: Parameters<typeof formatFrom>[0],
): string {
  const formatted = formatFrom(from);
  if (!formatted) return "";
  return parseSenderDisplay(formatted);
}
