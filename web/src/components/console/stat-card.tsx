import type { ComponentType, ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

type StatCardStatus = "healthy" | "warning" | "error" | "neutral";

const statusDotClasses: Record<StatCardStatus, string> = {
  healthy: "bg-[var(--console-status-ok)]",
  warning: "bg-[var(--console-status-warn)]",
  error: "bg-[var(--console-status-danger)]",
  neutral: "bg-muted-foreground/50",
};

interface StatCardProps {
  title: string;
  value: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  hint?: ReactNode;
  trend?: ReactNode;
  status?: StatCardStatus;
  to?: string;
  className?: string;
}

export function StatCard({
  title,
  value,
  icon: Icon,
  hint,
  trend,
  status,
  to,
  className,
}: StatCardProps) {
  const inner = (
    <Card
      className={cn(
        "bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)] transition-colors",
        to &&
          "hover:border-[var(--console-border-strong,var(--border))] console-press",
        className,
      )}
    >
      <CardHeader className="flex flex-row items-center justify-between space-y-0 px-4 pt-3.5 pb-1.5">
        <CardTitle className="flex items-center gap-1.5 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))]">
          {status && (
            <span
              aria-hidden="true"
              className={cn(
                "inline-block h-1.5 w-1.5 rounded-full shrink-0",
                statusDotClasses[status],
              )}
            />
          )}
          <span className="truncate">{title}</span>
        </CardTitle>
        <div className="flex items-center gap-1 text-[var(--console-ink-muted,var(--muted-foreground))] shrink-0">
          {Icon && <Icon className="h-3.5 w-3.5" />}
          {to && (
            <ArrowUpRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          )}
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-3.5 pt-0">
        <div className="flex items-baseline gap-2">
          <div className="text-2xl font-semibold tracking-tight tabular-nums leading-none text-foreground">
            {value}
          </div>
          {trend && (
            <div className="text-xs font-medium tabular-nums text-[var(--console-ink-secondary,var(--muted-foreground))]">
              {trend}
            </div>
          )}
        </div>
        {hint && (
          <div className="mt-2 text-xs text-[var(--console-ink-muted,var(--muted-foreground))] flex items-center gap-1 tabular-nums">
            {hint}
          </div>
        )}
      </CardContent>
    </Card>
  );

  if (to) {
    return (
      <Link
        to={to}
        className="group block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        {inner}
      </Link>
    );
  }
  return inner;
}
