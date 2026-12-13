import type { TFunction } from "i18next";

export interface ConsoleOverviewResponse {
  platform: {
    version: string;
    mode: string;
    quarantined: boolean;
    workers_held: boolean;
    db_ok: boolean;
    agent: {
      status: "synced" | "pending" | "degraded" | "unknown";
      desired_generation?: string;
      applied_generation?: string;
      ready: boolean;
      degraded: boolean;
      applied_at?: string;
    };
  };
  assets: {
    domains_total: number;
    domains_active: number;
    domains_pending: number;
    domains_attention: number;
    mailboxes_total: number;
    mailboxes_active: number;
    aliases_total: number;
    admins_total?: number | null;
    storage_bytes_used?: number | null;
    storage_bytes_allocated?: number;
    storage_measured_at?: string | null;
    storage_error?: string | null;
  };
  health: {
    delivery_24h?: {
      acceptance_rate: number | null;
      terminal_recipients: number;
      accepted_recipients: number;
    };
    queue_depth?: number | null;
    certificates?: {
      expiring_30d: number;
      error_count: number;
    };
    last_backup?: {
      state: string;
      started_at?: string;
      finished_at?: string;
      bytes?: number;
    } | null;
  };
  needs_setup: boolean;
  recent_audits?: Array<{
    id: number;
    action: string;
    target_type?: string;
    target_id?: string;
    created_at: string;
  }>;
}

export type StatusTone = "healthy" | "warning" | "critical" | "neutral";

export interface AttentionItem {
  id: string;
  tone: "warning" | "critical";
  title: string;
  description: string;
  to?: string;
  actionLabel?: string;
}

export interface OverviewPermissions {
  canDomains: boolean;
  canDelivery: boolean;
  canSystem: boolean;
}

export type AssetCardStatus = "healthy" | "warning" | "neutral";

export interface OverviewModel {
  dbOk: boolean;
  dbTone: StatusTone;
  agentStatus: string;
  agentTone: StatusTone;
  appliedGeneration?: string;
  deliveryRateText: string;
  deliveryTone: StatusTone;
  queueDepth: number | null | undefined;
  queueTone: StatusTone;
  certWarnings: number;
  certTone: StatusTone;
  backupState?: string;
  backupTone: StatusTone;
  backupFinishedAt?: string;
  backupStartedAt?: string;
  backupBytes?: number;
  dnsTone: StatusTone;
  domainsAttention: number;
  runtimeCellTone: StatusTone;
  mailFlowCellTone: StatusTone;
  securityCellTone: StatusTone;
  attentionItems: AttentionItem[];
  domainsStatus: AssetCardStatus;
  mailboxesStatus: AssetCardStatus;
}

const TONE_PRIORITY: Record<StatusTone, number> = {
  neutral: 0,
  healthy: 1,
  warning: 2,
  critical: 3,
};

function combineTones(...tones: StatusTone[]): StatusTone {
  return tones.reduce<StatusTone>(
    (worst, current) =>
      TONE_PRIORITY[current] > TONE_PRIORITY[worst] ? current : worst,
    "neutral",
  );
}

export function formatPlatformVersion(version: string): string {
  const trimmed = version.trim();
  if (!trimmed) return "";
  if (/^v\d/i.test(trimmed)) return trimmed;
  if (/^\d+\.\d+(\.\d+)?([+-].*)?$/.test(trimmed)) {
    return `v${trimmed}`;
  }
  return trimmed;
}

