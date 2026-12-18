import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useEffect, useState, useRef, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const MB_BYTES = 1024 * 1024;
const GB_BYTES = 1024 * 1024 * 1024;

/** Edits only this scope; clearing a field restores its inherited value. */
export function SettingsEditor({
  platform = false,
  brandId,
}: {
  platform?: boolean;
  brandId?: number;
}) {
  const { t } = useTranslation();
  const errorMessage = useApiErrorMessage();
  const [locale, setLocale] = useState("");
  const [primary, setPrimary] = useState("");
  const [quotaValue, setQuotaValue] = useState("");
  const [quotaUnit, setQuotaUnit] = useState<"MB" | "GB">("GB");
  const [timezone, setTimezone] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [baseline, setBaseline] = useState<Record<string, unknown> | null>(
    null,
  );
  const displayError = useRef(errorMessage);
  displayError.current = errorMessage;
  const draft = {
    locale: locale || null,
    business_timezone: timezone || null,
    theme: primary ? { primary } : null,
    mailbox_default_quota_bytes:
      quotaValue.trim() === ""
        ? null
        : Math.round(
            Number(quotaValue) * (quotaUnit === "GB" ? GB_BYTES : MB_BYTES),
          ),
  };
  const changes = Object.fromEntries(
    Object.entries(draft).filter(
      ([key, value]) =>
        baseline && JSON.stringify(value) !== JSON.stringify(baseline[key]),
    ),
  );
  const dirty = Object.keys(changes).length > 0;
  useUnsavedChanges(dirty, t("console.changes.leave"), {
    allowSamePath: platform,
  });
  const path = brandId
    ? `/api/v1/system/brands/${brandId}/settings`
    : "/api/v1/system/settings";
  useEffect(() => {
    const controller = new AbortController();
    setBaseline(null);
    request<{ settings: Record<string, unknown> }>(path, {
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        const settings = data.settings ?? {};
        setNotice("");
        setLocale(typeof settings.locale === "string" ? settings.locale : "");
        const theme = settings.theme as Record<string, unknown> | undefined;
        setPrimary(typeof theme?.primary === "string" ? theme.primary : "");
        if (typeof settings.mailbox_default_quota_bytes === "number") {
          const bytes = settings.mailbox_default_quota_bytes;
          if (bytes >= GB_BYTES && bytes % GB_BYTES === 0) {
            setQuotaUnit("GB");
            setQuotaValue(String(bytes / GB_BYTES));
          } else {
            setQuotaUnit("MB");
            setQuotaValue(String(Math.round((bytes / MB_BYTES) * 100) / 100));
          }
        } else {
          setQuotaValue("");
          setQuotaUnit("GB");
        }
        setTimezone(
          typeof settings.business_timezone === "string"
            ? settings.business_timezone
            : "",
        );
        const quota = settings.mailbox_default_quota_bytes;
        setBaseline({
          locale: settings.locale || null,
          business_timezone: settings.business_timezone || null,
          theme: theme?.primary ? { primary: theme.primary } : null,
          mailbox_default_quota_bytes:
            typeof quota === "number"
              ? Math.round(
                  (Math.round((quota / MB_BYTES) * 100) / 100) * MB_BYTES,
                )
              : null,
        });
      })
      .catch(
        (err: unknown) =>
          !controller.signal.aborted && setNotice(displayError.current(err)),
      );
    return () => controller.abort();
  }, [path]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !dirty) return;
    setPending(true);
    try {
      await request(path, {
        method: "PATCH",
        body: {
          settings: changes,
        },
      });
      setBaseline(draft);
      setNotice(t("page.settings.saved"));
      toast.success(t("page.settings.saved"));
    } catch (err: unknown) {
      const msg = errorMessage(err);
      setNotice(msg);
      toast.error(msg);
    } finally {
      setPending(false);
    }
  };
  return (
    <Card className="border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]">
      <CardHeader>
        <CardTitle className="text-[15px] font-semibold">
          {t(
            brandId
              ? "page.settings.brand"
              : platform
                ? "page.settings.platform"
                : "page.settings.tenant",
          )}
        </CardTitle>
        <CardDescription>{t("page.settings.inheritance_hint")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="space-y-5">
          <fieldset
            disabled={pending || !baseline}
            className="grid gap-4 md:grid-cols-2"
          >
            <label className="grid gap-1.5 text-sm font-medium self-start">
              {t("page.settings.locale")}
              <Select
                value={locale || "__inherit__"}
                onValueChange={(val) => {
                  setLocale(val === "__inherit__" ? "" : val);
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__inherit__">
                    {t("page.settings.inherit")}
                  </SelectItem>
                  <SelectItem value="zh-CN">中文</SelectItem>
                  <SelectItem value="en">English</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label className="grid gap-1.5 text-sm font-medium self-start">
              {t("page.settings.primary")}
              <Input
                value={primary}
                onChange={(e) => {
                  setPrimary(e.target.value);
                }}
                placeholder="#rrggbb"
                pattern="#[0-9a-fA-F]{6}"
                className="font-mono text-xs"
              />
            </label>
            <div className="grid gap-1.5 self-start">
              <label
                htmlFor="settings-default-quota"
                className="text-sm font-medium"
              >
                {t("page.settings.default_quota", {
                  defaultValue: "默认邮箱额度",
                })}
              </label>
              <div className="flex gap-2">
                <Input
                  id="settings-default-quota"
                  type="number"
                  min="0"
                  step="any"
                  placeholder={t("page.settings.inherit")}
                  value={quotaValue}
                  className="tabular-nums"
                  onChange={(e) => {
                    setQuotaValue(e.target.value);
                  }}
                />
                <Select
                  value={quotaUnit}
                  onValueChange={(val: "MB" | "GB") => {
                    setQuotaUnit(val);
                  }}
                >
                  <SelectTrigger className="w-24 shrink-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="MB">MB</SelectItem>
                    <SelectItem value="GB">GB</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <label className="grid gap-1.5 text-sm font-medium self-start">
              {t("page.settings.business_timezone")}
              <Input
                value={timezone}
                onChange={(e) => {
                  setTimezone(e.target.value);
                }}
                placeholder="Asia/Shanghai"
                maxLength={100}
              />
              <span className="text-xs font-normal text-muted-foreground">
                {t("page.settings.timezone_help")}
              </span>
            </label>
          </fieldset>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              type="submit"
              size="sm"
              className="h-8 console-press"
              disabled={pending || !dirty}
            >
              {t("action.save")}
            </Button>
            {notice && (
              <p
                role="status"
                className="text-sm text-muted-foreground break-words"
              >
                {notice}
              </p>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
