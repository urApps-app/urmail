import { formatH23DateTime } from "@/lib/format-h23";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/app/auth-context";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { InlineAlert } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

type Policy = {
  enabled: boolean;
  version: number;
  mode: "testing" | "enforce" | "none";
  policy_id?: string;
  max_age?: number;
  policy_url?: string;
  policy_body?: string;
  report_uri?: string;
  dns_records?: { name: string; type: string; value: string }[];
  observation_status?: string;
  observation_detail?: Record<string, boolean>;
  cache_safe_after?: string | null;
  testing_since?: string | null;
  dane_enabled: false;
};
type Report = {
  id: number;
  period_start: string;
  period_end: string;
  successful: number;
  failed: number;
  failures: Record<string, number>;
  source_verified: false;
};
export function DomainTransportPanel({
  domain,
}: {
  domain: { id: number; fqdn: string; status: string };
}) {
  const { t } = useTranslation();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("domains:write");
  const errorMessage = useApiErrorMessage();
  const [snapshot, setPolicy] = useState<(Policy & { source: string }) | null>(
    null,
  );
  const [reportRows, setReports] = useState<Report[]>([]);
  const [mode, setMode] = useState<Policy["mode"]>("testing");
  const [age, setAge] = useState(86400);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const base = `/api/v1/domains/${domain.id}/transport-security`;
  const policy = snapshot?.source === base ? snapshot : null;
  const reports = policy ? reportRows : [];
  useEffect(() => {
    const controller = new AbortController();
    if (domain.status !== "active") {
      setPolicy(null);
      setReports([]);
      return () => controller.abort();
    }
    setError("");
    setConfirm(false);
    void Promise.all([
      request<Policy>(base, { signal: controller.signal }),
      request<{ reports: Report[] }>(base + "/reports", {
        signal: controller.signal,
      }),
    ])
      .then(([p, r]) => {
        if (controller.signal.aborted) return;
        setPolicy({ ...p, source: base });
        setMode(p.mode);
        setAge(p.max_age ?? 86400);
        setReports(r.reports);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      });
    return () => controller.abort();
  }, [base, revision, errorMessage, domain.status]);
  async function action(
    method: "POST" | "PUT" | "DELETE",
    suffix: string,
    body?: unknown,
  ) {
    if (busy || !policy) return;
    setBusy(true);
    setError("");
    try {
      await request(base + suffix, { method, body });
      setRevision((v) => v + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (domain.status !== "active")
    return (
      <section className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)] p-5 space-y-1.5">
        <h2 className="text-[15px] font-semibold tracking-tight">
          {t("transport.title")}
        </h2>
        <p className="text-sm text-[var(--console-ink-secondary,var(--muted-foreground))]">
          {t("transport.domain_required")}
        </p>
      </section>
    );
  const confirmId = `transport-confirm-${domain.id}`;
  return (
    <section
      className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)] p-5 space-y-5"
      aria-label={t("transport.title")}
    >
      <header className="space-y-1 border-b border-[var(--console-border,var(--border))] pb-4">
        <h2 className="text-[15px] font-semibold tracking-tight">
          {t("transport.title")} ·{" "}
          <span className="font-mono font-medium">{domain.fqdn}</span>
        </h2>
        <p className="text-xs text-[var(--console-ink-secondary,var(--muted-foreground))]">
          {t("transport.scope")}
        </p>
      </header>
      {error && <InlineAlert variant="destructive" message={error} />}
      {!policy ? (
        <p
          role="status"
          className="text-sm text-[var(--console-ink-muted,var(--muted-foreground))]"
        >
          {t("state.loading")}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant={policy.enabled ? "success" : "secondary"}>
              {t(policy.enabled ? "transport.published" : "transport.disabled")}
            </Badge>
            <Badge
              variant="outline"
              className="border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--background))] font-normal"
            >
              {t(`transport.mode_${policy.mode}`)}
            </Badge>
          </div>
          {canWrite && (
            <div className="space-y-3 rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-4">
              <div className="flex flex-wrap items-end gap-4">
                <label className="grid gap-1.5 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))]">
                  <span>{t("transport.mode")}</span>
                  <select
                    className="console-select h-9 min-w-[11rem] text-sm"
                    value={mode}
                    disabled={busy}
                    onChange={(event) => {
                      setMode(event.target.value as Policy["mode"]);
                      setConfirm(false);
                    }}
                  >
                    <option value="testing">
                      {t("transport.mode_testing")}
                    </option>
                    <option value="enforce" disabled={!policy.enabled}>
                      {t("transport.mode_enforce")}
                    </option>
                    <option value="none" disabled={!policy.enabled}>
                      {t("transport.mode_none")}
                    </option>
                  </select>
                </label>
                <label className="grid gap-1.5 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))]">
                  <span>{t("transport.max_age")}</span>
                  <Input
                    className="h-9 w-40 tabular-nums bg-[var(--console-surface,var(--background))]"
                    type="number"
                    min={300}
                    max={604800}
                    value={age}
                    disabled={busy}
                    onChange={(event) => {
                      setAge(Number(event.target.value));
                      setConfirm(false);
                    }}
                  />
                </label>
              </div>
              <p className="text-xs text-[var(--console-ink-secondary,var(--muted-foreground))] leading-relaxed">
                {t("transport.transition_help")}
              </p>
              <div className="flex items-start gap-2.5 text-xs text-foreground">
                <Checkbox
                  id={confirmId}
                  className="mt-0.5"
                  checked={confirm}
                  disabled={busy}
                  onCheckedChange={(checked) => setConfirm(Boolean(checked))}
                />
                <label
                  htmlFor={confirmId}
                  className="cursor-pointer leading-relaxed"
                >
                  {t("transport.confirm")}
                </label>
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {canWrite && (
              <>
                <Button
                  size="sm"
                  className="h-8 text-xs console-press"
                  disabled={
                    busy ||
                    !confirm ||
                    !Number.isInteger(age) ||
                    age < 300 ||
                    age > 604800
                  }
                  onClick={() =>
                    void action("PUT", "", {
                      mode,
                      max_age: age,
                      version: policy.version,
                      confirm: true,
                    })
                  }
                >
                  {t("transport.publish")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs console-press"
                  disabled={busy || !policy.enabled}
                  onClick={() => void action("POST", "/observe", {})}
                >
                  {t("transport.observe")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs console-press"
                  disabled={busy || !confirm || policy.mode !== "none"}
                  onClick={() =>
                    void action("DELETE", "", {
                      version: policy.version,
                      confirm: true,
                    })
                  }
                >
                  {t("transport.disable_after_drain")}
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="h-8 text-xs console-press"
              disabled={busy}
              onClick={() => setRevision((v) => v + 1)}
            >
              {t("transport.refresh")}
            </Button>
          </div>
          {policy.enabled && (
            <div className="space-y-4 text-sm">
              <div className="space-y-2">
                <p className="break-all font-mono text-xs text-[var(--console-ink-secondary,var(--muted-foreground))]">
                  {policy.policy_url}
                </p>
                <pre className="overflow-auto rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-3 font-mono text-xs leading-relaxed text-foreground">
                  {policy.policy_body}
                </pre>
                <p className="break-all text-xs text-[var(--console-ink-secondary,var(--muted-foreground))]">
                  {t("transport.report_uri")}:{" "}
                  <span className="font-mono text-foreground">
                    {policy.report_uri}
                  </span>
                </p>
              </div>
              <div className="space-y-2 rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-3.5">
                <p className="text-xs font-medium text-foreground">
                  {t("transport.observation")}:{" "}
                  <span className="font-normal text-[var(--console-ink-secondary,var(--muted-foreground))]">
                    {t(
                      `transport.observation_${policy.observation_status ?? "unverified"}`,
                    )}
                  </span>
                </p>
                {policy.observation_detail && (
                  <ul className="grid gap-1.5 sm:grid-cols-2 text-xs">
                    {Object.entries(policy.observation_detail).map(
                      ([name, pass]) => (
                        <li
                          key={name}
                          className="flex items-center justify-between gap-2 rounded border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] px-2.5 py-1.5"
                        >
                          <span className="text-[var(--console-ink-secondary,var(--muted-foreground))]">
                            {t(`transport.check_${name}`)}
                          </span>
                          <Badge variant={pass ? "success" : "destructive"}>
                            {t(pass ? "transport.pass" : "transport.fail")}
                          </Badge>
                        </li>
                      ),
                    )}
                  </ul>
                )}
                {policy.cache_safe_after && (
                  <p className="text-xs text-[var(--console-ink-muted,var(--muted-foreground))] tabular-nums">
                    {t("transport.cache_until", {
                      time: formatH23DateTime(policy.cache_safe_after),
                    })}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))]">
                  {t("transport.dns_help")}
                </p>
                <div className="overflow-x-auto rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))]">
                  <table className="w-full min-w-[34rem] text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] text-[var(--console-ink-secondary,var(--muted-foreground))]">
                        <th className="p-2.5 font-medium">
                          {t("transport.record_name")}
                        </th>
                        <th className="p-2.5 font-medium w-24">
                          {t("transport.record_type")}
                        </th>
                        <th className="p-2.5 font-medium">
                          {t("transport.record_value")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {policy.dns_records?.map((record) => (
                        <tr
                          key={record.name}
                          className="border-b border-[var(--console-border,var(--border))] last:border-b-0 transition-colors hover:bg-[var(--console-surface-hover,var(--muted))]"
                        >
                          <td className="p-2.5 font-mono whitespace-nowrap text-foreground">
                            {record.name}
                          </td>
                          <td className="p-2.5 whitespace-nowrap">
                            <Badge
                              variant="outline"
                              className="font-mono text-[10px] border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--background))]"
                            >
                              {record.type}
                            </Badge>
                          </td>
                          <td className="p-2.5 font-mono break-all min-w-48 text-[var(--console-ink-secondary,var(--muted-foreground))]">
                            {record.value}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}
      <div className="border-t border-[var(--console-border,var(--border))] pt-4 space-y-2.5">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold tracking-tight">
            {t("transport.reports")}
          </h3>
          <p className="text-xs text-[var(--console-ink-muted,var(--muted-foreground))]">
            {t("transport.reports_unverified")}
          </p>
        </div>
        {!reports.length ? (
          <p className="rounded-md border border-dashed border-[var(--console-border,var(--border))] px-4 py-5 text-center text-xs text-[var(--console-ink-muted,var(--muted-foreground))]">
            {t("transport.reports_empty")}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))]">
            <ul className="divide-y divide-[var(--console-border,var(--border))]">
              {reports.map((report) => (
                <li
                  key={report.id}
                  className="p-3.5 text-xs space-y-1.5 transition-colors hover:bg-[var(--console-surface-hover,var(--muted))]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium tabular-nums text-foreground">
                      {formatH23DateTime(report.period_start)} –{" "}
                      {formatH23DateTime(report.period_end)}
                    </p>
                    <p className="tabular-nums text-[var(--console-ink-secondary,var(--muted-foreground))]">
                      {t("transport.report_counts", {
                        success: report.successful,
                        failed: report.failed,
                      })}
                    </p>
                  </div>
                  {Object.keys(report.failures ?? {}).length > 0 && (
                    <ul className="flex flex-wrap gap-1.5 pt-1">
                      {Object.entries(report.failures ?? {}).map(
                        ([type, count]) => (
                          <li
                            className="break-all rounded border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-2 py-0.5 font-mono text-[11px] tabular-nums"
                            key={type}
                          >
                            {type}: {count}
                          </li>
                        ),
                      )}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
