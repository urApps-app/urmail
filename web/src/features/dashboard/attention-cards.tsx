import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Circle,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { AttentionItem } from "./overview-model";

export interface AttentionCardsProps {
  loading: boolean;
  items: AttentionItem[];
  needsSetup: boolean;
  setupDismissed: boolean;
  onDismissSetup: () => void;
  domainsTotal: number;
  domainsActive: number;
  mailboxesTotal: number;
}

export function AttentionCards({
  loading,
  items,
  needsSetup,
  setupDismissed,
  onDismissSetup,
  domainsTotal,
  domainsActive,
  mailboxesTotal,
}: AttentionCardsProps) {
  const { t } = useTranslation();

  return (
    <Card className="console-enter bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)]">
      <CardHeader className="px-5 py-3.5 border-b border-[var(--console-border,var(--border))] flex flex-row items-center justify-between space-y-0">
        <div className="space-y-0.5">
          <CardTitle className="text-[15px] font-semibold tracking-tight flex items-center gap-2">
            {items.length > 0 ? (
              <ShieldAlert className="h-4 w-4 text-[var(--console-status-warn-text)]" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-[var(--console-status-ok-text)]" />
            )}
            {t("console.ops.attention_card_title", {
              defaultValue: "告警与待办事项",
            })}
          </CardTitle>
          <CardDescription className="text-xs">
            {items.length > 0
              ? t("console.ops.attention_card_desc_issues", {
                  count: items.length,
                  defaultValue: `检测到 ${items.length} 项需要关注的运行状态或配置提醒`,
                })
              : t("console.ops.attention_card_desc_ok", {
                  defaultValue: "当前无未处理的系统告警或异常事件",
                })}
          </CardDescription>
        </div>
        {items.length > 0 && (
          <Badge variant="warning" className="tabular-nums text-[11px]">
            {items.length}
          </Badge>
        )}
      </CardHeader>
      <CardContent className="p-4 space-y-4">
        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-12 w-full console-skeleton-fade" />
            <Skeleton className="h-12 w-full console-skeleton-fade" />
          </div>
        ) : items.length === 0 && !needsSetup ? (
          <div className="flex items-center gap-2.5 rounded-md border border-[var(--console-status-ok-border)] bg-[var(--console-status-ok-fill)] px-3.5 py-2.5 text-xs font-medium text-[var(--console-status-ok-text)]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              {t("console.ops.all_clear_summary", {
                defaultValue:
                  "系统运行正常，核心服务、证书与投递通道均处于健康状态。",
              })}
            </span>
          </div>
        ) : (
          <div className="space-y-2">
            {items.map((item) => (
              <div
                key={item.id}
                className={cn(
                  "flex flex-col gap-2.5 rounded-md border px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between",
                  item.tone === "critical"
                    ? "border-[var(--console-status-danger-border)] bg-[var(--console-status-danger-fill)]"
                    : "border-[var(--console-status-warn-border)] bg-[var(--console-status-warn-fill)]",
                )}
              >
                <div className="min-w-0 space-y-0.5">
                  <div
                    className={cn(
                      "text-xs font-semibold flex items-center gap-1.5",
                      item.tone === "critical"
                        ? "text-[var(--console-status-danger-text)]"
                        : "text-[var(--console-status-warn-text)]",
                    )}
                  >
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{item.title}</span>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {item.description}
                  </p>
                </div>
                {item.to && item.actionLabel && (
                  <Button
                    asChild
                    size="sm"
                    variant="outline"
                    className="group console-press h-7 px-2.5 text-xs shrink-0 bg-[var(--console-surface,var(--background))]"
                  >
                    <Link to={item.to}>
                      {item.actionLabel}
                      <ArrowUpRight className="h-3.5 w-3.5 ml-1 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                    </Link>
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}

        {needsSetup && !setupDismissed && (
          <div className="rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-3.5 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold flex items-center gap-1.5 text-foreground">
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  {t("page.dashboard.onboarding_title", {
                    defaultValue: "开箱配置检查清单",
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("page.dashboard.onboarding_desc", {
                    defaultValue:
                      "完成以下关键步骤即可启用企业邮箱收发与团队协作服务。",
                  })}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-muted-foreground"
                  onClick={onDismissSetup}
                >
                  {t("setup.wizard.skip", { defaultValue: "暂隐藏" })}
                </Button>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {[
                {
                  done: domainsTotal > 0,
                  label: t("page.dashboard.step_add_domain", {
                    defaultValue: "1. 绑定主域名",
                  }),
                  to: "/console/domains",
                  external: false,
                },
                {
                  done: domainsActive > 0,
                  label: t("page.dashboard.step_verify_dns", {
                    defaultValue: "2. 完成 DNS 解析与开通",
                  }),
                  to: "/console/domains",
                  external: false,
                },
                {
                  done: mailboxesTotal > 0,
                  label: t("page.dashboard.step_create_mailbox", {
                    defaultValue: "3. 创建团队成员邮箱",
                  }),
                  to: "/console/mailboxes",
                  external: false,
                },
                {
                  done: false,
                  label: t("page.dashboard.step_backup_and_plugins", {
                    defaultValue: "4. 配置备份与插件（可选）",
                  }),
                  to: "/console/backup",
                  external: false,
                },
              ].map((step) => {
                const cardClass =
                  "group console-press flex items-center justify-between gap-2 rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] px-3 py-2 text-xs font-medium hover:border-[var(--console-border-strong,var(--border))]";
                const inner = (
                  <>
                    <span className="flex items-center gap-2 min-w-0">
                      {step.done ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--console-status-ok-text)] shrink-0" />
                      ) : (
                        <Circle className="h-3.5 w-3.5 text-muted-foreground/70 shrink-0" />
                      )}
                      <span className="truncate">{step.label}</span>
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground" />
                  </>
                );
                return step.external ? (
                  <a key={step.label} href={step.to} className={cardClass}>
                    {inner}
                  </a>
                ) : (
                  <Link key={step.label} to={step.to} className={cardClass}>
                    {inner}
                  </Link>
                );
              })}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
