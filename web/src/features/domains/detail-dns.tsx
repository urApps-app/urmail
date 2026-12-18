import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DNSRecordsTable } from "./dns-records-table";
import { DomainDNSPanel } from "./domain-dns-panel";
import { QuickDNSSyncDialog } from "./quick-dns-sync-dialog";
import type { DNSCheckResult, DNSGuidance, DomainItem } from "./types";

export interface DetailDnsProps {
  domain: DomainItem;
  canManage: boolean;
  guidance: DNSGuidance | null;
  dnsCheck: DNSCheckResult | null;
  checkingDNS: boolean;
  autoPoll: boolean;
  onToggleAutoPoll: () => void;
  onCheckNow: (silent?: boolean) => void;
  onDomainUpdate?: (domain: DomainItem) => void;
  onReissueChallenge: () => void;
  reissuing: boolean;
  copiedKey: string | null;
  onCopy: (text: string, key: string) => void;
}

export function DetailDns({
  domain,
  canManage,
  guidance,
  dnsCheck,
  checkingDNS,
  autoPoll,
  onToggleAutoPoll,
  onCheckNow,
  onDomainUpdate,
  onReissueChallenge,
  reissuing,
  copiedKey,
  onCopy,
}: DetailDnsProps) {
  const { t } = useTranslation();
  const [quickSyncOpen, setQuickSyncOpen] = useState(false);
  const [showAutomationPanel, setShowAutomationPanel] = useState(false);

  const setupMode =
    domain.dns_setup_mode ?? (domain.mode === "managed" ? "managed" : "manual");
  const isPendingDNS =
    domain.lifecycle_state === "pending_dns" ||
    domain.status === "pending_dns" ||
    domain.status === "pending";

  return (
    <div className="space-y-5">
      {isPendingDNS && (
        <Card className="bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)]">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-[15px] font-semibold">
                  {t("page.domains.verification_txt")}
                </CardTitle>
                <CardDescription>{t("page.domains.dns_desc")}</CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canManage && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={reissuing}
                    onClick={() => void onReissueChallenge()}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 mr-1.5 ${
                        reissuing ? "animate-spin" : ""
                      }`}
                    />
                    {t("page.domains.reissue_challenge", {
                      defaultValue: "重新获取验证 TXT",
                    })}
                  </Button>
                )}
                {canManage && setupMode === "provider" && (
                  <Button
                    size="sm"
                    variant="default"
                    onClick={() => setQuickSyncOpen(true)}
                  >
                    {t("dns.sync.action", {
                      defaultValue: "同步 DNS 记录",
                    })}
                  </Button>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent className="font-mono text-xs">
            <div className="p-3 bg-muted/40 border rounded flex items-center justify-between gap-2">
              <div className="min-w-0 overflow-hidden">
                <span className="font-bold text-foreground">
                  {t("page.domains.verification_txt")}:{" "}
                </span>
                {guidance?.verification_name && guidance?.verification_value ? (
                  <span className="break-all">
                    {guidance.verification_name} = {guidance.verification_value}
                  </span>
                ) : (
                  <span className="text-muted-foreground font-sans">
                    {t("page.domains.verification_missing", {
                      defaultValue:
                        "点击右上角「重新获取验证 TXT」生成当前域名所有权验证记录。",
                    })}
                  </span>
                )}
              </div>
              {guidance?.verification_value && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    onCopy(guidance.verification_value!, "verification")
                  }
                >
                  {copiedKey === "verification" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {canManage && !isPendingDNS && dnsCheck?.health_status === "drifted" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--console-status-warn-border)] bg-[var(--console-status-warn-fill)] p-3 text-sm text-[var(--console-status-warn-text)]">
          <span>{t("dns.check.advisory_banner")}</span>
          {setupMode === "provider" ? (
            <Button
              size="sm"
              variant="default"
              onClick={() => setQuickSyncOpen(true)}
            >
              {t("dns.sync.action", {
                defaultValue: "同步 DNS 记录",
              })}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowAutomationPanel(true)}
            >
              {t("domain.dns.bind_provider_cta", {
                defaultValue: "绑定 DNS 服务商",
              })}
            </Button>
          )}
        </div>
      )}

      <DNSRecordsTable
        check={dnsCheck}
        checking={checkingDNS}
        autoPoll={autoPoll}
        onToggleAutoPoll={onToggleAutoPoll}
        onCheckNow={() => void onCheckNow(false)}
        onResync={
          setupMode === "provider" && canManage
            ? () => setQuickSyncOpen(true)
            : undefined
        }
        canManage={canManage}
        setupMode={setupMode}
      />

      {canManage && (
        <Card className="bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)]">
          <CardHeader className="py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Cloud className="h-4 w-4 text-primary shrink-0" />
                <div className="min-w-0">
                  <CardTitle className="text-[15px] font-semibold">
                    {t("domain.dns.provider_summary_title", {
                      defaultValue: "DNS 自动化与凭据管理",
                    })}
                  </CardTitle>
                  <CardDescription className="text-xs truncate">
                    {setupMode === "provider"
                      ? t("domain.dns.provider_bound_summary", {
                          mode: t(`domain.setup_mode.${setupMode}`),
                          defaultValue:
                            "当前接入方式：{{mode}} · 可随时预览差异并同步记录",
                        })
                      : t("domain.dns.provider_unbound_summary", {
                          mode: t(`domain.setup_mode.${setupMode}`),
                          defaultValue:
                            "当前接入方式：{{mode}} · 展开可绑定 DNS 服务商 API 或查看开通进度",
                        })}
                  </CardDescription>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 console-press"
                  onClick={() => setShowAutomationPanel((prev) => !prev)}
                >
                  {showAutomationPanel ? (
                    <ChevronUp className="h-3.5 w-3.5 mr-1" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 mr-1" />
                  )}
                  {showAutomationPanel
                    ? t("domain.dns.collapse_automation", {
                        defaultValue: "收起详情",
                      })
                    : t("domain.dns.manage_automation", {
                        defaultValue: "管理凭据与变更计划",
                      })}
                </Button>
              </div>
            </div>
          </CardHeader>
          {(showAutomationPanel || setupMode !== "provider") && (
            <CardContent className="pt-0 border-t">
              <div className="pt-4">
                <DomainDNSPanel
                  key={domain.id}
                  domain={domain}
                  onDomainUpdate={onDomainUpdate}
                  onSwitchToOverview={() => setShowAutomationPanel(false)}
                />
              </div>
            </CardContent>
          )}
        </Card>
      )}

      {setupMode === "provider" && canManage && (
        <QuickDNSSyncDialog
          open={quickSyncOpen}
          onOpenChange={setQuickSyncOpen}
          domain={domain}
          onSynced={() => void onCheckNow(false)}
        />
      )}
    </div>
  );
}
