import { Inbox } from "lucide-react";
import { wsSkeleton } from "@/features/workspace/components/vellum";
import type { CoreHomeWidgetDefinition } from "@/features/workspace/home/workspace-home-widgets";
import { cn } from "@/lib/utils";
import type { HomeTFn } from "./home-widget-chrome";
import { kpiNumClass } from "./home-widget-chrome";
import { KpiCell } from "./kpi-cell";

export function makeKpiUnreadMail(input: {
  count: number;
  loading: boolean;
  error: boolean;
  t: HomeTFn;
}): CoreHomeWidgetDefinition {
  const { count, loading, error, t } = input;
  return {
    id: "core:kpi-unread-mail",
    titleKey: "workspace.home.kpi_unread_mail",
    icon: <Inbox className="h-3.5 w-3.5" />,
    slot: "kpi",
    defaultSize: "1x1",
    defaultEnabled: true,
    render: () => (
      <KpiCell
        to="/workspace/mail"
        testId="kpi-unread-mail"
        label={t("workspace.home.kpi_unread_mail")}
      >
        {loading ? (
          <div aria-hidden="true" className={cn(wsSkeleton, "h-7 w-10")} />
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
            {count > 0 && (
              <span
                aria-hidden="true"
                className="inline-block h-[7px] w-[7px] self-center rounded-full bg-[var(--brand-primary)]"
              />
            )}
          </div>
        )}
      </KpiCell>
    ),
  };
}
