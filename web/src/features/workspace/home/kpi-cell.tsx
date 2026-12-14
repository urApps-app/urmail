import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { kpiCellClass, kpiLabelClass } from "./home-widget-chrome";

/** Shared KPI shell. Value markup stays with each cell so loading, error, and extras keep their existing DOM. */
export function KpiCell({
  to,
  testId,
  label,
  children,
}: {
  to: string;
  testId: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <Link to={to} data-testid={testId} className={kpiCellClass}>
      <div className={kpiLabelClass}>
        <span className="truncate">{label}</span>
        <ArrowUpRight
          aria-hidden="true"
          className="h-3 w-3 shrink-0 text-[var(--um-ink-muted)] opacity-0 -translate-x-0.5 transition-[opacity,transform] duration-150 group-hover:opacity-75 group-hover:translate-x-0 group-focus-visible:opacity-75 group-focus-visible:translate-x-0"
        />
      </div>
      {children}
    </Link>
  );
}
