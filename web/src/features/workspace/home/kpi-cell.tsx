import type { ReactNode } from "react";
import { Link } from "react-router-dom";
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
      <div className={kpiLabelClass}>{label}</div>
      {children}
    </Link>
  );
}
