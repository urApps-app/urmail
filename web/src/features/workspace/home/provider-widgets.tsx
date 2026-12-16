import { workspaceKeys } from "@/lib/query/workspace-keys";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import { mailboxRequest } from "@/features/mailbox/mailbox-api";
import { cn } from "@/lib/utils";
import { PluginIcon } from "../components/plugin-icon";
import { wsIconBtn, wsSkeleton } from "../components/vellum";
import { useWorkspaceTheme } from "../workspace-theme-context";
import type {
  CoreHomeWidgetDefinition,
  HomeWidgetSize,
} from "./workspace-home-widgets";

interface ProviderWidget {
  plugin_id: string;
  id: string;
  name: string;
  size: HomeWidgetSize;
  refresh_seconds?: number;
}
interface WidgetData {
  title: string;
  count?: number;
  icon?: string;
  items?: { title: string; count?: number; icon?: string; link?: string }[];
}

/** Polling bounds for plugin-provided widgets. */
const WIDGET_REFRESH_MIN_SECONDS = 15;
const WIDGET_REFRESH_MAX_SECONDS = 3600;

/**
 * Clamp a plugin-controlled refresh_seconds into a safe polling interval:
 * a value of 1 would poll every second and a value above ~2^31 ms overflows
 * the browser timer delay down to ~0, both letting one widget manifest
 * monopolize the browser, the API and the plugin host. (F-4b2c8ef472)
 */
export function clampedWidgetRefreshMs(
  refreshSeconds: number | undefined | null,
): number | false {
  const raw = Number(refreshSeconds);
  if (!Number.isFinite(raw) || raw <= 0) return false;
  const clamped = Math.min(
    WIDGET_REFRESH_MAX_SECONDS,
    Math.max(WIDGET_REFRESH_MIN_SECONDS, Math.floor(raw)),
  );
  return clamped * 1000;
}

function ProviderWidgetCard({
  widget,
  mailbox,
}: {
  widget: ProviderWidget;
  mailbox: string;
}) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: [
      ...workspaceKeys.appContributions(mailbox),
      "widget",
      widget.plugin_id,
      widget.id,
    ],
    queryFn: ({ signal }) =>
      mailboxRequest<WidgetData>(
        `/api/v1/workspace/widgets/${encodeURIComponent(widget.plugin_id)}/${encodeURIComponent(widget.id)}`,
        { signal },
      ),
    refetchInterval: clampedWidgetRefreshMs(widget.refresh_seconds),
    retry: false,
  });
  const data = query.isError ? undefined : query.data;
  return (
    <section className="h-full px-5 py-4 text-[var(--um-ink)]">
      <header className="flex items-center gap-2">
        {data?.icon && <PluginIcon name={data.icon} />}
        <h3 className="flex-1 truncate text-xs font-medium text-[var(--um-ink-muted)]">
          {data?.title || widget.name || widget.id}
        </h3>
        <button
          type="button"
          aria-label={t("action.refresh")}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
          className={cn(wsIconBtn, "h-7 w-7")}
        >
          <RefreshCw
            className={cn("h-3.5 w-3.5", query.isFetching && "animate-spin")}
          />
        </button>
      </header>
      {query.isPending && (
        <div role="status" className="mt-2 space-y-1.5">
          <div aria-hidden="true" className={cn(wsSkeleton, "h-6 w-16")} />
          <span className="sr-only">{t("common.loading")}</span>
        </div>
      )}
      {query.isError && (
        <p role="alert" className="mt-2 text-xs text-[var(--um-danger-text)]">
          {t("error.PLUGIN_REQUEST_FAILED")}
        </p>
      )}
      {data?.count !== undefined && (
        <p className="mt-1.5 text-2xl font-semibold leading-tight tracking-[-0.02em] tabular-nums">
          {data.count}
        </p>
      )}
      {!!data?.items?.length && (
        <ul className="mt-2 divide-y divide-[var(--um-border)]">
          {data.items.map((item, i) => (
            <li key={i} className="flex items-center gap-2 py-1.5 text-[13px]">
              {item.icon && <PluginIcon name={item.icon} />}
              {item.link ? (
                <Link
                  className="flex-1 truncate text-[var(--um-ink)] underline underline-offset-4 hover:text-[var(--um-ink-emphasis)]"
                  to={item.link}
                >
                  {item.title}
                </Link>
              ) : (
                <span className="flex-1 truncate">{item.title}</span>
              )}
              {item.count !== undefined && (
                <span className="shrink-0 text-xs tabular-nums text-[var(--um-ink-muted)]">
                  {item.count}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function useProviderWidgets(mailbox: string) {
  const disabled = useWorkspaceTheme()?.safeMode?.active === true;
  const { data, isError } = useQuery({
    queryKey: [...workspaceKeys.appContributions(mailbox), "widgets"],
    queryFn: ({ signal }) =>
      mailboxRequest<{ widgets: ProviderWidget[] }>(
        "/api/v1/workspace/widgets",
        { signal },
      ),
    enabled: Boolean(mailbox) && !disabled,
    retry: false,
    staleTime: 10_000,
  });
  return useMemo<CoreHomeWidgetDefinition[]>(
    () =>
      disabled || isError
        ? []
        : (data?.widgets ?? []).map((widget) => ({
            id: `plugin:${widget.plugin_id}/${widget.id}`,
            titleKey: `plugin.${widget.plugin_id}.widget.${widget.id}`,
            titleFallback: widget.name
              ? widget.name + " · " + widget.id
              : widget.id,
            slot: "kpi",
            defaultSize: widget.size,
            render: () => (
              <ProviderWidgetCard widget={widget} mailbox={mailbox} />
            ),
          })),
    [data, disabled, isError, mailbox],
  );
}
