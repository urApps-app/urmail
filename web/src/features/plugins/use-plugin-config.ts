import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { getPluginConfig, savePluginConfig } from "./api";
import type { PluginConfigResponse } from "./types";

type Fields = Record<string, unknown>;
type Loaded = PluginConfigResponse & { config_version: string; config: Fields };
function valid(value: PluginConfigResponse): value is Loaded {
  return Boolean(
    value?.config_version &&
    /^"[^"]+"$/.test(value.config_version) &&
    value.config &&
    typeof value.config === "object" &&
    !Array.isArray(value.config),
  );
}

export function usePluginConfig(id: string, canWrite: boolean) {
  const { t } = useTranslation();
  const message = useApiErrorMessage();
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [state, setState] = useState<{
    id: string;
    baseline?: Loaded;
    edit?: Fields;
    invalidDraft?: boolean;
    error?: string;
  }>({ id: "" });
  const serial = useRef(0);
  const inFlight = useRef(false);
  const feedback = useRef({ message, t });
  feedback.current = { message, t };
  useEffect(() => {
    const seq = ++serial.current;
    inFlight.current = false;
    setSaving(false);
    setState({ id });
    if (!id) return;
    const ctrl = new AbortController();
    void getPluginConfig(id, ctrl.signal)
      .then((res) => {
        if (seq !== serial.current) return;
        if (!valid(res)) {
          setState({ id, error: feedback.current.t("console.config.invalid") });
          return;
        }
        setState({ id, baseline: res });
      })
      .catch((err) => {
        if (seq === serial.current)
          setState({ id, error: feedback.current.message(err) });
      });
    const active = serial;
    return () => {
      active.current++;
      ctrl.abort();
    };
  }, [id, retry]);
  const current = state.id === id ? state : null;
  const baseline = current?.baseline;
  const draft = current?.edit ?? baseline?.config ?? {};
  const dirty =
    !!current?.invalidDraft ||
    (!!current?.edit &&
      JSON.stringify(draft) !== JSON.stringify(baseline?.config));
  useUnsavedChanges(dirty, t("console.changes.leave"));
  const canSave =
    !!baseline &&
    canWrite &&
    !current?.invalidDraft &&
    !current?.error &&
    !saving &&
    dirty;
  const reset = !!baseline?.decryption_reset_required;
  const allowDiscard = () =>
    !saving && (!dirty || window.confirm(t("console.changes.leave")));
  const reload = () => {
    if (allowDiscard()) setRetry((n) => n + 1);
  };
  const invalidate = () => {
    if (baseline && canWrite && !inFlight.current)
      setState((prev) =>
        prev.id === id ? { ...prev, invalidDraft: true } : prev,
      );
  };
  const change = (edit: Fields) => {
    if (baseline && canWrite && !inFlight.current)
      setState((prev) =>
        prev.id === id ? { ...prev, edit, invalidDraft: false } : prev,
      );
  };
  const save = async () => {
    if (!canSave || !baseline || inFlight.current) return false;
    const intent = reset
      ? "reset"
      : Object.keys(draft).length === 0
        ? "clear"
        : undefined;
    if (
      intent &&
      !window.confirm(
        reset ? t("console.config.reset") : t("console.config.clear"),
      )
    )
      return false;
    const seq = serial.current;
    setSaving(true);
    inFlight.current = true;
    try {
      const next = await savePluginConfig(
        id,
        draft,
        baseline.config_version,
        intent,
      );
      if (seq !== serial.current) return false;
      if (!valid(next)) {
        setState((prev) => ({ ...prev, error: t("console.config.invalid") }));
        return false;
      }
      setState({ id, baseline: next });
      return true;
    } catch (err) {
      if (seq !== serial.current) return false;
      const status = (err as { status?: number })?.status;
      if (status === 412 || status === 428) {
        setState((prev) => ({ ...prev, error: t("console.config.conflict") }));
        return false;
      }
      throw err;
    } finally {
      if (seq === serial.current) {
        setSaving(false);
        inFlight.current = false;
      }
    }
  };
  return {
    draft,
    change,
    invalidate,
    save,
    reload,
    allowDiscard,
    reset,
    secrets: baseline?.configured_secrets ?? {},
    error: current?.error,
    ready: !!baseline,
    saving,
    canSave,
  };
}
