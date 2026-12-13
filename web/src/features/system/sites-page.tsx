import { useEffect } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Globe, Server, ShieldCheck } from "lucide-react";
import {
  ConsoleTabs,
  PageHeader,
  type ConsoleTabItem,
} from "@/components/console";
import { BrandHostsPanel } from "./brand-hosts-panel";
import { CertificatesAcmePanel } from "./certificates-acme-panel";
import { CaddySitesPanel } from "./caddy-sites-panel";

type SitesTab = "sites" | "hosts" | "certificates";

const SITE_TABS: readonly SitesTab[] = ["sites", "hosts", "certificates"];

function isSitesTab(value: string | null): value is SitesTab {
  return SITE_TABS.some((tab) => tab === value);
}

export function LegacyCertificatesRedirect() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set("tab", "certificates");
  return (
    <Navigate
      to={{ pathname: "/console/sites", search: `?${params.toString()}` }}
      replace
    />
  );
}

export function SitesPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();

  const availableTabs: ConsoleTabItem<SitesTab>[] = [
    {
      id: "sites",
      label: t("system.tab_sites", { defaultValue: "Web 站点 (Caddy)" }),
      icon: Globe,
    },
    {
      id: "hosts",
      label: t("system.tab_hosts", { defaultValue: "访问主机" }),
      icon: Server,
    },
    {
      id: "certificates",
      label: t("system.tab_certificates", { defaultValue: "证书与 ACME" }),
      icon: ShieldCheck,
    },
  ];

  const requestedTab = searchParams.get("tab");
  const activeTab: SitesTab = isSitesTab(requestedTab) ? requestedTab : "sites";

  useEffect(() => {
    if (requestedTab && !isSitesTab(requestedTab)) {
      const next = new URLSearchParams(searchParams);
      next.set("tab", "sites");
      setSearchParams(next, { replace: true });
    }
  }, [requestedTab, searchParams, setSearchParams]);

  const setActiveTab = (tab: SitesTab) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", tab);
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("system.sites_and_hosts_title", {
          defaultValue: "Web 站点 (Caddy)",
        })}
        description={t("caddy_sites.description", {
          defaultValue:
            "直接复用系统 Caddy 托管静态网站、反向代理或混合路径站点，联动平台 DNS 与统一 ACME 证书。",
        })}
      />
      <ConsoleTabs
        tabs={availableTabs}
        value={activeTab}
        onChange={setActiveTab}
        ariaLabel={t("system.sites_and_hosts_title", {
          defaultValue: "Web 站点 (Caddy)",
        })}
      />
      {activeTab === "sites" && <CaddySitesPanel />}
      {activeTab === "hosts" && <BrandHostsPanel />}
      {activeTab === "certificates" && <CertificatesAcmePanel />}
    </div>
  );
}
