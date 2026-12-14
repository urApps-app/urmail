import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: string;
  description?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  backTo?: string;
  backLabel?: string;
  className?: string;
}

export function PageHeader({
  title,
  description,
  badge,
  actions,
  backTo,
  backLabel,
  className,
}: PageHeaderProps) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "flex flex-col gap-3 pb-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4",
        className,
      )}
    >
      <div className="min-w-0 space-y-1">
        {backTo && (
          <Link
            to={backTo}
            className="group inline-flex min-h-9 sm:min-h-0 items-center gap-1.5 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] hover:text-foreground transition-colors mb-1.5 console-press"
          >
            <ArrowLeft className="h-3.5 w-3.5 transition-transform duration-150 group-hover:-translate-x-0.5" />
            <span>{backLabel ?? t("action.back")}</span>
          </Link>
        )}
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] leading-tight text-foreground">
            {title}
          </h1>
          {badge}
        </div>
        {description && (
          <p className="text-sm leading-relaxed text-[var(--console-ink-secondary,var(--muted-foreground))] max-w-2xl">
            {description}
          </p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center justify-end gap-2 shrink-0 sm:pt-0.5">
          {actions}
        </div>
      )}
    </div>
  );
}
