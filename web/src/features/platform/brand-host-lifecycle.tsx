import { formatH23DateTime } from "@/lib/format-h23";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

type Lifecycle = {
  host: { status: string; failure_reason?: string | null };
  certificate: {
    trusted: boolean;
    reason?: string;
    expires_at?: string;
  } | null;
};
type Challenge = { name: string; value: string; expires_at: string };

export function BrandHostLifecycle({
  hostname,
  onChange,
}: {
  hostname: string;
  onChange: () => void;
}) {
  const { t } = useTranslation();
  const apiError = useApiErrorMessage();
  const confirmId = useId();
  const [state, setState] = useState<Lifecycle | null>(null);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const path = `/api/v1/system/brand-hosts/${encodeURIComponent(hostname)}/lifecycle`;
  useEffect(() => {
    const controller = new AbortController();
    void request<Lifecycle>(path, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setState(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(apiError(e));
      });
    return () => controller.abort();
  }, [path, apiError]);
  const execute = async (action: string) => {
    if (!confirm || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<Challenge>(path, {
        method: "POST",
        body: { action, confirm: true },
      });
      if (action === "challenge") setChallenge(result);
      setConfirm(false);
      setState(await request<Lifecycle>(path));
      onChange();
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  };
  const refresh = async () => {
    setBusy(true);
    setError("");
    try {
      setState(await request<Lifecycle>(path));
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  };
  const phase = state?.host.status;
  const phaseBadgeVariant =
    phase === "active"
      ? "success"
      : phase === "failed"
        ? "destructive"
        : phase === "verified" || phase === "cert-issued"
          ? "warning"
          : "secondary";
  return (
    <section
      className="w-full space-y-2.5 rounded-[var(--console-radius-md,6px)] border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-3"
      aria-label={t("brand.host.lifecycle")}
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">{t("brand.host.status")}:</span>
        {phase ? (
          <Badge variant={phaseBadgeVariant}>
            {t(`brand.host.phase_${phase}`)}
          </Badge>
        ) : (
          <span className="text-xs text-muted-foreground">
            {t("common.loading")}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t("brand.host.scope")}</p>
      {state?.host.failure_reason && (
        <p className="text-sm text-[var(--console-status-danger-text)]">
          {t("brand.host.failure")}: {state.host.failure_reason}
        </p>
      )}
      {phase === "active" && (
        <p role="status" className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">
            {t("brand.host.certificate")}:
          </span>
          <Badge variant={state?.certificate?.trusted ? "success" : "warning"}>
            {t(
              state?.certificate?.trusted
                ? "brand.host.trusted"
                : "brand.host.not_ready",
            )}
          </Badge>
        </p>
      )}
      {challenge && (
        <div className="space-y-1.5 text-sm">
          <p>{t("brand.host.publish")}</p>
          <pre className="overflow-auto whitespace-pre-wrap break-all rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--background))] p-2.5 font-mono text-xs">
            {challenge.name}
            {"\nTXT "}
            {challenge.value}
          </pre>
          <p className="text-xs text-muted-foreground tabular-nums">
            {t("brand.host.expires")}: {formatH23DateTime(challenge.expires_at)}
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
      <label
        htmlFor={confirmId}
        className="flex cursor-pointer items-start gap-2 text-sm"
      >
        <Checkbox
          id={confirmId}
          checked={confirm}
          disabled={busy}
          className="mt-0.5"
          onCheckedChange={(checked) => setConfirm(Boolean(checked))}
        />
        <span>{t("brand.host.confirm")}</span>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 console-press"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {t("brand.host.refresh")}
        </Button>
        {(phase === "pending-verify" || phase === "failed") && (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 console-press"
              disabled={!confirm || busy}
              onClick={() => void execute("challenge")}
            >
              {t("brand.host.challenge")}
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-8 console-press"
              disabled={!confirm || busy}
              onClick={() => void execute("verify")}
            >
              {t("brand.host.verify")}
            </Button>
          </>
        )}
        {(phase === "verified" ||
          phase === "cert-issued" ||
          phase === "active") && (
          <Button
            type="button"
            size="sm"
            className="h-8 console-press"
            disabled={!confirm || busy}
            onClick={() => void execute("activate")}
          >
            {t("brand.host.activate")}
          </Button>
        )}
      </div>
    </section>
  );
}
