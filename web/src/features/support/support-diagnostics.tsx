import { formatH23Time } from "@/lib/format-h23";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";

type Preview = {
  receipt: string;
  expires_at: string;
  bundle: { generated_at: string; fields: { name: string; value: string }[] };
};
export function SupportDiagnostics({
  disabled,
  onReceipt,
}: {
  disabled: boolean;
  onReceipt: (receipt: string) => void;
}) {
  const { t } = useTranslation();
  const errorMessage = useApiErrorMessage();
  const consentId = useId();
  const attachId = useId();
  const [consent, setConsent] = useState(false);
  const [attached, setAttached] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  return (
    <Card className="border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]">
      <CardHeader>
        <CardTitle className="text-[15px] font-semibold">
          {t("support.diagnostics_title")}
        </CardTitle>
        <CardDescription>{t("support.diagnostics_scope")}</CardDescription>
      </CardHeader>
      <CardContent>
        <fieldset className="space-y-4" disabled={disabled || busy}>
          <label
            htmlFor={consentId}
            className="flex cursor-pointer items-start gap-2.5 rounded-[var(--console-radius-md,6px)] border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-3.5 py-3 text-sm"
          >
            <Checkbox
              id={consentId}
              className="mt-0.5"
              checked={consent}
              disabled={disabled || busy}
              onCheckedChange={(checked) => {
                const next = Boolean(checked);
                setConsent(next);
                setAttached(false);
                setPreview(null);
                setError("");
                onReceipt("");
              }}
            />
            <span>{t("support.diagnostics_consent")}</span>
          </label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 console-press"
            disabled={!consent || busy || disabled}
            onClick={() => {
              setBusy(true);
              setError("");
              setAttached(false);
              onReceipt("");
              void request<Preview>("/api/v1/support/diagnostics", {
                method: "POST",
                body: { consent: true },
              })
                .then((result) => {
                  setPreview(result);
                })
                .catch((e) => {
                  setPreview(null);
                  setError(errorMessage(e));
                })
                .finally(() => setBusy(false));
            }}
          >
            {t(busy ? "state.loading" : "support.diagnostics_preview")}
          </Button>
          {error && (
            <p
              role="alert"
              className="rounded-[var(--console-radius-md,6px)] border border-[var(--console-status-danger-border)] bg-[var(--console-status-danger-fill)] px-3.5 py-2.5 text-sm text-[var(--console-status-danger-text)]"
            >
              {error}
            </p>
          )}
          {preview && (
            <div className="space-y-3 pt-1">
              <p className="text-xs text-muted-foreground tabular-nums">
                {t("support.diagnostics_expires", {
                  time: formatH23Time(preview.expires_at),
                })}
              </p>
              <dl className="divide-y divide-[var(--console-border,var(--border))] rounded-[var(--console-radius-md,6px)] border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,transparent)] text-xs">
                {(preview.bundle?.fields ?? []).map((field) => (
                  <div
                    className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-3.5 py-2"
                    key={field.name}
                  >
                    <dt className="break-all font-mono text-muted-foreground">
                      {field.name}
                    </dt>
                    <dd className="break-all font-mono font-medium tabular-nums">
                      {field.value}
                    </dd>
                  </div>
                ))}
              </dl>
              <label
                htmlFor={attachId}
                className="flex cursor-pointer items-start gap-2.5 text-sm"
              >
                <Checkbox
                  id={attachId}
                  className="mt-0.5"
                  checked={attached}
                  disabled={disabled || busy}
                  onCheckedChange={(checked) => {
                    const next = Boolean(checked);
                    setAttached(next);
                    onReceipt(next ? preview.receipt : "");
                  }}
                  key={preview.receipt}
                />
                <span>{t("support.diagnostics_attach")}</span>
              </label>
            </div>
          )}
        </fieldset>
      </CardContent>
    </Card>
  );
}
