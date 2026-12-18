import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { type ColumnDef } from "@tanstack/react-table";
import { useTranslation } from "react-i18next";
import { Bell, Clock, Settings2, Users } from "lucide-react";
import { useOptionalAuth } from "@/app/auth-context";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { formatH23DateTime } from "@/lib/format-h23";
import { consoleQueryKeys } from "@/lib/query/keys";
import {
  ConsoleTabs,
  DataTable,
  InlineAlert,
  PageHeader,
  type ConsoleTabItem,
} from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { NotificationAdmin } from "@/features/platform/notification-admin";
import { ReminderPolicy } from "@/features/platform/reminder-policy";

type Notice = {
  id: number;
  message_key: string;
  params: Record<string, unknown>;
  channel: string;
  state: string;
  created_at: string;
  read_at?: string | null;
  domain?: string;
  alert_state?: "firing" | "resolved";
  occurrences?: number;
  unread_count?: number;
};

type NotifyTab = "logs" | "channels" | "reminders" | "member";

const MEMBER_POLICY_FALLBACK_LABELS: Record<
  string,
  { zh: string; en: string }
> = {
  "calendar.invite": {
    zh: "日历邀请",
    en: "Calendar invitation",
  },
  "mail.new": {
    zh: "新邮件提醒",
    en: "New mail",
  },
  "sync.notify_failed": {
    zh: "日程同步邀请发送失败",
    en: "Calendar sync invite failed",
  },
  "sync.notify_uncertain": {
    zh: "日程同步邀请结果待核",
    en: "Calendar sync invite uncertain",
  },
  "sync.scheduling_locked": {
    zh: "已连接日历通知已锁定",
    en: "Connected calendar scheduling locked",
  },
  "sync.scheduling_unverified": {
    zh: "外部日历可能重复发邀",
    en: "External calendar scheduling unverified",
  },
};

const MEMBER_POLICY_SOURCE_FALLBACKS: Record<
  string,
  { zh: string; en: string }
> = {
  calendar: { zh: "日历", en: "Calendar" },
  mail: { zh: "邮件", en: "Mail" },
  notes: { zh: "笔记", en: "Notes" },
  tasks: { zh: "任务", en: "Tasks" },
  security: { zh: "安全", en: "Security" },
};

const MEMBER_POLICY_HINT_FALLBACKS: Record<string, { zh: string; en: string }> =
  {
    "calendar.invite": {
      zh: "收到新的日程邀请或会议变更时推送站内通知。",
      en: "Notify members in-app when a calendar invitation or update arrives.",
    },
    "mail.new": {
      zh: "收件箱收到新邮件时推送站内提醒。",
      en: "Notify members in-app when new mail arrives.",
    },
    "mail.received": {
      zh: "收件箱收到新邮件时推送站内提醒。",
      en: "Notify members in-app when new mail arrives.",
    },
    "security.alert": {
      zh: "账号异常登录、密码变更或安全风控触发时向成员发送高优先级告警。",
      en: "Send high-priority alerts for suspicious sign-ins, password changes, or security events.",
    },
    "note.comment": {
      zh: "共享笔记收到新评论或提及提醒时推送站内通知。",
      en: "Notify members when a shared note receives a new comment or mention.",
    },
    "task.assigned": {
      zh: "任务被指派给成员时推送站内通知。",
      en: "Notify members when a task is assigned to them.",
    },
    "task.due": {
      zh: "待办任务临近截止时间时推送站内提醒。",
      en: "Notify members when a task approaches its due time.",
    },
  };

