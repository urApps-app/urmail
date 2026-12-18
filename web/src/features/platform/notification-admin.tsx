import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Mail } from "lucide-react";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { formatH23DateTime } from "@/lib/format-h23";
import { InlineAlert } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

type Alert = {
  alert_key: string;
  tenant_id: number | null;
  kind: string;
  state: string;
  last_seen_at: string;
  resolved_at?: string | null;
};

const ALERT_KIND_FALLBACKS: Record<string, { zh: string; en: string }> = {
  theme_incompatible: {
    zh: "主题版本不兼容",
    en: "Theme incompatible",
  },
  telemetry_daemon_caddy_down: {
    zh: "caddy 服务不可用",
    en: "caddy service unavailable",
  },
  plugin_incompatible: {
    zh: "应用版本不兼容",
    en: "App incompatible",
  },
};

export function NotificationAdmin() {
  const { t, i18n } = useTranslation();
  const isZh = (i18n?.language ?? "zh-CN").toLowerCase().startsWith("zh");
  const errorMessage = useApiErrorMessage();

  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [alertsLoaded, setAlertsLoaded] = useState(false);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    variant: "info" | "destructive";
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [implicitTls, setImplicitTls] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [savedSummary, setSavedSummary] = useState<{
    enabled: boolean;
    host: string;
    port: number;
    from: string;
    implicit_tls: boolean;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void request<{ alerts: Alert[] }>("/api/v1/notifications/alerts", {
      signal: controller.signal,
    })
      .then((d) => {
        if (!controller.signal.aborted) {
          setAlertsError(null);
          setAlerts(d.alerts ?? []);
          setAlertsLoaded(true);
        }
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) {
          setAlertsError(errorMessage(e));
          setAlertsLoaded(true);
        }
      });
    return () => controller.abort();
  }, [errorMessage]);

  const resolveAlertTitle = (kind: string) => {
    const key = `notify.alert.${kind}`;
    if (i18n?.exists && i18n.exists(key)) {
      return t(key);
    }
    const fallback = ALERT_KIND_FALLBACKS[kind];
    return t(key, {
      defaultValue: fallback ? (isZh ? fallback.zh : fallback.en) : kind,
    });
  };

  const current = alerts.filter((a) => a.state === "firing");
  const resolved = alerts.filter((a) => a.state === "resolved");
  const renderAlerts = (title: string, items: Alert[]) => (
    <section className="space-y-2" aria-label={title}>
      <h3 className="text-sm font-medium">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("notify.no_current_alerts")}
        </p>
      ) : (
        <ul className="divide-y divide-[var(--console-border,var(--border))] rounded-lg border border-[var(--console-border,var(--border))] overflow-hidden">
          {items.map((a) => (
            <li
              key={a.alert_key}
              className="flex flex-col gap-1.5 px-4 py-2.5 text-sm transition-colors hover:bg-[var(--console-surface-hover,var(--accent))] sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex flex-wrap items-center gap-2">
                <Badge
                  variant={
                    a.state === "firing"
                      ? "destructive"
                      : a.state === "resolved"
                        ? "success"
                        : "secondary"
                  }
                >
                  {t(`notify.alert_state.${a.state}`)}
                </Badge>
                <span className="font-medium text-foreground">
                  {a.state === "resolved" &&
                  a.alert_key === "theme_incompatible:frost"
                    ? t("notify.alert.frost_retired")
                    : resolveAlertTitle(a.kind)}
                </span>
                <span className="font-mono text-xs text-[var(--console-ink-muted,var(--muted-foreground))] break-all">
                  {a.alert_key}
                </span>
              </div>
              <span className="text-xs text-[var(--console-ink-muted,var(--muted-foreground))] tabular-nums shrink-0">
                {formatH23DateTime(
                  a.state === "resolved"
                    ? (a.resolved_at ?? a.last_seen_at)
                    : a.last_seen_at,
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  return (
    <div className="space-y-5 console-view-enter">
      <Card className="bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)]">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <AlertTriangle className="h-4 w-4 text-[var(--console-ink-secondary,var(--muted-foreground))]" />
            {t("notify.admin.title")}
          </CardTitle>
          <CardDescription>{t("notify.admin.help")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {notice && (
            <InlineAlert
              variant={
                notice.variant === "destructive" ? "destructive" : "info"
              }
              message={<span role="status">{notice.text}</span>}
            />
          )}

          {!alertsLoaded ? (
            <div className="space-y-2 console-skeleton-fade">
              <div className="h-9 rounded-md bg-[var(--console-surface-subtle,var(--muted))]" />
              <div className="h-9 rounded-md bg-[var(--console-surface-subtle,var(--muted))]" />
            </div>
          ) : alertsError ? (
            <InlineAlert variant="destructive" message={alertsError} />
          ) : (
            <>
              {renderAlerts(t("notify.current_alerts"), current)}
              {resolved.length > 0 &&
                renderAlerts(t("notify.recently_resolved"), resolved)}
            </>
          )}
        </CardContent>
      </Card>

      <Card className="bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)]">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Mail className="h-4 w-4 text-[var(--console-ink-secondary,var(--muted-foreground))]" />
            {t("notify.admin.enable")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {savedSummary && (
            <div className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-3.5 py-2.5 text-xs flex flex-wrap items-center gap-2">
              <Badge variant={savedSummary.enabled ? "success" : "secondary"}>
                {savedSummary.enabled
                  ? t("status.active")
                  : t("status.disabled")}
              </Badge>
              <span className="font-mono text-foreground tabular-nums">
                {savedSummary.host}:{savedSummary.port}
              </span>
              <span className="text-[var(--console-ink-secondary,var(--muted-foreground))]">
                ({savedSummary.from})
              </span>
            </div>
          )}

          <form
            className="grid gap-4 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || !confirmed) return;
              const form = e.currentTarget;
              const data = new FormData(form);
              const body = {
                enabled,
                host: String(data.get("host") ?? ""),
                port: Number(data.get("port")),
                from: String(data.get("from") ?? ""),
                username: String(data.get("username") ?? ""),
                password: String(data.get("password") ?? ""),
                implicit_tls: implicitTls,
              };
              setBusy(true);
              setNotice(null);
              void request("/api/v1/notifications/channel", {
                method: "PUT",
                body,
              })
                .then(() => {
                  setNotice({ variant: "info", text: t("notify.admin.saved") });
                  setSavedSummary({
                    enabled: body.enabled,
                    host: body.host,
                    port: body.port,
                    from: body.from,
                    implicit_tls: body.implicit_tls,
                  });
                  setConfirmed(false);
                  const pwdInput = form.elements.namedItem("password");
                  if (pwdInput instanceof HTMLInputElement) {
                    pwdInput.value = "";
                  }
                })
                .catch((err: unknown) =>
                  setNotice({
                    variant: "destructive",
                    text: errorMessage(err),
                  }),
                )
                .finally(() => setBusy(false));
            }}
          >
            {(["host", "port", "from", "username", "password"] as const).map(
              (f) => (
                <label key={f} className="grid gap-1.5 text-xs font-medium">
                  <span className="text-[var(--console-ink-secondary,var(--muted-foreground))]">
                    {t(`notify.admin.${f}`)}
                  </span>
                  <Input
                    name={f}
                    type={
                      f === "password"
                        ? "password"
                        : f === "port"
                          ? "number"
                          : f === "from"
                            ? "email"
                            : "text"
                    }
                    min={f === "port" ? 1 : undefined}
                    max={f === "port" ? 65535 : undefined}
                    autoComplete="off"
                    required={["host", "port", "from"].includes(f)}
                    className="h-9"
                  />
                </label>
              ),
            )}

            <div className="sm:col-span-2 grid gap-3 sm:grid-cols-2">
              <label
                htmlFor="notify-relay-implicit-tls"
                className="flex items-center justify-between gap-3 rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-3.5 py-2.5 text-sm cursor-pointer select-none"
              >
                <span className="text-xs font-medium text-foreground">
                  {t("notify.admin.implicit_tls")}
                </span>
                <Switch
                  id="notify-relay-implicit-tls"
                  checked={implicitTls}
                  disabled={busy}
                  onCheckedChange={setImplicitTls}
                />
              </label>

              <label
                htmlFor="notify-relay-enabled"
                className="flex items-center justify-between gap-3 rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-3.5 py-2.5 text-sm cursor-pointer select-none"
              >
                <span className="text-xs font-medium text-foreground">
                  {t("notify.admin.enable")}
                </span>
                <Switch
                  id="notify-relay-enabled"
                  checked={enabled}
                  disabled={busy}
                  onCheckedChange={setEnabled}
                />
              </label>
            </div>

            <label
              htmlFor="notify-relay-confirm"
              className="flex items-start gap-2.5 text-xs text-[var(--console-ink-secondary,var(--muted-foreground))] sm:col-span-2 cursor-pointer select-none"
            >
              <Checkbox
                id="notify-relay-confirm"
                checked={confirmed}
                disabled={busy}
                onCheckedChange={(val) => setConfirmed(val === true)}
                className="mt-0.5"
              />
              <span className="leading-relaxed">
                {t("notify.admin.confirm")}
              </span>
            </label>

            <div className="sm:col-span-2 flex justify-start">
              <Button
                type="submit"
                size="sm"
                className="h-9 px-4 console-press"
                disabled={busy || !confirmed}
              >
                {t("notify.admin.save")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
