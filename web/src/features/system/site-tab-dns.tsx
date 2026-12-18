import { useOptionalAuth } from "@/app/auth-context";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Globe, RefreshCw } from "lucide-react";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  checkCaddySiteDNS,
  probeCaddySiteDNS,
  syncCaddySiteDNS,
  type CaddySite,
  type CaddySiteInput,
  type DNSProbeResponse,
} from "./caddy-acme-api";

interface Props {
  site: CaddySite;
  draft: CaddySiteInput;
  onChange: (updater: (prev: CaddySiteInput) => CaddySiteInput) => void;
  onSaveFirst: () => Promise<boolean>;
  onReloadSite: () => Promise<void>;
}

function dnsKey(site: CaddySite | CaddySiteInput) {
  return JSON.stringify({
    domain: site.domain,
    aliases: site.aliases ?? [],
    dns_record_type: site.dns_record_type,
    cloudflare_proxied: site.cloudflare_proxied,
    platform_credential_id: site.platform_credential_id ?? null,
  });
}

export function SiteTabDNS({
  site,
  draft,
  onChange,
  onSaveFirst,
  onReloadSite,
}: Props) {
  const { t } = useTranslation();
  const errorMessage = useApiErrorMessage();

  const [result, setResult] = useState<DNSProbeResponse | null>(null);
  const [checkMsg, setCheckMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const canManage = useOptionalAuth()?.hasPermission("system:manage") ?? true;
  const savedKey = dnsKey(site);
  const draftKey = dnsKey(draft);
  const [source, setSource] = useState("");
  const activeProbe = useRef<AbortController | null>(null);
  const activeCheck = useRef<AbortController | null>(null);
  const describe = useRef(errorMessage);
  describe.current = errorMessage;
  const probe = source === draftKey ? result : null;
  function investigate(key: string) {
    activeProbe.current?.abort();
    const task = new AbortController();
    activeProbe.current = task;
    setResult(null);
    void probeCaddySiteDNS(JSON.parse(key), task.signal)
      .then((res) => {
        if (task.signal.aborted) return;
        setSource(key);
        setResult(res);
      })
      .catch((err) => {
        if (!task.signal.aborted) setErrorText(describe.current(err));
      });
  }
  function check(id: number) {
    activeCheck.current?.abort();
    const task = new AbortController();
    activeCheck.current = task;
    setCheckMsg(null);
    void checkCaddySiteDNS(id, task.signal)
      .then((res) => {
        if (!task.signal.aborted)
          setCheckMsg(
            `${res.health_status}: ${res.checks.map((c) => `${c.host}=${c.status}`).join(", ")}`,
          );
      })
      .catch((err) => {
        if (!task.signal.aborted) setErrorText(describe.current(err));
      });
  }
  useEffect(() => {
    if (!canManage) return;
    // Defer until the effect survives StrictMode's setup/cleanup cycle.
    const start = window.setTimeout(() => {
      investigate(savedKey);
      check(site.id);
    }, 0);
    return () => {
      window.clearTimeout(start);
      activeProbe.current?.abort();
      activeCheck.current?.abort();
    };
  }, [site.id, savedKey, canManage]);
  const handleProbe = () => {
    setErrorText(null);
    investigate(draftKey);
  };
  const applyMatch = () => {
    const match = probe?.matched_credential;
    if (!match || !canManage || source !== draftKey) return;
    const adopt = (prev: CaddySiteInput): CaddySiteInput => ({
      ...prev,
      dns_mode: "provider",
      platform_credential_id: match.id,
      dns_zone_name: match.zone_name,
      dns_zone_id: match.zone_id,
      cloudflare_proxied: probe.proxy_allowed && prev.cloudflare_proxied,
    });
    // Accepting the matching credential changes the key, but does not
    // invalidate the matching records or require a second provider request.
    setSource(dnsKey(adopt(draft)));
    onChange((prev) => (dnsKey(prev) === source ? adopt(prev) : prev));
  };
  const handleSync = async () => {
    setBusy(true);
    setErrorText(null);
    try {
      if (!(await onSaveFirst())) return;
      const res = await syncCaddySiteDNS(site.id);
      setCheckMsg(
        t("site_workbench.dns_synced_msg", {
          count: res.synced,
          status: res.health_status,
        }),
      );
      await onReloadSite();
    } catch (err) {
      setErrorText(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCheck = () => {
    setErrorText(null);
    check(site.id);
  };

  return (
    <Card className="border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]">
      <CardHeader>
        <CardTitle className="text-base">
          {t("site_workbench.dns_title", {
            defaultValue: "DNS 联动同步与 Cloudflare 代理",
          })}
        </CardTitle>
        <CardDescription>
          {t("site_workbench.dns_desc", {
            defaultValue:
              "匹配平台 DNS 凭证并一键推送 A/AAAA/CNAME 记录；邮件域名自动禁止开启代理。",
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {errorText && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {errorText}
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">
              {t("caddy_sites.dns_record_type", {
                defaultValue: "DNS 记录类型",
              })}
            </label>
            <Select
              value={draft.dns_record_type}
              onValueChange={(v) =>
                onChange((p) => ({
                  ...p,
                  dns_record_type: v as "a_aaaa" | "cname",
                }))
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="a_aaaa">
                  {t("caddy_sites.dns_a_aaaa")}
                </SelectItem>
                <SelectItem value="cname">
                  {t("caddy_sites.dns_cname")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={draft.cloudflare_proxied}
                disabled={probe ? !probe.proxy_allowed : false}
                onCheckedChange={(v) =>
                  onChange((p) => ({ ...p, cloudflare_proxied: Boolean(v) }))
                }
              />
              {t("caddy_sites.cloudflare_proxy", {
                defaultValue: "开启 Cloudflare 代理（橙云，仅网站记录）",
              })}
            </label>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !canManage}
            onClick={() => void handleProbe()}
          >
            <Globe className="mr-1.5 h-4 w-4" />
            {t("site_workbench.dns_probe_btn")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !canManage}
            onClick={() => void handleCheck()}
          >
            <RefreshCw className="mr-1.5 h-4 w-4" />
            {t("caddy_sites.check_dns")}
          </Button>
          {probe?.matched_credential &&
            draft.platform_credential_id === probe.matched_credential.id &&
            draft.dns_mode === "provider" && (
              <Button
                type="button"
                size="sm"
                disabled={busy || !canManage}
                onClick={() => void handleSync()}
              >
                {t("site_workbench.dns_sync_btn")}
              </Button>
            )}
        </div>

        {probe?.matched_credential &&
          (draft.platform_credential_id !== probe.matched_credential.id ||
            draft.dns_mode !== "provider") && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Button
                type="button"
                size="sm"
                disabled={!canManage || busy}
                onClick={applyMatch}
              >
                {t("site_workbench.dns_apply_match")}
              </Button>
              {t("site_workbench.dns_preview_only")}
            </div>
          )}
        {probe && (
          <div className="rounded-[var(--console-radius-md,6px)] border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-3 space-y-2 text-xs">
            {probe.matched_credential ? (
              <Badge variant="success">
                {t("caddy_sites.dns_matched_cred", {
                  name: probe.matched_credential.name,
                })}{" "}
                ({probe.matched_credential.provider} /{" "}
                {probe.matched_credential.zone_name})
              </Badge>
            ) : (
              <Badge variant="secondary">
                {t("caddy_sites.dns_unmatched_cred_short")}
              </Badge>
            )}
            <div className="space-y-1 font-mono">
              {(probe.desired_records ?? []).map((r, i) => (
                <div key={i}>
                  {r.type} {r.name} → {r.value}{" "}
                  {r.proxied ? "(Proxied)" : "(DNS Only)"}
                </div>
              ))}
            </div>
          </div>
        )}

        {checkMsg && (
          <div className="rounded-[var(--console-radius-md,6px)] border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-3 py-2 font-mono text-xs">
            {t("site_workbench.dns_check_saved")} · {checkMsg}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
