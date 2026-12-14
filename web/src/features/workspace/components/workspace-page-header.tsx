import * as React from "react";
import { cn } from "@/lib/utils";
import { vellumEyebrow } from "./vellum";

export interface WorkspacePageHeaderProps {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Optional inline segmented control rendered alongside the page title. */
  segmented?: React.ReactNode;
  actions?: React.ReactNode;
  /**
   * Optional max-width container class (e.g. `max-w-3xl` or `max-w-[740px]`)
   * so the header content aligns cleanly with centered content cards while the
   * bottom hairline still spans the full header width.
   */
  contentMaxWidthClass?: string;
  compact?: boolean;
  borderless?: boolean;
  className?: string;
}

export function WorkspacePageHeader({
  eyebrow,
  title,
  subtitle,
  segmented,
  actions,
  contentMaxWidthClass,
  compact = false,
  borderless = false,
  className,
}: WorkspacePageHeaderProps) {
  const inner = (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-0.5">
          {eyebrow && <p className={vellumEyebrow}>{eyebrow}</p>}
          <h1
            className={cn(
              "truncate font-semibold tracking-[-0.02em] text-[var(--um-ink-emphasis)]",
              compact ? "text-base leading-[1.3]" : "text-[18px] leading-[1.3]",
            )}
          >
            {title}
          </h1>
          {subtitle && (
            <p className="text-[13px] leading-[1.45] text-[var(--um-ink-secondary)]">
              {subtitle}
            </p>
          )}
        </div>
        {segmented && <div className="shrink-0">{segmented}</div>}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
        </div>
      )}
    </>
  );

  if (contentMaxWidthClass) {
    return (
      <div
        className={cn(
          "shrink-0",
          compact ? "px-4 py-2.5 md:px-6" : "px-4 py-3 md:px-6",
          !borderless && "border-b border-[var(--um-border)]",
          className,
        )}
      >
        <div
          className={cn(
            "mx-auto flex min-h-[28px] w-full flex-wrap items-center justify-between gap-3",
            contentMaxWidthClass,
          )}
        >
          {inner}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-3",
        compact ? "px-4 py-2.5 md:px-6" : "px-4 py-3 md:px-6",
        !borderless && "border-b border-[var(--um-border)]",
        className,
      )}
    >
      {inner}
    </div>
  );
}
