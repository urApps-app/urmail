import { HardDrive } from "lucide-react";
import { wsSkeleton } from "@/features/workspace/components/vellum";
import type { CoreHomeWidgetDefinition } from "@/features/workspace/home/workspace-home-widgets";
import { formatBytes } from "@/lib/format-bytes";
import { cn } from "@/lib/utils";
import type { HomeTFn } from "./home-widget-chrome";
import { PaperCard, SectionError } from "./home-widget-chrome";
import { KpiCell } from "./kpi-cell";

export interface HomeQuotaSnapshot {
  used_bytes: number;
  quota_bytes: number;
}

export function makeKpiStorage(input: {
  quota: HomeQuotaSnapshot | null;
  loading: boolean;
  error: boolean;
  t: HomeTFn;
}): CoreHomeWidgetDefinition {
  const { quota, loading, error, t } = input;
  return {
    id: "core:kpi-storage",
    titleKey: "workspace.home.kpi_storage",
    icon: <HardDrive className="h-3.5 w-3.5" />,
    slot: "kpi",
    defaultSize: "1x1",
    defaultEnabled: true,
    render: () => {
      const usedPercent =
        quota && quota.quota_bytes > 0
          ? Math.min(
              100,
              Math.round((quota.used_bytes / quota.quota_bytes) * 100),
            )
          : 0;
      return (
        <KpiCell
          to="/workspace/settings?tab=quota"
          testId="kpi-storage"
          label={t("workspace.home.kpi_storage")}
        >
          {loading ? (
            <div aria-hidden="true" className={cn(wsSkeleton, "h-7 w-20")} />
          ) : error ? (
            <span className="text-sm text-[var(--um-danger-text)]">—</span>
          ) : quota && quota.quota_bytes > 0 ? (
            <div>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                <p
                  className={cn(
                    "shrink-0 text-[17px] font-semibold leading-[1.3] tracking-[-0.02em] tabular-nums",
                    quota.used_bytes > 0
                      ? "text-[var(--um-ink)]"
                      : "text-[var(--um-ink-muted)]",
                  )}
                >
                  {formatBytes(quota.used_bytes)}
                </p>
                <span className="whitespace-nowrap text-[13px] tabular-nums text-[var(--um-ink-muted)]">
                  {t("workspace.home.kpi_storage_of")}{" "}
                  {formatBytes(quota.quota_bytes)}
                </span>
              </div>
              <div
                className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--um-surface-muted)]"
                aria-hidden="true"
              >
                <div
                  className="h-full rounded-full bg-[var(--um-ink-secondary)] transition-[width] duration-300"
                  style={{
                    width: `${Math.max(usedPercent, quota.used_bytes > 0 ? 3 : 0)}%`,
                  }}
                />
              </div>
            </div>
          ) : quota ? (
            <div className="flex min-w-0 items-baseline gap-1.5">
              <p
                className={cn(
                  "shrink-0 text-[17px] font-semibold leading-[1.3] tracking-[-0.02em] tabular-nums",
                  quota.used_bytes > 0
                    ? "text-[var(--um-ink)]"
                    : "text-[var(--um-ink-muted)]",
                )}
              >
                {formatBytes(quota.used_bytes)}
              </p>
              <span className="truncate text-[13px] text-[var(--um-ink-muted)]">
                / {t("workspace.home.kpi_storage_unlimited")}
              </span>
            </div>
          ) : (
            <p className="truncate text-[17px] font-semibold leading-[1.3] text-[var(--um-ink-muted)]">
              {t("workspace.home.kpi_storage_unlimited")}
            </p>
          )}
        </KpiCell>
      );
    },
  };
}

/** Overview duplicate of the storage KPI. Default-off; kept so saved layouts still resolve `core:storage-quota`. */
export function makeStorageQuotaWidget(input: {
  quota: HomeQuotaSnapshot | null;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  t: HomeTFn;
}): CoreHomeWidgetDefinition {
  const { quota, loading, error, onRetry, t } = input;
  return {
    id: "core:storage-quota",
    titleKey: "workspace.home.widget_storage_title",
    icon: <HardDrive className="h-3.5 w-3.5" />,
    defaultSize: "1x1",
    defaultEnabled: false,
    render: () => (
      <PaperCard
        testId="section-storage-quota"
        title={t("workspace.home.widget_storage_title")}
        linkTo="/workspace/settings?tab=quota"
        linkLabel={t("workspace.home.view_all")}
      >
        <div className="pt-3">
          {loading ? (
            <div aria-hidden="true" className={cn(wsSkeleton, "h-10 w-full")} />
          ) : error ? (
            <SectionError testId="storage-quota-error" onRetry={onRetry} />
          ) : quota && quota.quota_bytes > 0 ? (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-2xl font-semibold tabular-nums text-[var(--um-ink)]">
                  {formatBytes(quota.used_bytes)}
                </span>
                <span className="text-xs tabular-nums text-[var(--um-ink-muted)]">
                  {t("workspace.home.kpi_storage_of")}{" "}
                  {formatBytes(quota.quota_bytes)}
                </span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--um-surface-subtle)]">
                <div
                  className="h-full rounded-full bg-[var(--um-ink-secondary)] transition-[width]"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round((quota.used_bytes / quota.quota_bytes) * 100),
                    )}%`,
                  }}
                />
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <p className="text-lg font-semibold text-[var(--um-ink)]">
                {t("workspace.home.widget_storage_unlimited")}
              </p>
              {quota && (
                <p className="text-xs tabular-nums text-[var(--um-ink-muted)]">
                  {t("workspace.home.widget_storage_used")}:{" "}
                  {formatBytes(quota.used_bytes)}
                </p>
              )}
            </div>
          )}
        </div>
      </PaperCard>
    ),
  };
}
