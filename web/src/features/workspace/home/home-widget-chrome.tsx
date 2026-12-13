import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { AlertCircle, ArrowRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFrom } from "@/features/mailbox/mailbox-api";
import {
  vellumCard,
  vellumCardHead,
  vellumCardTitle,
  vellumLink,
} from "@/features/workspace/components/vellum";
import { formatH23Date, formatH23TimeShort } from "@/lib/format-h23";
import { cn } from "@/lib/utils";

export type HomeTFn = ReturnType<typeof useTranslation>["t"];

export const btnBase =
  "vellum-press inline-flex h-9 items-center gap-[7px] whitespace-nowrap rounded-lg px-3.5 text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] disabled:pointer-events-none";
/** Secondary: hairline-strong border on paper surface. */
export const btnSecondary = cn(
  btnBase,
  "border border-[var(--um-border-strong)] bg-[var(--um-surface)] text-[var(--um-ink)] hover:bg-[var(--um-surface-subtle)]",
);
/** Primary: solid ink (resolves to --um-cta inside .um-shell). */
export const btnPrimary = cn(
  btnBase,
  "bg-[var(--um-cta)] text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-hover)]",
);
/** Quiet text action next to the button pair. */
export const btnQuiet = cn(
  btnBase,
  "px-2.5 text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]",
);
/** Hairline-divided list row with a quiet hover wash. */
export const rowLinkClass =
  "flex rounded-lg px-1 py-[11px] transition-colors hover:bg-[var(--um-row-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]";

export const kpiCellClass =
  "group flex h-full min-w-0 flex-col justify-center px-5 py-4 transition-colors duration-150 hover:bg-[var(--um-surface-subtle)] focus:outline-none focus-visible:bg-[var(--um-surface-subtle)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-primary)]";
export const kpiLabelClass =
  "mb-1.5 truncate text-xs text-[var(--um-ink-muted)]";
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
          className={cn(vellumLink, "inline-flex items-center gap-1")}
        >
          {linkLabel}
          <ArrowRight className="h-3 w-3" aria-hidden="true" />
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
      className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-[var(--um-border-strong)] bg-[var(--um-surface-subtle)] px-4 py-8 text-center"
    >
      <div className="flex items-center gap-2 text-sm text-[var(--um-ink-muted)]">
        <AlertCircle className="h-4 w-4 text-[var(--um-danger-strong)]" />
        <span>{t("workspace.home.load_error")}</span>
      </div>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
        {t("workspace.home.retry")}
      </Button>
    </div>
  );
}

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="flex items-center justify-between gap-3">
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-4 w-3/5" />
            <Skeleton className="h-3 w-2/5" />
          </div>
          <Skeleton className="h-3 w-12" />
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
