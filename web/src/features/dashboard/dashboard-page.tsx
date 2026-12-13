import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  AtSign,
  Globe,
  HardDrive,
  Mail,
  RefreshCw,
  SendHorizontal,
  ServerCog,
  Sparkles,
} from "lucide-react";
import { useOptionalAuth } from "@/app/auth-context";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { formatBytes } from "@/lib/format-bytes";
import { formatH23DateTime } from "@/lib/format-h23";
import { consoleQueryKeys } from "@/lib/query/keys";
import { InlineAlert, PageHeader, StatCard } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { AttentionCards } from "./attention-cards";
import {
  deriveOverviewModel,
  formatPlatformVersion,
  type ConsoleOverviewResponse,
} from "./overview-model";
import { RecentActivity } from "./recent-activity";
import { StatusStrip } from "./status-strip";

export function DashboardPage() {
  const { t } = useTranslation();
  const auth = useOptionalAuth();
  const errorMessage = useApiErrorMessage();

  const canDomains = auth
    ? auth.hasAnyPermission("domains:read", "domains:write")
    : true;
  const canMailboxes = auth
    ? auth.hasAnyPermission("mailboxes:read", "mailboxes:write")
    : true;
  const canAliases = auth
    ? auth.hasAnyPermission("aliases:read", "aliases:write")
    : true;
  const canDelivery = auth
    ? auth.hasAnyPermission("delivery:read", "delivery:manage")
    : false;
  const canSystem = auth
    ? auth.hasAnyPermission("system:read", "system:manage")
    : false;
  const canBackup = auth
    ? auth.hasAnyPermission("backup:read", "backup:manage")
    : false;
  const canReadAudit = auth
    ? auth.hasAnyPermission("audit:read", "audit:export")
    : false;

  const [setupDismissed, setSetupDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("urmail_setup_wizard_skipped") === "1";
    } catch {
      return false;
    }
  });

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: consoleQueryKeys.overview,
    queryFn: ({ signal }) =>
      request<ConsoleOverviewResponse>("/api/v1/console/overview", { signal }),
    staleTime: 30_000,
  });

  const handleDismissSetup = () => {
    try {
      window.localStorage.setItem("urmail_setup_wizard_skipped", "1");
    } catch {
      // ignore storage errors
    }
    setSetupDismissed(true);
  };

  const model = deriveOverviewModel(
    data,
    { canDomains, canDelivery, canSystem },
    t,
    isLoading,
  );

  const quickActionClass =
    "group flex items-center justify-between gap-2 rounded-md px-3 py-2 text-xs font-medium text-foreground/90 transition-colors hover:bg-muted/50 hover:text-foreground";

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("page.dashboard.title", { defaultValue: "总览" })}
        description={t("page.dashboard.subtitle", {
          defaultValue:
            "实时掌握邮件平台服务健康、资产规模、投递态势与安全审计",
        })}
        badge={
          data?.platform?.version ? (
            <Badge
              variant="outline"
              className="font-mono text-[11px] font-normal tabular-nums border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))]"
            >
              {formatPlatformVersion(data.platform.version)}
            </Badge>
          ) : undefined
        }
        actions={
          <>
            {data?.needs_setup && setupDismissed && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => setSetupDismissed(false)}
              >
                <Sparkles className="h-3.5 w-3.5 mr-1.5" />
                {t("page.dashboard.onboarding_title", {
                  defaultValue: "开箱配置检查清单",
                })}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 px-2.5 text-xs"
              disabled={isFetching}
              onClick={() => void refetch()}
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5 mr-1.5",
                  isFetching && "animate-spin",
                )}
              />
              {t("action.refresh", { defaultValue: "刷新" })}
            </Button>
          </>
        }
      />

      {error && (
        <InlineAlert
          variant="destructive"
          message={errorMessage(error)}
          action={
            <Button size="sm" variant="outline" onClick={() => void refetch()}>
              {t("action.retry")}
            </Button>
          }
        />
      )}

      <StatusStrip
        loading={isLoading}
        dbOk={model.dbOk}
        dbTone={model.dbTone}
        agentStatus={model.agentStatus}
        agentTone={model.agentTone}
        appliedGeneration={model.appliedGeneration}
        runtimeCellTone={model.runtimeCellTone}
        canDelivery={canDelivery}
        deliveryRateText={model.deliveryRateText}
        deliveryTone={model.deliveryTone}
        queueDepth={model.queueDepth}
        queueTone={model.queueTone}
        mailFlowCellTone={model.mailFlowCellTone}
        canSystem={canSystem}
        canDomains={canDomains}
        certWarnings={model.certWarnings}
        certTone={model.certTone}
        domainsAttention={model.domainsAttention}
        dnsTone={model.dnsTone}
        securityCellTone={model.securityCellTone}
        canBackup={canBackup}
        backupState={model.backupState}
        backupTone={model.backupTone}
        backupFinishedAt={model.backupFinishedAt}
        backupStartedAt={model.backupStartedAt}
        backupBytes={model.backupBytes}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8 space-y-5">
          <AttentionCards
            loading={isLoading}
            items={model.attentionItems}
            needsSetup={Boolean(data?.needs_setup)}
            setupDismissed={setupDismissed}
            onDismissSetup={handleDismissSetup}
            domainsTotal={data?.assets?.domains_total ?? 0}
            domainsActive={data?.assets?.domains_active ?? 0}
            mailboxesTotal={data?.assets?.mailboxes_total ?? 0}
          />

          {canReadAudit && (
            <RecentActivity loading={isLoading} entries={data?.recent_audits} />
          )}
        </div>

        <div className="lg:col-span-4 space-y-5">
          <div className="grid grid-cols-2 gap-4">
            <StatCard
              title={t("page.dashboard.domains", { defaultValue: "绑定域名" })}
              value={
                isLoading
                  ? "—"
                  : `${data?.assets?.domains_active ?? 0} / ${data?.assets?.domains_total ?? 0}`
              }
              icon={Globe}
              status={model.domainsStatus}
              to={canDomains ? "/console/domains" : undefined}
              hint={
                isLoading ? null : (data?.assets?.domains_pending ?? 0) > 0 ? (
                  <span>
                    {data?.assets?.domains_pending}{" "}
                    {t("status.pending", { defaultValue: "待验证" })}
                  </span>
                ) : (
                  <span>
                    {t("console.ops.active_total", {
                      defaultValue: "活跃 / 总计",
                    })}
                  </span>
                )
              }
            />

            <StatCard
              title={t("page.dashboard.mailboxes", {
                defaultValue: "邮箱账号",
              })}
              value={
                isLoading
                  ? "—"
                  : `${data?.assets?.mailboxes_active ?? 0} / ${data?.assets?.mailboxes_total ?? 0}`
              }
              icon={Mail}
              status={model.mailboxesStatus}
              to={canMailboxes ? "/console/mailboxes" : undefined}
              hint={
                isLoading ? null : (
                  <span>
                    {t("console.ops.active_total", {
                      defaultValue: "活跃 / 总计",
                    })}
                  </span>
                )
              }
            />

            <StatCard
              title={t("layout.aliases", { defaultValue: "别名" })}
              value={isLoading ? "—" : (data?.assets?.aliases_total ?? 0)}
              icon={AtSign}
              to={canAliases ? "/console/aliases" : undefined}
              hint={
                isLoading ? null : (
                  <span>
                    {t("console.ops.aliases_hint", {
                      defaultValue: "邮件转发与别名",
                    })}
                  </span>
                )
              }
            />

            <StatCard
              title={t("page.usage.storage", { defaultValue: "存储占用" })}
              value={
                isLoading ? "—" : formatBytes(data?.assets?.storage_bytes_used)
              }
              icon={HardDrive}
              hint={
                data?.assets?.storage_measured_at
                  ? formatH23DateTime(data.assets.storage_measured_at)
                  : t("page.usage.unknown")
              }
            />
          </div>

          <Card className="bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)]">
            <CardHeader className="px-4 py-3.5 border-b border-[var(--console-border,var(--border))] space-y-0.5">
              <CardTitle className="text-[15px] font-semibold tracking-tight">
                {t("page.dashboard.quick_actions", {
                  defaultValue: "常用快捷入口",
                })}
              </CardTitle>
              <CardDescription className="text-xs">
                {t("page.dashboard.quick_actions_desc", {
                  defaultValue: "快速前往高频管理与运维功能",
                })}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-2 space-y-0.5">
              {canDomains && (
                <Link to="/console/domains" className={quickActionClass}>
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Globe className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="truncate">
                      {t("page.dashboard.add_domain", {
                        defaultValue: "添加域名",
                      })}
                    </span>
                  </span>
                  <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground/70 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground" />
                </Link>
              )}
              {canMailboxes && (
                <Link to="/console/mailboxes" className={quickActionClass}>
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Mail className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="truncate">
                      {t("page.dashboard.create_mailbox", {
                        defaultValue: "创建邮箱",
                      })}
                    </span>
                  </span>
                  <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground/70 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground" />
                </Link>
              )}
              {canDelivery && (
                <Link to="/console/delivery" className={quickActionClass}>
                  <span className="flex items-center gap-2.5 min-w-0">
                    <SendHorizontal className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="truncate">
                      {t("console.ops.queue", { defaultValue: "投递队列" })}
                    </span>
                  </span>
                  <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground/70 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground" />
                </Link>
              )}
              {canSystem && (
                <Link
                  to="/console/system?tab=diagnostics"
                  className={quickActionClass}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <ServerCog className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="truncate">
                      {t("nav.system", { defaultValue: "系统设置与诊断" })}
                    </span>
                  </span>
                  <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground/70 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground" />
                </Link>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
