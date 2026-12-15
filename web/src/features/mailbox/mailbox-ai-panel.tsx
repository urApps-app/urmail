import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiRequestError } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { PluginConsentDialog } from "@/features/workspace/apps/plugin-consent-dialog";
import { useWorkspaceTheme } from "@/features/workspace/workspace-theme-context";
import {
  wsBtnPrimarySm,
  wsBtnQuiet,
  wsBtnSecondarySm,
  wsSelectSm,
} from "@/features/workspace/components/vellum";
import { mailboxRequest } from "./mailbox-api";
import {
  WORKSPACE_AI_ROOT,
  useMessageAISummaries,
  useWorkspaceAITasks,
  type MailboxAIMessageRef,
  type MailboxAIResult,
  type MailboxAITaskName,
} from "./use-mailbox-ai";

export function plainToHTML(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>");
}

type Props = {
  message?: MailboxAIMessageRef;
  draft?: string;
  locked?: boolean;
  onAdopt?: (value: string, subject?: string) => void;
  /**
   * When true, renders the AI controls directly inside a compact surface card
   * without a nested `<details><summary>` wrapper (used when an external
   * toolbar Sparkle toggle already controls visibility).
   */
  embedded?: boolean;
};

export function MailboxAIPanel({
  message,
  draft,
  locked,
  onAdopt,
  embedded = false,
}: Props) {
  const { t, i18n } = useTranslation();
  const explain = useApiErrorMessage();
  const [open, setOpen] = useState(false);
  const [task, setTask] = useState<MailboxAITaskName>(
    onAdopt ? "improve" : "summary",
  );
  const [instruction, setInstruction] = useState("");
  const [language, setLanguage] = useState(i18n?.resolvedLanguage || "en");
  const [result, setResult] = useState<MailboxAIResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [consentApp, setConsentApp] = useState("");
  const [grantApp, setGrantApp] = useState("");
  const [inputAtRun, setInputAtRun] = useState<string | undefined>();
  const attempt = useRef<{ args: string; id: string } | null>(null);
  const safeMode = Boolean(useWorkspaceTheme()?.safeMode?.active);

  const tasksQuery = useWorkspaceAITasks(!safeMode);
  const summariesQuery = useMessageAISummaries(message, !onAdopt);

  const choices = useMemo(
    () =>
      safeMode
        ? []
        : onAdopt
          ? tasksQuery.composeTasks
          : tasksQuery.readingTasks,
    [safeMode, onAdopt, tasksQuery.composeTasks, tasksQuery.readingTasks],
  );
  const saved = summariesQuery.summaries;
  const selected = choices.find((x) => x.task === task + "@1");

  useEffect(() => {
    if (choices.length && !selected) {
      setTask(choices[0].task.split("@")[0] as MailboxAITaskName);
    }
  }, [choices, selected]);

  const summaryErrorText = summariesQuery.error
    ? explain(summariesQuery.error)
    : "";
  const effectiveError = error || summaryErrorText;

  async function run(regenerate = false) {
    if (safeMode || !selected || busy) return;
    if (!selected.delegated) {
      setGrantApp(selected.app);
      return;
    }
    const trimmedInstruction = instruction.trim();
    const effectiveRegenerate =
      regenerate || (task === "summary" && Boolean(trimmedInstruction));
    const body = {
      message,
      draft,
      instruction:
        task === "summary" && !effectiveRegenerate ? "" : instruction,
      target_language: task === "translate" ? language : "",
      regenerate: effectiveRegenerate,
    };
    const args = JSON.stringify([task, body]);
    if (attempt.current?.args !== args) {
      attempt.current = { args, id: crypto.randomUUID() };
    }
    setBusy(true);
    setError("");
    setConsentApp("");
    setResult(null);
    try {
      const out = await mailboxRequest<{
        status: string;
        result?: MailboxAIResult;
      }>(WORKSPACE_AI_ROOT + "/tasks/" + task + "@1", {
        method: "POST",
        body: { ...body, request_id: attempt.current.id },
        timeoutMs: 75000,
      });
      setPending(out.status === "reserved" || out.status === "uncertain");
      if (out.status === "completed") {
        setResult(out.result || null);
        setInputAtRun(draft);
        attempt.current = null;
        if (task === "summary") {
          void summariesQuery.invalidate();
        }
      } else if (out.status === "released") {
        attempt.current = null;
        setError(t("workspace.ai.released"));
      }
    } catch (e) {
      if (
        e instanceof ApiRequestError &&
        e.code === "AI_CLOUD_CONSENT_REQUIRED"
      ) {
        setConsentApp(selected.app);
      } else {
        setError(explain(e));
      }
    } finally {
      setBusy(false);
    }
  }

  async function consent(app: string, granted: boolean) {
    setBusy(true);
    setError("");
    try {
      await mailboxRequest(
        WORKSPACE_AI_ROOT + "/consents/" + encodeURIComponent(app),
        {
          method: "PUT",
          body: { granted },
        },
      );
      setConsentApp("");
      await tasksQuery.invalidate();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  async function changeSaved(id: string, promote: boolean) {
    setBusy(true);
    setError("");
    try {
      await mailboxRequest(
        WORKSPACE_AI_ROOT +
          "/summaries/" +
          encodeURIComponent(id) +
          (promote ? "/default" : ""),
        { method: promote ? "PUT" : "DELETE", body: message },
      );
      setResult(null);
      await summariesQuery.invalidate();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  const loading = tasksQuery.isLoading || summariesQuery.isLoading;

  // Never flash an empty box while tasks/summaries are still resolving.
  if (!embedded) {
    if (!choices.length && onAdopt) return null;
    if (!onAdopt && !choices.length && !saved.length) return null;
  }

  const main = result?.revised_text || result?.body || result?.translated_text;
  const shown = result && !(task === "summary" && saved.length > 0);

  const controlsContent = (
    <div className="space-y-2.5">
      {loading && !choices.length && !saved.length && (
        <p role="status" className="text-xs text-[var(--um-ink-muted)]">
          {t("state.loading")}
        </p>
      )}
      {choices.length > 0 && (
        <>
          <label className="flex items-center gap-2 text-xs text-[var(--um-ink-secondary)]">
            <span>{t("workspace.ai.task")}</span>
            <select
              className={`${wsSelectSm} !h-7 w-auto text-xs`}
              value={task}
              disabled={busy}
              onChange={(e) => {
                setTask(e.target.value as MailboxAITaskName);
                setResult(null);
                setError("");
                setPending(false);
                setConsentApp("");
                setInstruction("");
              }}
            >
              {choices.map((x) => (
                <option key={x.task} value={x.task.split("@")[0]}>
                  {t("workspace.ai." + x.task.split("@")[0])}
                </option>
              ))}
            </select>
          </label>
          {task === "translate" && (
            <Input
              aria-label={t("workspace.ai.language")}
              placeholder={t("workspace.ai.language")}
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              maxLength={32}
            />
          )}
          {(task === "summary" || task === "draft" || task === "improve") && (
            <Input
              aria-label={t("workspace.ai.instruction")}
              placeholder={t("workspace.ai.instruction")}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              maxLength={4000}
            />
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              className={wsBtnPrimarySm}
              disabled={busy || locked}
              onClick={() => void run()}
            >
              {t(
                pending
                  ? "workspace.ai.check"
                  : !selected?.delegated
                    ? "workspace.ai.authorize"
                    : "workspace.ai.run",
              )}
            </Button>
            {task === "summary" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className={wsBtnSecondarySm}
                disabled={busy}
                onClick={() => void run(true)}
              >
                {t("workspace.ai.regenerate")}
              </Button>
            )}
          </div>
        </>
      )}
      {consentApp && (
        <div className="space-y-1">
          <p>{t("workspace.ai.disclose", { app: consentApp })}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void consent(consentApp, true)}
          >
            {t("workspace.ai.allow")}
          </Button>
        </div>
      )}
      {selected?.cloud_consent && (
        <Button
          type="button"
          variant="link"
          size="sm"
          disabled={busy}
          onClick={() => void consent(selected.app, false)}
        >
          {t("workspace.ai.revoke", { app: selected.app })}
        </Button>
      )}
      {grantApp && (
        <PluginConsentDialog
          request={{ pluginId: grantApp, requiredScopes: ["mail:read"] }}
          onClose={() => setGrantApp("")}
          onGranted={() => {
            setGrantApp("");
            void tasksQuery.invalidate();
          }}
        />
      )}
      {busy && <p role="status">{t("workspace.ai.working")}</p>}
      {pending && <p role="status">{t("workspace.ai.pending")}</p>}
      {effectiveError && (
        <p role="alert" className="text-destructive">
          {effectiveError}
        </p>
      )}
      {shown && (
        <div className="whitespace-pre-wrap">
          {main || result.category || result.risk_level}
          {typeof result.confidence === "number" &&
            " · " + Math.round(result.confidence * 100) + "%"}
          {result.bullets?.map((x, i) => (
            <p key={i}>{x}</p>
          ))}
          {result.reasons?.map((x, i) => (
            <p key={i}>{x}</p>
          ))}
          {main && onAdopt && (
            <div className="mt-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={locked || inputAtRun !== draft}
                onClick={() => {
                  onAdopt(main, result.subject);
                  setResult(null);
                }}
              >
                {t("workspace.ai.adopt")}
              </Button>
            </div>
          )}
        </div>
      )}
      {!onAdopt &&
        (task === "summary" || !choices.length) &&
        saved.map((s) => (
          <div
            className="border-t border-[var(--um-border)] pt-2"
            key={s.operation_id}
          >
            {s.is_default && (
              <p className="font-medium">{t("workspace.ai.default")}</p>
            )}
            <ul className="list-disc pl-4">
              {s.result.bullets?.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
            <div className="flex gap-2">
              {!s.is_default && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className={`${wsBtnQuiet} h-7 text-xs`}
                  disabled={busy}
                  onClick={() => void changeSaved(s.operation_id, true)}
                >
                  {t("workspace.ai.make_default")}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className={`${wsBtnQuiet} h-7 text-xs`}
                disabled={busy}
                onClick={() => void changeSaved(s.operation_id, false)}
              >
                {t("workspace.ai.delete")}
              </Button>
            </div>
          </div>
        ))}
      {!loading && !choices.length && !saved.length && !effectiveError && (
        <p className="text-xs text-[var(--um-ink-muted)]">
          {t("workspace.ai.empty")}
        </p>
      )}
    </div>
  );

  if (embedded) {
    return (
      <div
        data-testid="mailbox-ai-embedded-panel"
        className="rounded-xl border border-[var(--um-border)] bg-[var(--um-surface-subtle)] p-3 text-[13px] text-[var(--um-ink)]"
      >
        <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold tracking-[-0.01em] text-[var(--um-ink-emphasis)]">
          <Sparkles
            className="h-3.5 w-3.5 shrink-0 text-[var(--um-ai-accent-strong)]"
            aria-hidden="true"
          />
          <span>{t("workspace.ai.title")}</span>
        </div>
        {controlsContent}
      </div>
    );
  }

  return (
    <details
      className="mb-2.5 rounded-[var(--um-radius-lg)] border border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-3.5 py-1.5 text-[13px] text-[var(--um-ink)] shadow-[var(--um-shadow-card)]"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-1 text-[13px] font-semibold tracking-[-0.01em] text-[var(--um-ink)] select-none [&::-webkit-details-marker]:hidden">
        <span className="inline-flex items-center gap-1.5">
          <Sparkles
            className="h-3.5 w-3.5 shrink-0 text-[var(--um-ai-accent-strong)]"
            aria-hidden="true"
          />
          <span>{t("workspace.ai.title")}</span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--um-ink-secondary)] transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
        />
      </summary>
      {open && (
        <div className="ws-popover-in border-t border-[var(--um-border-subtle)] mt-1.5 pt-2.5 pb-1">
          {controlsContent}
        </div>
      )}
    </details>
  );
}
