import { Calendar } from "lucide-react";
import { wsSkeleton } from "@/features/workspace/components/vellum";
import type { CoreHomeWidgetDefinition } from "@/features/workspace/home/workspace-home-widgets";
import { cn } from "@/lib/utils";
import type { HomeTFn } from "./home-widget-chrome";
import { kpiNumClass } from "./home-widget-chrome";
import { KpiCell } from "./kpi-cell";

export function makeKpiTodayEvents(input: {
  count: number;
  loading: boolean;
  error: boolean;
  t: HomeTFn;
}): CoreHomeWidgetDefinition {
  const { count, loading, error, t } = input;
  return {
    id: "core:kpi-today-events",
    titleKey: "workspace.home.kpi_today_events",
    icon: <Calendar className="h-3.5 w-3.5" />,
    slot: "kpi",
    defaultSize: "1x1",
    defaultEnabled: true,
    render: () => (
      <KpiCell
        to="/workspace/calendar"
        testId="kpi-today-events"
        label={t("workspace.home.kpi_today_events")}
      >
        {loading ? (
          <div aria-hidden="true" className={cn(wsSkeleton, "h-7 w-10")} />
        ) : error ? (
          <span className="text-sm text-[var(--um-danger-text)]">—</span>
        ) : (
          <p
            className={cn(
              kpiNumClass,
              count > 0 ? "text-[var(--um-ink)]" : "text-[var(--um-ink-muted)]",
            )}
          >
            {count}
          </p>
        )}
      </KpiCell>
    ),
  };
}
