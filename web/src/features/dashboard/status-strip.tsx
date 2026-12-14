import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Database,
  HardDriveDownload,
  SendHorizontal,
  ShieldCheck,
} from "lucide-react";
import { formatBytes } from "@/lib/format-bytes";
import { formatH23DateTime } from "@/lib/format-h23";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import type { StatusTone } from "./overview-model";

const DOT_TONE_CLASS: Record<StatusTone, string> = {
  healthy: "bg-[var(--console-status-ok)]",
  warning: "bg-[var(--console-status-warn)]",
  critical: "bg-[var(--console-status-danger)]",
  neutral: "bg-muted-foreground/50",
};

const CELL_TONE_CLASS: Record<StatusTone, string> = {
  healthy:
    "border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))]",
  warning:
    "border-[var(--console-status-warn-border)] bg-[var(--console-status-warn-fill)]",
  critical:
    "border-[var(--console-status-danger-border)] bg-[var(--console-status-danger-fill)]",
  neutral:
    "border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))]",
};

const VALUE_TONE_CLASS: Record<StatusTone, string> = {
  healthy: "text-foreground",
  warning: "text-[var(--console-status-warn-text)]",
  critical: "text-[var(--console-status-danger-text)]",
  neutral: "text-muted-foreground",
};

export interface StatusStripProps {
  loading: boolean;
  dbOk: boolean;
  dbTone: StatusTone;
  agentStatus: string;
  agentTone: StatusTone;
  appliedGeneration?: string;
  runtimeCellTone: StatusTone;
  canDelivery: boolean;
  deliveryRateText: string;
  deliveryTone: StatusTone;
  queueDepth: number | null | undefined;
  queueTone: StatusTone;
  mailFlowCellTone: StatusTone;
  canSystem: boolean;
  canDomains: boolean;
  certWarnings: number;
  certTone: StatusTone;
  domainsAttention: number;
  dnsTone: StatusTone;
  securityCellTone: StatusTone;
  canBackup: boolean;
  backupState?: string;
  backupTone: StatusTone;
  backupFinishedAt?: string;
  backupStartedAt?: string;
  backupBytes?: number;
}

