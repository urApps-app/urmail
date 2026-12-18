import { useCallback, useEffect, useRef, useState } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, CheckCircle, Power, Trash2 } from "lucide-react";
import { useAuth, useOptionalAuth } from "@/app/auth-context";
import { useConsoleBreadcrumb } from "@/app/console-context";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { formatH23DateTime } from "@/lib/format-h23";
import {
  ConsoleTabs,
  InlineAlert,
  PageHeader,
  type ConsoleTabItem,
} from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/notice-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import {
  checkDomainDNS,
  deleteDomain,
  fetchDomainDetail,
  fetchDomainDNSStatus,
  reissueDomainChallenge,
  updateDomain,
  verifyDomain,
} from "./api";
import { DetailDns } from "./detail-dns";
import { DetailSecurity } from "./detail-security";
import {
  domainLifecycleBadgeVariant,
  type DNSCheckResult,
  type DNSGuidance,
  type DomainItem,
} from "./types";

export type { DNSGuidance, DomainItem };

/**
 * Legacy no-op retained for compatibility with callers that previously cached
 * DNS guidance client-side; guidance is now fetched from the API.
 */
export function saveDomainGuidance(
  _tenantId: number | undefined,
  _domainId: number,
  _guidance: DNSGuidance,
) {
  // Guidance is now served directly by GET /api/v1/domains/:id.
}

/**
 * Legacy no-op retained for compatibility with callers that previously read
 * cached DNS guidance client-side.
 */
export function loadDomainGuidance(
  _tenantId: number | undefined,
  _domainId: number,
): DNSGuidance | null {
  return null;
}

export function domainStatusBadgeVariant(
  status: string,
): "success" | "warning" | "secondary" | "outline" {
  if (status === "active") return "success";
  if (status === "pending" || status === "pending_dns") return "warning";
  if (status === "disabled") return "secondary";
  return "outline";
}

type DetailTab = "dns" | "security";

function parseTabParam(raw: string | null): DetailTab {
  if (raw === "security" || raw === "authority" || raw === "transport") {
    return "security";
  }
  return "dns";
}