export function deriveOverviewModel(
  data: ConsoleOverviewResponse | undefined,
  permissions: OverviewPermissions,
  t: TFunction,
  isLoading: boolean,
): OverviewModel {
  const { canDomains, canDelivery, canSystem } = permissions;

  const dbOk = data?.platform?.db_ok ?? true;
  const dbTone: StatusTone = !data ? "neutral" : dbOk ? "healthy" : "critical";

  const agentStatus = data?.platform?.agent?.status ?? "unknown";
  const agentDegraded =
    Boolean(data?.platform?.agent?.degraded) || agentStatus === "degraded";
  const agentTone: StatusTone = !data
    ? "neutral"
    : agentDegraded
      ? "critical"
      : agentStatus === "synced" && data.platform.agent.ready
        ? "healthy"
        : agentStatus === "pending" || !data.platform.agent.ready
          ? "warning"
          : "neutral";

  const acceptanceRate = data?.health?.delivery_24h?.acceptance_rate;
  const deliveryRateText =
    acceptanceRate == null ? "—" : `${(acceptanceRate * 100).toFixed(1)}%`;
  const deliveryTone: StatusTone =
    acceptanceRate == null
      ? "neutral"
      : acceptanceRate >= 0.95
        ? "healthy"
        : acceptanceRate >= 0.85
          ? "warning"
          : "critical";

  const queueDepth = data?.health?.queue_depth;
  const queueTone: StatusTone =
    queueDepth == null
      ? "neutral"
      : queueDepth === 0
        ? "healthy"
        : queueDepth > 20
          ? "critical"
          : "warning";

  const certErrors = data?.health?.certificates?.error_count ?? 0;
  const certExpiring = data?.health?.certificates?.expiring_30d ?? 0;
  const certWarnings = certErrors + certExpiring;
  const certTone: StatusTone = !data
    ? "neutral"
    : certErrors > 0
      ? "critical"
      : certExpiring > 0
        ? "warning"
        : "healthy";

  const backupState = data?.health?.last_backup?.state;
  const backupTone: StatusTone = !backupState
    ? "neutral"
    : backupState === "success" ||
        backupState === "succeeded" ||
        backupState === "completed"
      ? "healthy"
      : backupState === "failed"
        ? "critical"
        : "warning";

  const domainsAttention = data?.assets?.domains_attention ?? 0;
  const dnsTone: StatusTone = !data
    ? "neutral"
    : domainsAttention > 0
      ? "warning"
      : "healthy";

  const runtimeCellTone = combineTones(dbTone, agentTone);
  const mailFlowCellTone = combineTones(deliveryTone, queueTone);
  const securityCellTone = combineTones(
    ...(canSystem ? [certTone] : []),
    ...(canDomains ? [dnsTone] : []),
  );

  const attentionItems: AttentionItem[] = [];
  if (data) {
    if (!data.platform.db_ok) {
      attentionItems.push({
        id: "db-unhealthy",
        tone: "critical",
        title: t("console.ops.alert_db_title", {
          defaultValue: "数据库连接异常",
        }),
        description: t("console.ops.alert_db_desc", {
          defaultValue: "核心数据库健康检查未通过，请立即检查服务状态。",
        }),
        to: canSystem ? "/console/system?tab=diagnostics" : undefined,
        actionLabel: t("console.ops.open_diagnostics", {
          defaultValue: "查看诊断",
        }),
      });
    }
    if (data.platform.quarantined) {
      attentionItems.push({
        id: "quarantined",
        tone: "critical",
        title: t("console.ops.alert_quarantined_title", {
          defaultValue: "平台处于隔离保护模式",
        }),
        description: t("console.ops.alert_quarantined_desc", {
          defaultValue: "平台当前已触发安全隔离，部分投递或写入操作可能受限。",
        }),
        to: canSystem ? "/console/system?tab=diagnostics" : undefined,
        actionLabel: t("console.ops.open_diagnostics", {
          defaultValue: "查看诊断",
        }),
      });
    }
    if (data.platform.workers_held) {
      attentionItems.push({
        id: "workers-held",
        tone: "warning",
        title: t("console.ops.alert_workers_held_title", {
          defaultValue: "后台队列任务已暂停",
        }),
        description: t("console.ops.alert_workers_held_desc", {
          defaultValue: "后台 Worker 当前处于挂起状态，异步任务将延迟处理。",
        }),
        to: canSystem ? "/console/system?tab=diagnostics" : undefined,
        actionLabel: t("console.ops.open_diagnostics", {
          defaultValue: "查看诊断",
        }),
      });
    }
    if (agentDegraded) {
      attentionItems.push({
        id: "agent-degraded",
        tone: "critical",
        title: t("console.ops.alert_agent_title", {
          defaultValue: "系统 Agent 配置同步异常",
        }),
        description: t("console.ops.alert_agent_desc", {
          defaultValue:
            "urmail-agent 当前处于降级状态，系统配置与证书变更可能无法生效。",
        }),
        to: canSystem ? "/console/system?tab=diagnostics" : undefined,
        actionLabel: t("console.ops.open_diagnostics", {
          defaultValue: "查看诊断",
        }),
      });
    }
    if ((data.assets?.domains_attention ?? 0) > 0 && canDomains) {
      attentionItems.push({
        id: "domains-attention",
        tone: "warning",
        title: t("console.ops.attention_banner_title", {
          defaultValue: "存在需要处理的域名 DNS 异常",
        }),
        description: t("console.ops.attention_banner_desc", {
          count: data.assets.domains_attention,
          defaultValue: `当前有 ${data.assets.domains_attention} 个域名存在 DNS 漂移或配置警告，建议尽快核查。`,
        }),
        to: "/console/domains",
        actionLabel: t("page.domains.fix_dns", { defaultValue: "前往核查" }),
      });
    }
    if ((data.health?.queue_depth ?? 0) > 0 && canDelivery) {
      attentionItems.push({
        id: "queue-depth",
        tone: (data.health.queue_depth ?? 0) > 20 ? "critical" : "warning",
        title: t("console.ops.alert_queue_title", {
          defaultValue: "投递队列存在待处理邮件",
        }),
        description: t("console.ops.alert_queue_desc", {
          count: data.health.queue_depth ?? 0,
          defaultValue: `当前队列深度为 ${data.health.queue_depth ?? 0}，可前往投递队列排查延迟或退信原因。`,
        }),
        to: "/console/delivery",
        actionLabel: t("console.ops.view_queue", { defaultValue: "查看队列" }),
      });
    }
    if (certWarnings > 0 && canSystem) {
      attentionItems.push({
        id: "certificates",
        tone: certErrors > 0 ? "critical" : "warning",
        title: t("console.ops.alert_certs_title", {
          defaultValue: "TLS 证书存在到期或签发预警",
        }),
        description: t("console.ops.alert_certs_desc", {
          expiring: certExpiring,
          errors: certErrors,
          defaultValue: `有 ${certErrors} 个证书错误、${certExpiring} 个证书将在 30 天内到期。`,
        }),
        to: "/console/sites?tab=certificates",
        actionLabel: t("console.ops.view_certs", { defaultValue: "管理证书" }),
      });
    }
    if (data.assets?.storage_error) {
      attentionItems.push({
        id: "storage-error",
        tone: "warning",
        title: t("console.ops.alert_storage_title", {
          defaultValue: "存储用量统计异常",
        }),
        description: data.assets.storage_error,
        to: canSystem ? "/console/system?tab=diagnostics" : undefined,
        actionLabel: t("console.ops.open_diagnostics", {
          defaultValue: "查看诊断",
        }),
      });
    }
  }

  const domainsStatus: AssetCardStatus =
    isLoading || !data
      ? "neutral"
      : (data.assets?.domains_attention ?? 0) > 0
        ? "warning"
        : (data.assets?.domains_active ?? 0) > 0
          ? "healthy"
          : "neutral";

  const mailboxesStatus: AssetCardStatus =
    isLoading || !data
      ? "neutral"
      : (data.assets?.mailboxes_active ?? 0) > 0
        ? "healthy"
        : "neutral";

  return {
    dbOk,
    dbTone,
    agentStatus,
    agentTone,
    appliedGeneration: data?.platform?.agent?.applied_generation,
    deliveryRateText,
    deliveryTone,
    queueDepth,
    queueTone,
    certWarnings,
    certTone,
    backupState,
    backupTone,
    backupFinishedAt: data?.health?.last_backup?.finished_at,
    backupStartedAt: data?.health?.last_backup?.started_at,
    backupBytes: data?.health?.last_backup?.bytes,
    dnsTone,
    domainsAttention,
    runtimeCellTone,
    mailFlowCellTone,
    securityCellTone,
    attentionItems,
    domainsStatus,
    mailboxesStatus,
  };
}
