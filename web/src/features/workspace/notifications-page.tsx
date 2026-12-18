import { useMemo, useState } from "react";
import { Bell, CheckCheck, Lock, SlidersHorizontal } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  getMailboxAddress,
  mailboxRequest,
} from "@/features/mailbox/mailbox-api";
import {
  vellumCard,
  wsBadgeNeutral,
  wsBtnSecondarySm,
  wsSkeleton,
} from "./components/vellum";
import { WorkspacePageHeader } from "./components/workspace-page-header";
import { WorkspaceSegmentedControl } from "./components/segmented-control";
import { useDocumentTitle } from "./components/use-document-title";
import { NotificationBell } from "./notification-bell";
import { NotificationRow } from "./notification-row";

export { NotificationBell };

const base = "/api/v1/workspace/notifications";

const CORE_EVENT_ORDER: Record<string, number> = {
  "calendar.invitation": 0,
  "task.assigned": 1,
  "task.due": 2,
  "note.comment": 3,
  "security.alert": 4,
};

type NotificationTab = "feed" | "preferences";

interface Notice {
  id: number;
  source_app: string;
  type_id: string;
  title_key: string;
  body_key?: string;
  params: Record<string, unknown>;
  link?: string;
  created_unix: number;
  read_unix?: number;
}

interface Preference {
  source_app: string;
  type_id: string;
  channel: string;
  channel_label?: string;
  enabled: boolean;
  mandatory: boolean;
}

interface PreferenceUpdatePayload {
  source_app: string;
  type_id: string;
  channel: string;
  enabled: boolean;
}

interface ChannelColumn {
  id: string;
  label: string;
}

interface EventMatrixRow {
  key: string;
  source_app: string;
  type_id: string;
  mandatoryInapp: boolean;
  cells: Record<string, Preference>;
}

