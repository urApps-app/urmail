import { CheckSquare } from "lucide-react";
import { wsSkeleton } from "@/features/workspace/components/vellum";
import type { CoreHomeWidgetDefinition } from "@/features/workspace/home/workspace-home-widgets";
import { cn } from "@/lib/utils";
import type { HomeTFn } from "./home-widget-chrome";
import { kpiNumClass } from "./home-widget-chrome";
import { KpiCell } from "./kpi-cell";

export function makeKpiOpenTasks(input: {
  count: number;
  overdueCount: number;
  loading: boolean;
  error: boolean;
  t: HomeTFn;
}): CoreHomeWidgetDefinition {
  const { count, overdueCount, loading, error, t } = input;
  return {
    id: "core:kpi-open-tasks",
    titleKey: "workspace.home.kpi_open_tasks",
    icon: <CheckSquare className="h-3.5 w-3.5" />,
    slot: "kpi",
    defaultSize: "1x1",
    defaultEnabled: true,
    render: () => (
      <KpiCell
        to="/workspace/tasks"
        testId="kpi-open-tasks"
        label={t("workspace.home.kpi_open_tasks")}
      >
        {loading ? (
          <div aria-hidden="true" className={cn(wsSkeleton, "h-7 w-14")} />
        ) : error ? (
          <span className="text-sm text-[var(--um-danger-text)]">—</span>
        ) : (
          <div className="flex items-baseline gap-2">
            <p
              className={cn(
                kpiNumClass,
                count > 0
                  ? "text-[var(--um-ink)]"
                  : "text-[var(--um-ink-muted)]",
              )}
            >
              {count}
            </p>
            {overdueCount > 0 && (
              <span
                data-testid="kpi-overdue-badge"
                className="rounded-full bg-[var(--um-warning-fill)] px-[7px] py-0.5 text-[11.5px] font-medium tabular-nums text-[var(--um-warning-text)]"
              >
                {t("workspace.home.kpi_overdue_badge", {
                  count: overdueCount,
                })}
              </span>
            )}
          </div>
        )}
      </KpiCell>
    ),
  };
}
