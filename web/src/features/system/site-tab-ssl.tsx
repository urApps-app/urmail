import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Lock, RefreshCw, Upload } from "lucide-react";
import { formatH23DateTime } from "@/lib/format-h23";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { InlineAlert } from "@/components/console";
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  issueSiteSSL,
  listCertificates,
  uploadSiteSSL,
  type CaddySite,
  type CaddySiteInput,
  type TLSCertificate,
} from "./caddy-acme-api";
import { certDaysRemaining } from "./site-form-helpers";

interface Props {
  site: CaddySite;
  draft: CaddySiteInput;
  onChange: (updater: (prev: CaddySiteInput) => CaddySiteInput) => void;
  onReloadSite: () => Promise<void>;
}

export function SiteTabSSL({ site, draft, onChange, onReloadSite }: Props) {
  const { t } = useTranslation();
  const errorMessage = useApiErrorMessage();

  const [certs, setCerts] = useState<TLSCertificate[]>([]);
  const [certPem, setCertPem] = useState("");
  const [keyPem, setKeyPem] = useState("");
  const [issuing, setIssuing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    void listCertificates()
      .then((res) => setCerts(res.certificates ?? []))
      .catch(() => {});
  }, []);

  const days = certDaysRemaining(site.cert_not_after);

  const handleIssue = async () => {
    setIssuing(true);
    setErrorText(null);
    setFeedback(null);
    try {
      const res = await issueSiteSSL(site.id);
      setFeedback(
        t("site_workbench.ssl_issued", {
          status: res.status,
          defaultValue: `证书已签发并绑定（状态：${res.status}）。`,
        }),
      );
      await onReloadSite();
    } catch (err) {
      setErrorText(errorMessage(err));
    } finally {
      setIssuing(false);
    }
  };

  const handleUpload = async () => {
    setUploading(true);
    setErrorText(null);
    setFeedback(null);
    try {
      await uploadSiteSSL(site.id, { cert_pem: certPem, key_pem: keyPem });
      setCertPem("");
      setKeyPem("");
      setFeedback(
        t("site_workbench.ssl_uploaded", {
          defaultValue: "自定义 PEM 证书已保存并绑定到站点。",
        }),
      );
      await onReloadSite();
    } catch (err) {
      setErrorText(errorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="space-y-4">
      {errorText && <InlineAlert variant="destructive" message={errorText} />}
      {feedback && <InlineAlert variant="success" message={feedback} />}

      <Card className="border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]">
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Lock className="h-4 w-4 text-muted-foreground" />
              {t("site_workbench.ssl_status_title", {
                defaultValue: "站点 HTTPS 证书与强制跳转",
              })}
            </CardTitle>
            <CardDescription>
              {t("site_workbench.ssl_status_desc", {
                defaultValue:
                  "支持站内一键申请/续签 Let's Encrypt 证书、绑定托管泛域名证书或粘贴自定义 PEM。",
              })}
            </CardDescription>
          </div>
          <Button
            size="sm"
            className="h-8 shrink-0 console-press"
            disabled={issuing}
            onClick={() => void handleIssue()}
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            {issuing
              ? t("site_workbench.ssl_issuing", { defaultValue: "签发中..." })
              : t("site_workbench.ssl_issue_btn", {
                  defaultValue: "一键申请 / 续签 ACME",
                })}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 rounded-[var(--console-radius-md,6px)] border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-4 md:grid-cols-3 text-sm">
            <div>
              <div className="text-xs text-muted-foreground">
                {t("site_workbench.ssl_current_mode")}
              </div>
              <div className="font-medium font-mono text-xs mt-1">
                {site.tls_mode}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">
                {t("site_workbench.ssl_issuer")}
              </div>
              <div className="font-medium mt-0.5">
                {site.cert_issuer || "—"}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">
                {t("site_workbench.ssl_validity")}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2">
                <span className="tabular-nums">
                  {site.cert_not_after
                    ? formatH23DateTime(site.cert_not_after)
                    : "—"}
                </span>
                {days !== null && (
                  <Badge
                    className="tabular-nums"
                    variant={
                      days <= 7
                        ? "destructive"
                        : days <= 30
                          ? "warning"
                          : "success"
                    }
                  >
                    {t("caddy_sites.ssl_days", { days })}
                  </Badge>
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">
                {t("caddy_sites.tls_mode", { defaultValue: "HTTPS 证书策略" })}
              </label>
              <Select
                value={draft.tls_mode}
                onValueChange={(v) =>
                  onChange((p) => ({
                    ...p,
                    tls_mode: v as CaddySiteInput["tls_mode"],
                  }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="acme_auto">
                    {t("site_workbench.ssl_mode_acme_auto")}
                  </SelectItem>
                  <SelectItem value="certificate">
                    {t("site_workbench.ssl_mode_certificate")}
                  </SelectItem>
                  <SelectItem value="mail_cert">
                    {t("site_workbench.ssl_mode_mail_cert")}
                  </SelectItem>
                  <SelectItem value="http_only">
                    {t("site_workbench.ssl_mode_http_only")}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            {draft.tls_mode === "certificate" && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">
                  {t("caddy_sites.select_cert", {
                    defaultValue: "选择托管证书",
                  })}
                </label>
                <Select
                  value={
                    draft.certificate_id
                      ? String(draft.certificate_id)
                      : "__none__"
                  }
                  onValueChange={(v) =>
                    onChange((p) => ({
                      ...p,
                      certificate_id: v === "__none__" ? null : Number(v),
                    }))
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">
                      {t("site_workbench.ssl_select_placeholder")}
                    </SelectItem>
                    {certs.map((c) => (
                      <SelectItem key={c.id} value={String(c.id)}>
                        {c.primary_domain} ({c.usage} / {c.status})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {draft.tls_mode !== "http_only" && (
            <div className="space-y-3 rounded-md border p-4">
              <div className="flex flex-wrap gap-6 text-sm">
                <label className="flex items-center gap-2">
                  <Switch
                    checked={draft.force_https ?? true}
                    onCheckedChange={(v) =>
                      onChange((p) => ({ ...p, force_https: v }))
                    }
                  />
                  {t("site_workbench.force_https", {
                    defaultValue: "强制 HTTPS（HTTP 308 跳转至 HTTPS）",
                  })}
                </label>
                <label className="flex items-center gap-2">
                  <Switch
                    checked={draft.hsts_enabled ?? false}
                    onCheckedChange={(v) =>
                      onChange((p) => ({ ...p, hsts_enabled: v }))
                    }
                  />
                  {t("site_workbench.hsts_enabled", {
                    defaultValue: "启用 HSTS (Strict-Transport-Security)",
                  })}
                </label>
              </div>
              {draft.hsts_enabled && (
                <div className="grid gap-4 md:grid-cols-2 pt-1">
                  <div className="space-y-1">
                    <label className="text-xs font-medium">
                      {t("site_workbench.ssl_hsts_max_age")}
                    </label>
                    <Input
                      type="number"
                      value={draft.hsts_max_age ?? 31536000}
                      onChange={(e) =>
                        onChange((p) => ({
                          ...p,
                          hsts_max_age: Number(e.target.value) || 31536000,
                        }))
                      }
                    />
                  </div>
                  <div className="flex items-end pb-2">
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={draft.hsts_include_subdomains ?? false}
                        onCheckedChange={(v) =>
                          onChange((p) => ({
                            ...p,
                            hsts_include_subdomains: Boolean(v),
                          }))
                        }
                      />
                      includeSubDomains
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]">
        <CardHeader>
          <CardTitle className="text-base">
            {t("site_workbench.upload_pem_title", {
              defaultValue: "粘贴部署自定义 PEM 证书",
            })}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                {t("site_workbench.ssl_cert_pem_label")}
              </label>
              <textarea
                className="min-h-32 w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
                value={certPem}
                onChange={(e) => setCertPem(e.target.value)}
                placeholder="-----BEGIN CERTIFICATE-----"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                {t("site_workbench.ssl_key_pem_label")}
              </label>
              <textarea
                className="min-h-32 w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
                value={keyPem}
                onChange={(e) => setKeyPem(e.target.value)}
                placeholder="-----BEGIN PRIVATE KEY-----"
              />
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={uploading || !certPem.trim() || !keyPem.trim()}
            onClick={() => void handleUpload()}
          >
            <Upload className="mr-1.5 h-4 w-4" />
            {uploading
              ? t("site_workbench.ssl_deploying")
              : t("site_workbench.ssl_verify_bind")}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