function humanizeChannelToken(raw: string): string {
  return raw
    .trim()
    .split(/[-_/:.\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function resolveExternalChannelLabel(channel: string, label?: string): string {
  const trimmed = label?.trim();
  if (trimmed) return trimmed;
  const withoutPrefix = channel.startsWith("plugin:")
    ? channel.slice("plugin:".length)
    : channel;
  const slashIndex = withoutPrefix.indexOf("/");
  if (slashIndex >= 0) {
    const channelPart = withoutPrefix.slice(slashIndex + 1);
    const pluginPart = withoutPrefix.slice(0, slashIndex);
    return (
      humanizeChannelToken(channelPart) || humanizeChannelToken(pluginPart)
    );
  }
  return humanizeChannelToken(withoutPrefix);
}

function buildPreferenceMatrix(
  prefs: Preference[],
  inappLabel: string,
): { columns: ChannelColumn[]; rows: EventMatrixRow[] } {
  const filtered = prefs.filter(
    (pref) =>
      pref.source_app !== "core:mail" && pref.type_id !== "mail.received",
  );
  if (filtered.length === 0) {
    return { columns: [], rows: [] };
  }

  const columns: ChannelColumn[] = [];
  const seenChannels = new Set<string>();
  const hasInapp = filtered.some((pref) => pref.channel === "inapp");
  if (hasInapp) {
    columns.push({ id: "inapp", label: inappLabel });
    seenChannels.add("inapp");
  }
  for (const pref of filtered) {
    if (seenChannels.has(pref.channel)) continue;
    seenChannels.add(pref.channel);
    columns.push({
      id: pref.channel,
      label: resolveExternalChannelLabel(pref.channel, pref.channel_label),
    });
  }

  const rowMap = new Map<string, EventMatrixRow>();
  for (const pref of filtered) {
    const key = `${pref.source_app}:${pref.type_id}`;
    let row = rowMap.get(key);
    if (!row) {
      row = {
        key,
        source_app: pref.source_app,
        type_id: pref.type_id,
        mandatoryInapp: false,
        cells: {},
      };
      rowMap.set(key, row);
    }
    row.cells[pref.channel] = pref;
    if (pref.channel === "inapp" && pref.mandatory) {
      row.mandatoryInapp = true;
    }
  }

  const rows = Array.from(rowMap.values()).sort((a, b) => {
    const orderA = CORE_EVENT_ORDER[a.type_id] ?? 100;
    const orderB = CORE_EVENT_ORDER[b.type_id] ?? 100;
    return orderA - orderB;
  });

  return { columns, rows };
}

export function NotificationsPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const prefs = location.pathname.endsWith("/preferences");
  const activeTab: NotificationTab = prefs ? "preferences" : "feed";
  const [unread, setUnread] = useState(false);
  const scope = (getMailboxAddress() || "").toLowerCase();
  const client = useQueryClient();

  useDocumentTitle(
    prefs
      ? t("workspace.notifications.preferences")
      : t("workspace.notifications.title"),
  );

  const inbox = useInfiniteQuery({
    queryKey: ["workspace", "notification-feed", scope, unread],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      mailboxRequest<{ items: Notice[] }>(
        base + `?before_id=${pageParam}&limit=30&unread=${unread}`,
        { signal },
      ),
    getNextPageParam: (page) =>
      page.items.length === 30 ? page.items[29].id : undefined,
    enabled: !prefs,
  });

  const preferences = useQuery({
    queryKey: ["workspace", "notification-preferences", scope],
    queryFn: ({ signal }) =>
      mailboxRequest<{ preferences: Preference[] }>(base + "/preferences", {
        signal,
      }),
    enabled: prefs,
  });

  const mark = useMutation({
    mutationFn: (id: number) =>
      mailboxRequest(base + `/${id}/read`, { method: "PATCH" }),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({
          queryKey: ["workspace", "notification-feed", scope],
        }),
        client.invalidateQueries({
          queryKey: ["workspace", "notification-unread", scope],
        }),
      ]),
  });

  const latestUnread = useQuery({
    queryKey: ["workspace", "notification-unread", scope],
    queryFn: ({ signal }) =>
      mailboxRequest<{ items: { id: number }[] }>(
        base + "?unread=true&limit=1",
        { signal },
      ),
    enabled: !prefs,
    staleTime: 30_000,
  });
  const markAll = useMutation({
    mutationFn: ({
      through,
      operation,
    }: {
      through: number;
      mailbox: string;
      operation: string;
    }) =>
      mailboxRequest(base + "/read-all", {
        method: "PATCH",
        body: { through_id: through, operation_id: operation },
      }),
    retry: false,
    onSettled: (_data, _error, { mailbox }) =>
      Promise.all([
        client.invalidateQueries({
          queryKey: ["workspace", "notification-feed", mailbox],
        }),
        client.invalidateQueries({
          queryKey: ["workspace", "notification-unread", mailbox],
        }),
      ]),
  });

  const update = useMutation({
    mutationFn: (pref: PreferenceUpdatePayload) =>
      mailboxRequest(base + "/preferences", { method: "PUT", body: pref }),
    onSuccess: () =>
      client.invalidateQueries({
        queryKey: ["workspace", "notification-preferences", scope],
      }),
  });

  const tabOptions = useMemo(
    () => [
      {
        value: "feed" as NotificationTab,
        label: t("workspace.notifications.title"),
        icon: <Bell className="h-3.5 w-3.5" />,
      },
      {
        value: "preferences" as NotificationTab,
        label: t("workspace.notifications.preferences"),
        icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
      },
    ],
    [t],
  );

  const inappLabel = t("workspace.notifications.inapp");
  const matrix = useMemo(
    () =>
      buildPreferenceMatrix(preferences.data?.preferences ?? [], inappLabel),
    [preferences.data?.preferences, inappLabel],
  );

  const items = useMemo(
    () => inbox.data?.pages.flatMap((page) => page.items) ?? [],
    [inbox.data?.pages],
  );
  const unreadItems = useMemo(
    () => items.filter((item) => !item.read_unix),
    [items],
  );
  const latestID = latestUnread.data?.items?.[0]?.id ?? 0;
  const horizon = items.reduce((max, item) => Math.max(max, item.id), latestID);
  const error =
    (prefs ? preferences.error : inbox.error) ||
    mark.error ||
    markAll.error ||
    update.error;

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <WorkspacePageHeader
        title={t("workspace.notifications.title")}
        contentMaxWidthClass="max-w-4xl"
        segmented={
          <WorkspaceSegmentedControl
            role="tablist"
            size="sm"
            ariaLabel={t("console.tabs_aria")}
            value={activeTab}
            onValueChange={(nextTab) =>
              navigate(
                nextTab === "preferences"
                  ? "/workspace/notifications/preferences"
                  : "/workspace/notifications",
              )
            }
            options={tabOptions}
          />
        }
        actions={
          !prefs ? (
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <Switch
                  id="notifications-only-unread"
                  checked={unread}
                  onCheckedChange={setUnread}
                />
                <label
                  htmlFor="notifications-only-unread"
                  className="cursor-pointer select-none text-[13px] text-[var(--um-ink-secondary)]"
                >
                  {t("workspace.notifications.only_unread")}
                </label>
              </div>
              {(unreadItems.length > 0 || latestID > 0) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={wsBtnSecondarySm}
                  disabled={markAll.isPending || mark.isPending}
                  onClick={() =>
                    markAll.mutate({
                      through: horizon,
                      mailbox: scope,
                      operation: crypto.randomUUID(),
                    })
                  }
                  data-testid="notifications-mark-all-read"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  {t("webmail_next.folder_mark_all_read")}
                </Button>
              )}
            </div>
          ) : undefined
        }
      />

      <div className="ws-view-enter px-4 py-5 md:px-6 md:py-6">
        <div className="mx-auto w-full max-w-4xl space-y-4">
          {error && (
            <p
              role="alert"
              className="rounded-[var(--um-radius-md)] border border-[var(--um-danger-border)] bg-[var(--um-danger-fill-soft)] px-3.5 py-2.5 text-xs text-[var(--um-danger-text)]"
            >
              {t("workspace.notifications.failed")}
            </p>
          )}
          {(prefs ? preferences.isLoading : inbox.isLoading) && (
            <div
              role="status"
              aria-label={t("common.loading")}
              className={cn(vellumCard, "space-y-3 p-5")}
            >
              <div className={cn(wsSkeleton, "h-12 w-full")} />
              <div className={cn(wsSkeleton, "h-12 w-full")} />
              <div className={cn(wsSkeleton, "h-12 w-full")} />
            </div>
          )}

          {prefs ? (
            <div className={cn(vellumCard, "overflow-hidden")}>
              {preferences.isSuccess && matrix.rows.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    icon={<SlidersHorizontal className="h-5 w-5" />}
                    title={t("workspace.notifications.empty")}
                    className="border-none bg-transparent"
                  />
                </div>
              ) : (
                matrix.rows.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-[var(--um-border)] bg-[var(--um-surface-subtle)]">
                          <th
                            scope="col"
                            className="px-5 py-3 text-left text-xs font-medium text-[var(--um-ink-muted)]"
                          >
                            {t("workspace.notifications.title")}
                          </th>
                          {matrix.columns.map((col) => (
                            <th
                              key={col.id}
                              scope="col"
                              className="whitespace-nowrap px-5 py-3 text-center text-xs font-medium text-[var(--um-ink-muted)]"
                            >
                              {col.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--um-border)]">
                        {matrix.rows.map((row) => {
                          const eventLabel = t(
                            "workspace.notifications." + row.type_id,
                            { defaultValue: row.type_id },
                          );
                          return (
                            <tr
                              key={row.key}
                              className="transition-colors hover:bg-[var(--um-row-hover)]"
                            >
                              <td className="px-5 py-3.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[13.5px] font-medium text-[var(--um-ink)]">
                                    {eventLabel}
                                  </span>
                                  {row.mandatoryInapp && (
                                    <span className={wsBadgeNeutral}>
                                      <Lock
                                        className="h-3 w-3"
                                        aria-hidden="true"
                                      />
                                      {t("workspace.notifications.mandatory")}
                                    </span>
                                  )}
                                </div>
                              </td>
                              {matrix.columns.map((col) => {
                                const cell = row.cells[col.id];
                                if (!cell) {
                                  return (
                                    <td
                                      key={col.id}
                                      className="px-5 py-3.5 text-center text-[var(--um-ink-disabled)]"
                                    >
                                      —
                                    </td>
                                  );
                                }
                                const locked =
                                  cell.channel === "inapp" && cell.mandatory;
                                return (
                                  <td
                                    key={col.id}
                                    className="px-5 py-3.5 text-center"
                                  >
                                    <div className="inline-flex items-center justify-center">
                                      <Switch
                                        checked={locked ? true : cell.enabled}
                                        disabled={locked || update.isPending}
                                        aria-label={`${eventLabel} · ${col.label}`}
                                        onCheckedChange={(checked) =>
                                          update.mutate({
                                            source_app: cell.source_app,
                                            type_id: cell.type_id,
                                            channel: cell.channel,
                                            enabled: checked,
                                          })
                                        }
                                      />
                                    </div>
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )
              )}
              <div className="flex items-center justify-end border-t border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-5 py-3">
                <Link
                  className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--um-ink-secondary)] underline-offset-4 transition-colors hover:text-[var(--um-ink)] hover:underline"
                  to="/workspace/apps"
                >
                  <SlidersHorizontal
                    className="h-3.5 w-3.5"
                    aria-hidden="true"
                  />
                  {t("workspace.notifications.bind")}
                </Link>
              </div>
            </div>
          ) : (
            <>
              {inbox.isSuccess && items.length === 0 && (
                <EmptyState
                  icon={<Bell className="h-5 w-5" />}
                  title={t("workspace.notifications.empty")}
                  className="rounded-[var(--um-radius-lg)] border-solid border-[var(--um-border)] bg-[var(--um-surface)] shadow-[var(--um-shadow-card)]"
                />
              )}
              {items.length > 0 && (
                <ul
                  className={cn(
                    vellumCard,
                    "divide-y divide-[var(--um-border)] overflow-hidden",
                  )}
                >
                  {items.map((item) => (
                    <NotificationRow
                      key={item.id}
                      item={item}
                      onMark={(id) => {
                        mark.mutate(id);
                      }}
                    />
                  ))}
                </ul>
              )}
              {inbox.hasNextPage && (
                <div className="flex justify-center">
                  <Button
                    variant="outline"
                    size="sm"
                    className={wsBtnSecondarySm}
                    disabled={inbox.isFetchingNextPage}
                    onClick={() => void inbox.fetchNextPage()}
                  >
                    {t("workspace.notifications.more")}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