export function NotificationsPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const errorMessage = useApiErrorMessage();
  const auth = useOptionalAuth();
  const canManage = auth ? auth.hasPermission("notifications:manage") : false;

  const canManageMember = Boolean(auth?.hasPermission("plugins:write"));
  const rawTab = searchParams.get("tab") as NotifyTab | null;
  const activeTab: NotifyTab =
    rawTab &&
    ((rawTab === "member" && canManageMember) ||
      ((rawTab === "channels" || rawTab === "reminders") && canManage))
      ? rawTab
      : "logs";

  const [before, setBefore] = useState(0);
  const [history, setHistory] = useState(false);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: consoleQueryKeys.notifications({
      before,
      history,
      tenant: auth?.currentTenant?.id,
      user: auth?.user?.id,
      scope: auth?.domainScope,
      domains: auth?.allowedDomainIds,
    }),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      if (before) params.set("before", String(before));
      if (history) params.set("history", "1");
      return request<{ notifications: Notice[] }>(
        `/api/v1/notifications${params.size ? `?${params}` : ""}`,
        { signal },
      );
    },
  });

  const rows = data?.notifications ?? [];
  const more = rows.length === 50;

  const tabs: ConsoleTabItem<NotifyTab>[] = [
    {
      id: "logs",
      label: t("notify.tab_logs", { defaultValue: "通知记录" }),
      icon: Bell,
    },
    {
      id: "channels",
      label: t("notify.tab_channels", { defaultValue: "告警与通知通道" }),
      icon: Settings2,
      hidden: !canManage,
    },
    {
      id: "reminders",
      label: t("notify.tab_reminders", { defaultValue: "提醒策略" }),
      icon: Clock,
      hidden: !canManage,
    },
    {
      id: "member",
      label: t("workspace.notifications.member_policy"),
      icon: Users,
      hidden: !canManageMember,
    },
  ];

  const columns: ColumnDef<Notice, unknown>[] = [
    {
      id: "message",
      header: t("notify.col_message", { defaultValue: "通知内容" }),
      cell: ({ row: { original: notice } }) => {
        if (!notice.alert_state) {
          return (
            <span className="text-sm text-foreground whitespace-normal">
              {t(notice.message_key, notice.params)}
            </span>
          );
        }
        const count = notice.occurrences ?? 1;
        return (
          <div className="space-y-1.5 whitespace-normal">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={
                  notice.alert_state === "resolved" ? "success" : "warning"
                }
              >
                {t(`notify.alert_state.${notice.alert_state}`)}
              </Badge>
              <span className="text-sm font-medium">
                {t("notify.alert.onboarding_requires_review")}
              </span>
              <span className="break-all">{notice.domain}</span>
            </div>
            {notice.alert_state === "firing" && (
              <p className="text-sm">{t(notice.message_key, notice.params)}</p>
            )}
            <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
              {count > 1 ? (
                <>
                  <span>{t("notify.occurrences", { count })}</span>
                  <span>
                    {t("notify.unread_count", { count: notice.unread_count })}
                  </span>
                </>
              ) : (
                <span>
                  {notice.read_at ? t("notify.read") : t("notify.unread")}
                </span>
              )}
            </div>
          </div>
        );
      },
    },
    {
      id: "channel",
      header: t("notify.col_channel", { defaultValue: "通道" }),
      cell: ({ row }) => (
        <Badge variant="outline">
          {t(`notify.channel.${row.original.channel}`)}
        </Badge>
      ),
    },
    {
      id: "state",
      header: t("page.dashboard.status", { defaultValue: "状态" }),
      cell: ({ row }) => {
        const s = row.original.state;
        const variant =
          s === "delivered" || s === "sent"
            ? "success"
            : s === "failed" || s === "blocked"
              ? "destructive"
              : s === "pending" || s === "uncertain"
                ? "warning"
                : "secondary";
        return <Badge variant={variant}>{t(`notify.state.${s}`)}</Badge>;
      },
    },
    {
      id: "created_at",
      header: history ? t("common.created_at") : t("notify.last_notice"),
      cell: ({ row }) => (
        <span className="text-xs text-[var(--console-ink-muted,var(--muted-foreground))] tabular-nums">
          {formatH23DateTime(row.original.created_at)}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-6 console-view-enter">
      <PageHeader
        title={t("notify.title")}
        description={t("notify.subtitle", {
          defaultValue: "系统告警记录、通知通道配置与到期提醒策略。",
        })}
      />

      <ConsoleTabs
        tabs={tabs}
        value={activeTab}
        onChange={(next) => setSearchParams({ tab: next }, { replace: true })}
        ariaLabel={t("notify.title")}
      />

      {activeTab === "logs" && (
        <div className="space-y-3 console-view-enter">
          {error && (
            <InlineAlert
              variant="destructive"
              message={errorMessage(error)}
              action={
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 console-press"
                  onClick={() => void refetch()}
                >
                  {t("action.retry")}
                </Button>
              }
            />
          )}

          <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
            <Switch
              checked={history}
              onCheckedChange={(next) => {
                setBefore(0);
                setHistory(next);
              }}
            />
            {t("notify.raw_history")}
          </label>
          <DataTable
            columns={columns}
            data={rows}
            getRowId={(n) => String(n.id)}
            loading={isLoading}
            emptyIcon={<Bell className="h-5 w-5" />}
            emptyTitle={t("notify.empty")}
          />

          {(before > 0 || more) && (
            <div className="flex items-center justify-end gap-1.5">
              {before > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 console-press"
                  onClick={() => setBefore(0)}
                  disabled={isFetching}
                >
                  {t("notify.latest")}
                </Button>
              )}
              {more && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 console-press"
                  onClick={() => setBefore(rows[rows.length - 1].id)}
                  disabled={isFetching}
                >
                  {t("notify.older")}
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === "member" && <MemberPolicy />}
      {activeTab === "channels" && canManage && <NotificationAdmin />}
      {activeTab === "reminders" && canManage && <ReminderPolicy />}
    </div>
  );
}

interface MemberPolicyRow {
  source_app: string;
  type_id: string;
  default_inapp: boolean;
  mandatory_inapp: boolean;
}

function MemberPolicy() {
  const { t, i18n } = useTranslation();
  const isZh = (i18n?.language ?? "zh-CN").toLowerCase().startsWith("zh");
  const client = useQueryClient();
  const key = ["console", "member-notification-policy"];
  const path = "/api/v1/workspace/notification-policy";
  const policies = useQuery({
    queryKey: key,
    queryFn: () => request<{ policies: MemberPolicyRow[] }>(path),
  });
  const save = useMutation({
    mutationFn: (row: MemberPolicyRow) =>
      request(path, { method: "PUT", body: row }),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });

  const resolveTypeLabel = (typeId: string) => {
    const pluralKey = `workspace.notifications.${typeId}`;
    const fallback = MEMBER_POLICY_FALLBACK_LABELS[typeId];
    if (i18n?.exists && i18n.exists(pluralKey)) {
      return t(pluralKey);
    }
    return t(pluralKey, {
      defaultValue: fallback ? (isZh ? fallback.zh : fallback.en) : typeId,
    });
  };

  const resolveTypeHint = (typeId: string) => {
    const singularKey = `workspace.notification.${typeId}`;
    if (i18n?.exists && i18n.exists(singularKey)) {
      return t(singularKey);
    }
    const fallback = MEMBER_POLICY_HINT_FALLBACKS[typeId];
    if (fallback) {
      return isZh ? fallback.zh : fallback.en;
    }
    return null;
  };

  const resolveSourceLabel = (sourceApp: string) => {
    const short = sourceApp.startsWith("core:")
      ? sourceApp.slice("core:".length)
      : sourceApp;
    const sourceKey = `workspace.notifications.source.${short}`;
    if (i18n?.exists && i18n.exists(sourceKey)) {
      return t(sourceKey);
    }
    const fallback = MEMBER_POLICY_SOURCE_FALLBACKS[short];
    if (fallback) {
      return isZh ? fallback.zh : fallback.en;
    }
    return short;
  };

  return (
    <div className="space-y-4 console-view-enter">
      {(policies.error || save.error) && (
        <InlineAlert
          variant="destructive"
          message={t("workspace.notifications.failed")}
        />
      )}

      <Card className="bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)]">
        <CardContent className="p-0">
          {policies.isLoading ? (
            <div className="divide-y divide-[var(--console-border,var(--border))]">
              {Array.from({ length: 5 }).map((_, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between gap-4 px-5 py-3.5 console-skeleton-fade"
                >
                  <div className="space-y-1.5">
                    <div className="h-4 w-36 rounded bg-[var(--console-surface-subtle,var(--muted))]" />
                    <div className="h-3 w-24 rounded bg-[var(--console-surface-subtle,var(--muted))]" />
                  </div>
                  <div className="h-5 w-24 rounded bg-[var(--console-surface-subtle,var(--muted))]" />
                </div>
              ))}
            </div>
          ) : (
            <div className="divide-y divide-[var(--console-border,var(--border))]">
              {policies.data?.policies.map((row) => {
                const hint = resolveTypeHint(row.type_id);
                const isSecurityAlert =
                  row.source_app === "core:security" &&
                  row.type_id === "security.alert";
                const defaultSwitchId = `member-policy-default-${row.source_app}-${row.type_id}`;
                const mandatorySwitchId = `member-policy-mandatory-${row.source_app}-${row.type_id}`;

                return (
                  <div
                    key={row.source_app + row.type_id}
                    className="flex flex-col gap-3 px-5 py-3.5 transition-colors hover:bg-[var(--console-surface-hover,var(--accent))] sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-medium text-foreground">
                          {resolveTypeLabel(row.type_id)}
                        </p>
                        <Badge
                          variant="secondary"
                          className="text-[11px] font-normal"
                        >
                          {resolveSourceLabel(row.source_app)}
                        </Badge>
                      </div>
                      {hint && (
                        <p className="text-xs text-[var(--console-ink-secondary,var(--muted-foreground))] leading-relaxed">
                          {hint}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-5 shrink-0">
                      <label
                        htmlFor={defaultSwitchId}
                        className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none"
                      >
                        <Switch
                          id={defaultSwitchId}
                          checked={row.default_inapp || row.mandatory_inapp}
                          disabled={row.mandatory_inapp || save.isPending}
                          onCheckedChange={(checked) =>
                            save.mutate({ ...row, default_inapp: checked })
                          }
                        />
                        <span>
                          {t("workspace.notifications.default_inapp")}
                        </span>
                      </label>

                      {isSecurityAlert && (
                        <label
                          htmlFor={mandatorySwitchId}
                          className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none"
                        >
                          <Switch
                            id={mandatorySwitchId}
                            checked={row.mandatory_inapp}
                            disabled={save.isPending}
                            onCheckedChange={(checked) =>
                              save.mutate({ ...row, mandatory_inapp: checked })
                            }
                          />
                          <span>{t("workspace.notifications.mandatory")}</span>
                        </label>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