export function DomainDetailPage() {
  const { id } = useParams<{ id: string }>();
  const domainId = Number(id);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { t } = useTranslation();
  const { currentTenant } = useAuth();
  const auth = useOptionalAuth();
  const errorMessage = useApiErrorMessage();

  const canManage = auth
    ? auth.hasPermission("domains:write")
    : currentTenant?.role === "owner" || currentTenant?.role === "admin";

  const activeTab = parseTabParam(searchParams.get("tab"));

  const handleTabChange = (tab: DetailTab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === "dns") {
      next.delete("tab");
    } else {
      next.set("tab", tab);
    }
    setSearchParams(next, { replace: true });
  };

  const [domain, setDomain] = useState<DomainItem | null>(null);
  useConsoleBreadcrumb(domain?.fqdn ?? null);
  const [guidance, setGuidance] = useState<DNSGuidance | null>(null);
  const [dnsCheck, setDnsCheck] = useState<DNSCheckResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkingDNS, setCheckingDNS] = useState(false);
  const [autoPoll, setAutoPoll] = useState(false);
  const autoPollInitialized = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [reissuing, setReissuing] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const loadDomain = useCallback(
    async (signal?: AbortSignal) => {
      if (!Number.isFinite(domainId) || domainId <= 0) {
        setLoading(false);
        setError(t("error.NOT_FOUND"));
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const [detailRes, statusRes] = await Promise.allSettled([
          fetchDomainDetail(domainId, signal),
          fetchDomainDNSStatus(domainId, signal),
        ]);
        if (signal?.aborted) return;

        if (detailRes.status === "rejected") {
          setError(errorMessage(detailRes.reason));
          setDomain(null);
          return;
        }

        const fetchedDomain = detailRes.value.domain;
        setDomain(fetchedDomain);
        setGuidance(detailRes.value.dns_guidance ?? null);

        if (statusRes.status === "fulfilled") {
          setDnsCheck(statusRes.value);
        } else if (
          fetchedDomain.dns_health_detail &&
          typeof fetchedDomain.dns_health_detail === "object" &&
          "records" in fetchedDomain.dns_health_detail
        ) {
          setDnsCheck(fetchedDomain.dns_health_detail as DNSCheckResult);
        }

        if (!autoPollInitialized.current) {
          autoPollInitialized.current = true;
          const lc = fetchedDomain.lifecycle_state;
          if (lc === "pending_dns" || lc === "configuring") {
            setAutoPoll(true);
          }
        }
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setError(errorMessage(err));
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [domainId, errorMessage, t],
  );

  useEffect(() => {
    autoPollInitialized.current = false;
    const controller = new AbortController();
    void loadDomain(controller.signal);
    return () => controller.abort();
  }, [loadDomain]);

  const handleCheckDNS = useCallback(
    async (silent = false) => {
      if (!Number.isFinite(domainId) || domainId <= 0) return;
      setCheckingDNS(true);
      try {
        const result = await checkDomainDNS(domainId);
        setDnsCheck(result);
        const detail = await fetchDomainDetail(domainId).catch(() => null);
        if (detail) {
          setDomain(detail.domain);
          setGuidance(detail.dns_guidance ?? null);
          const lc = detail.domain.lifecycle_state;
          if (lc && lc !== "pending_dns" && lc !== "configuring") {
            setAutoPoll(false);
          }
        } else if (result.health_status === "healthy") {
          setAutoPoll(false);
        }
      } catch (err: unknown) {
        if (!silent) {
          toast.error(errorMessage(err));
        }
      } finally {
        setCheckingDNS(false);
      }
    },
    [domainId, errorMessage],
  );

  useEffect(() => {
    if (!autoPoll || !domain) return;
    const timer = window.setInterval(() => {
      void handleCheckDNS(true);
    }, 12000);
    return () => window.clearInterval(timer);
  }, [autoPoll, domain, handleCheckDNS]);

  const copyToClipboard = (text: string, key: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    toast.success(t("common.copied", { defaultValue: "已复制" }));
    window.setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleVerify = async () => {
    if (!domain) return;
    setVerifying(true);
    try {
      await verifyDomain(domain.id);
      toast.success(t("page.domains.verify_success"));
      await loadDomain();
    } catch (err: unknown) {
      toast.error(`${t("page.domains.verify_failed")}: ${errorMessage(err)}`);
    } finally {
      setVerifying(false);
    }
  };

  const handleReissueChallenge = async () => {
    if (!domain) return;
    setReissuing(true);
    try {
      const res = await reissueDomainChallenge(domain.id);
      setGuidance((prev) => ({
        mx: prev?.mx ?? `10 ${window.location.hostname}`,
        spf: prev?.spf ?? "v=spf1 mx ~all",
        dmarc:
          prev?.dmarc ??
          `v=DMARC1; p=quarantine; rua=mailto:postmaster@${domain.fqdn}`,
        dkim: prev?.dkim,
        autoconfig: prev?.autoconfig,
        autodiscover: prev?.autodiscover,
        nameservers: prev?.nameservers,
        verification_name: res.verification_name,
        verification_value: res.verification_value,
      }));
      toast.success(
        t("page.domains.challenge_reissued", {
          defaultValue: "已重新生成验证 TXT 记录",
        }),
      );
      await handleCheckDNS(true);
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setReissuing(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!domain) return;
    try {
      await updateDomain(domain.id, {
        status: domain.status === "disabled" ? "active" : "disabled",
      });
      await loadDomain();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    }
  };

  const handleDelete = async () => {
    if (!domain) return;
    setDeleteOpen(false);
    try {
      await deleteDomain(domain.id);
      toast.success(t("page.domains.deleted", { defaultValue: "域名已删除" }));
      navigate("/console/domains");
    } catch (err: unknown) {
      toast.error(`${t("page.domains.delete_failed")}: ${errorMessage(err)}`);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48 console-skeleton-fade" />
        <Skeleton className="h-40 w-full console-skeleton-fade" />
      </div>
    );
  }

  if (error || !domain) {
    return (
      <div className="space-y-4 console-view-enter">
        <Button asChild variant="ghost" size="sm" className="console-press">
          <Link to="/console/domains">
            <ArrowLeft className="h-4 w-4 mr-1.5" />
            {t("action.back", { defaultValue: "返回" })}
          </Link>
        </Button>
        <InlineAlert
          variant="destructive"
          message={error ?? t("error.NOT_FOUND")}
        />
      </div>
    );
  }

  const lifecycleState = domain.lifecycle_state ?? domain.status;
  const isPendingDNS =
    domain.lifecycle_state === "pending_dns" ||
    domain.status === "pending_dns" ||
    domain.status === "pending";

  const tabs: ConsoleTabItem<DetailTab>[] = [
    {
      id: "dns",
      label: t("domain.tabs.dns_and_status", {
        defaultValue: "DNS 配置与状态",
      }),
    },
    {
      id: "security",
      label: t("domain.tabs.advanced_security", {
        defaultValue: "高级安全",
      }),
      hidden: !canManage,
    },
  ];

  const effectiveTab =
    tabs.find((tab) => tab.id === activeTab && !tab.hidden)?.id ?? "dns";

  return (
    <div className="space-y-5 console-view-enter">
      <PageHeader
        backTo="/console/domains"
        backLabel={t("page.domains.title")}
        title={domain.fqdn}
        description={`${t(`page.dns.provision.${domain.provisioning_state ?? "unknown"}`)} · ${formatH23DateTime(domain.created_at)}`}
        badge={
          <>
            <Badge variant={domainLifecycleBadgeVariant(lifecycleState)}>
              {domain.lifecycle_state
                ? t(`domain.lifecycle.${domain.lifecycle_state}`)
                : t(`status.${domain.status}`)}
            </Badge>
            <Badge variant="outline">
              {domain.dns_setup_mode
                ? t(`domain.setup_mode.${domain.dns_setup_mode}`)
                : t(`status.${domain.mode}`)}
            </Badge>
          </>
        }
        actions={
          <>
            {isPendingDNS && canManage && (
              <Button
                size="sm"
                variant="default"
                disabled={verifying}
                onClick={() => void handleVerify()}
              >
                <CheckCircle className="h-3.5 w-3.5 mr-1.5" />
                {verifying ? t("state.loading") : t("page.domains.verify")}
              </Button>
            )}
            {(domain.status === "active" || domain.status === "disabled") &&
              canManage && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleToggleStatus()}
                >
                  <Power className="h-3.5 w-3.5 mr-1.5" />
                  {domain.status === "active"
                    ? t("page.domains.disable")
                    : t("page.domains.enable")}
                </Button>
              )}
            {canManage && (
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:bg-destructive/10"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 className="h-4 w-4 mr-1" />
                {t("action.delete")}
              </Button>
            )}
          </>
        }
      />

      <ConsoleTabs
        tabs={tabs}
        value={effectiveTab}
        onChange={handleTabChange}
      />

      {effectiveTab === "dns" && (
        <DetailDns
          domain={domain}
          onDomainUpdate={setDomain}
          canManage={canManage}
          guidance={guidance}
          dnsCheck={dnsCheck}
          checkingDNS={checkingDNS}
          autoPoll={autoPoll}
          onToggleAutoPoll={() => setAutoPoll((prev) => !prev)}
          onCheckNow={(silent) => {
            void handleCheckDNS(silent ?? false);
          }}
          onReissueChallenge={() => void handleReissueChallenge()}
          reissuing={reissuing}
          copiedKey={copiedKey}
          onCopy={copyToClipboard}
        />
      )}

      {effectiveTab === "security" && canManage && (
        <DetailSecurity domain={domain} />
      )}

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t("page.domains.delete_confirm_title")}
        description={t("page.domains.delete_confirm")}
        confirmLabel={t("action.delete")}
        destructive
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}