export function StatusStrip({
  loading,
  dbOk,
  dbTone,
  agentStatus,
  agentTone,
  appliedGeneration,
  runtimeCellTone,
  canDelivery,
  deliveryRateText,
  deliveryTone,
  queueDepth,
  queueTone,
  mailFlowCellTone,
  canSystem,
  canDomains,
  certWarnings,
  certTone,
  domainsAttention,
  dnsTone,
  securityCellTone,
  canBackup,
  backupState,
  backupTone,
  backupFinishedAt,
  backupStartedAt,
  backupBytes,
}: StatusStripProps) {
  const { t } = useTranslation();

  return (
    <section
      aria-label={t("console.ops.health_strip", {
        defaultValue: "系统健康状态栏",
      })}
    >
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <Skeleton className="h-[88px] w-full rounded-lg console-skeleton-fade" />
          <Skeleton className="h-[88px] w-full rounded-lg console-skeleton-fade" />
          <Skeleton className="h-[88px] w-full rounded-lg console-skeleton-fade" />
          <Skeleton className="h-[88px] w-full rounded-lg console-skeleton-fade" />
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 console-stagger">
          <div
            className={cn(
              "rounded-lg border px-3.5 py-3 shadow-[var(--console-shadow-card,none)] flex flex-col justify-between gap-4",
              CELL_TONE_CLASS[runtimeCellTone],
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Database className="h-3.5 w-3.5 shrink-0" />
                {t("console.ops.group_runtime", {
                  defaultValue: "核心运行",
                })}
              </span>
              <span
                className={cn(
                  "h-2 w-2 rounded-full shrink-0",
                  DOT_TONE_CLASS[runtimeCellTone],
                )}
              />
            </div>
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full shrink-0",
                      DOT_TONE_CLASS[dbTone],
                    )}
                  />
                  {t("console.ops.db", { defaultValue: "数据库" })}
                </span>
                <span
                  className={cn(
                    "font-medium tabular-nums",
                    VALUE_TONE_CLASS[dbTone],
                  )}
                >
                  {dbOk
                    ? t("console.ops.all_healthy", { defaultValue: "正常" })
                    : t("console.ops.unhealthy", { defaultValue: "异常" })}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-muted-foreground truncate">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full shrink-0",
                      DOT_TONE_CLASS[agentTone],
                    )}
                  />
                  <span className="truncate">
                    {t("console.ops.agent", {
                      defaultValue: "配置同步 (Agent)",
                    })}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5 shrink-0">
                  <span
                    className={cn(
                      "font-medium tabular-nums",
                      VALUE_TONE_CLASS[agentTone],
                    )}
                  >
                    {t(`console.ops.agent_${agentStatus}`, {
                      defaultValue: agentStatus,
                    })}
                  </span>
                  {appliedGeneration && (
                    <span
                      title={appliedGeneration}
                      className="font-mono text-[11px] tabular-nums text-muted-foreground"
                    >
                      {appliedGeneration.slice(0, 8)}
                    </span>
                  )}
                </span>
              </div>
            </div>
          </div>

          {canDelivery && (
            <div
              className={cn(
                "rounded-lg border px-3.5 py-3 shadow-[var(--console-shadow-card,none)] flex flex-col justify-between gap-4",
                CELL_TONE_CLASS[mailFlowCellTone],
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <SendHorizontal className="h-3.5 w-3.5 shrink-0" />
                  {t("console.ops.group_mail_flow", {
                    defaultValue: "邮件投递",
                  })}
                </span>
                <span
                  className={cn(
                    "h-2 w-2 rounded-full shrink-0",
                    DOT_TONE_CLASS[mailFlowCellTone],
                  )}
                />
              </div>
              <div className="space-y-1.5 text-xs">
                <Link
                  to="/console/delivery"
                  className="group -mx-1.5 flex items-center justify-between gap-2 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--console-surface-hover)] hover:text-foreground"
                >
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground group-hover:text-foreground">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full shrink-0",
                        DOT_TONE_CLASS[deliveryTone],
                      )}
                    />
                    {t("console.ops.delivery_24h", {
                      defaultValue: "24h 投递接受率",
                    })}
                  </span>
                  <span
                    className={cn(
                      "font-medium tabular-nums",
                      VALUE_TONE_CLASS[deliveryTone],
                    )}
                  >
                    {deliveryRateText}
                  </span>
                </Link>
                <Link
                  to="/console/delivery"
                  className="group -mx-1.5 flex items-center justify-between gap-2 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--console-surface-hover)] hover:text-foreground"
                >
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground group-hover:text-foreground">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full shrink-0",
                        DOT_TONE_CLASS[queueTone],
                      )}
                    />
                    {t("console.ops.queue", { defaultValue: "投递队列" })}
                  </span>
                  <span
                    className={cn(
                      "font-medium tabular-nums",
                      VALUE_TONE_CLASS[queueTone],
                    )}
                  >
                    {queueDepth ?? "—"}
                  </span>
                </Link>
              </div>
            </div>
          )}

          {(canSystem || canDomains) && (
            <div
              className={cn(
                "rounded-lg border px-3.5 py-3 shadow-[var(--console-shadow-card,none)] flex flex-col justify-between gap-4",
                CELL_TONE_CLASS[securityCellTone],
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                  {t("console.ops.group_security", {
                    defaultValue: "安全与解析",
                  })}
                </span>
                <span
                  className={cn(
                    "h-2 w-2 rounded-full shrink-0",
                    DOT_TONE_CLASS[securityCellTone],
                  )}
                />
              </div>
              <div className="space-y-1.5 text-xs">
                {canSystem && (
                  <Link
                    to="/console/sites?tab=certificates"
                    className="group -mx-1.5 flex items-center justify-between gap-2 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--console-surface-hover)] hover:text-foreground"
                  >
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground group-hover:text-foreground">
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full shrink-0",
                          DOT_TONE_CLASS[certTone],
                        )}
                      />
                      {t("console.ops.certs", { defaultValue: "TLS 证书" })}
                    </span>
                    <span
                      className={cn(
                        "font-medium tabular-nums",
                        VALUE_TONE_CLASS[certTone],
                      )}
                    >
                      {certWarnings > 0 ? (
                        <>
                          {certWarnings}{" "}
                          {t("console.ops.expiring_or_error", {
                            defaultValue: "项预警",
                          })}
                        </>
                      ) : (
                        t("console.ops.all_healthy", { defaultValue: "正常" })
                      )}
                    </span>
                  </Link>
                )}
                {canDomains && (
                  <Link
                    to="/console/domains"
                    className="group -mx-1.5 flex items-center justify-between gap-2 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--console-surface-hover)] hover:text-foreground"
                  >
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground group-hover:text-foreground">
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full shrink-0",
                          DOT_TONE_CLASS[dnsTone],
                        )}
                      />
                      {t("console.ops.dns_health", {
                        defaultValue: "DNS 状态",
                      })}
                    </span>
                    <span
                      className={cn(
                        "font-medium tabular-nums",
                        VALUE_TONE_CLASS[dnsTone],
                      )}
                    >
                      {domainsAttention > 0 ? (
                        <>
                          {domainsAttention}{" "}
                          {t("console.ops.attention_needed", {
                            defaultValue: "项异常",
                          })}
                        </>
                      ) : (
                        t("console.ops.all_healthy", { defaultValue: "正常" })
                      )}
                    </span>
                  </Link>
                )}
              </div>
            </div>
          )}

          {canBackup && (
            <div
              className={cn(
                "rounded-lg border px-3.5 py-3 shadow-[var(--console-shadow-card,none)] flex flex-col justify-between gap-4",
                CELL_TONE_CLASS[backupTone],
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <HardDriveDownload className="h-3.5 w-3.5 shrink-0" />
                  {t("console.ops.group_recovery", {
                    defaultValue: "容灾备份",
                  })}
                </span>
                <span
                  className={cn(
                    "h-2 w-2 rounded-full shrink-0",
                    DOT_TONE_CLASS[backupTone],
                  )}
                />
              </div>
              <div className="space-y-1.5 text-xs">
                <Link
                  to="/console/backup"
                  className="group -mx-1.5 flex items-center justify-between gap-2 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--console-surface-hover)] hover:text-foreground"
                >
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground group-hover:text-foreground">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full shrink-0",
                        DOT_TONE_CLASS[backupTone],
                      )}
                    />
                    {t("console.ops.backup", { defaultValue: "最近备份" })}
                  </span>
                  <span
                    className={cn(
                      "font-medium tabular-nums",
                      VALUE_TONE_CLASS[backupTone],
                    )}
                  >
                    {backupState
                      ? t(`dashboard.backup_status.${backupState}`, {
                          defaultValue: backupState,
                        })
                      : "—"}
                  </span>
                </Link>
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
                  <span>
                    {backupFinishedAt
                      ? formatH23DateTime(backupFinishedAt)
                      : backupStartedAt
                        ? formatH23DateTime(backupStartedAt)
                        : "—"}
                  </span>
                  {backupBytes != null && (
                    <span>{formatBytes(backupBytes)}</span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
