import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { StepUpDialog } from "@/features/openplatform/step-up-dialog";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import {
  catalogDetail,
  commitCatalogTarget,
  previewCatalogTarget,
} from "./api";
import {
  getHighRiskScopes,
  type CatalogPluginEntry,
  type CatalogPreview,
  type CatalogRelease,
  type CatalogTarget,
  type PluginInstallResponse,
} from "./types";

const grants = {
  scopes: "page.plugins.platform_scopes",
  delegated_scopes: "page.open_platform.plugins.delegated_scopes",
  allowed_hosts: "page.open_platform.plugins.allowed_hosts",
  host_capabilities: "page.plugins.host_capabilities",
} as const;

export function PermissionList({ release }: { release: CatalogRelease }) {
  const { t } = useTranslation();
  const risk = getHighRiskScopes(release.scopes, release.delegated_scopes);
  const declarations = Object.entries(
    release.permission_snapshot ?? release,
  ).filter(
    ([key, value]) =>
      [
        "routes",
        "hooks",
        "backend_hooks",
        "events",
        "providers",
        "published_events",
        "provider_access",
        "requires",
        "provides",
        "collections",
        "declarative_ops",
      ].includes(key) &&
      value &&
      Object.keys(value).length,
  );

  return (
    <dl className="space-y-2 text-xs">
      {Object.entries(grants).map(([key, label]) => {
        const values = release[key as keyof typeof grants];
        return (
          <div
            key={key}
            className="grid gap-1 sm:grid-cols-[9rem_minmax(0,1fr)]"
          >
            <dt className="text-muted-foreground">{t(label)}</dt>
            <dd className="break-words font-mono">
              {values?.length ? values.join(", ") : t("catalog.none")}
            </dd>
          </div>
        );
      })}
      {declarations.length > 0 && (
        <div>
          <dt className="sr-only">{t("catalog.contracts")}</dt>
          <dd>
            <details className="group">
              <summary className="cursor-pointer font-medium">
                {t("catalog.contracts")}
              </summary>
              {declarations.map(([key, value]) => (
                <div key={key} className="mt-2 space-y-1">
                  <p className="font-medium">{key}</p>
                  {(Array.isArray(value) ? value : [value]).map(
                    (item, index) => (
                      <p
                        key={index}
                        className="break-all font-mono text-muted-foreground"
                      >
                        {typeof item === "string" ? item : JSON.stringify(item)}
                      </p>
                    ),
                  )}
                </div>
              ))}
            </details>
          </dd>
        </div>
      )}
      {risk.length > 0 && (
        <div className="font-medium text-destructive">
          {t("page.plugins.high_risk_scopes")} · {risk.join(", ")}
        </div>
      )}
    </dl>
  );
}

export function matchesReview(target: CatalogTarget, preview: CatalogPreview) {
  const release = preview?.release;
  return Boolean(
    release &&
    preview.review_id &&
    preview.signature_valid === true &&
    preview.id === target.id &&
    preview.publisher &&
    (!target.publisher || preview.publisher === target.publisher) &&
    preview.source_id != null &&
    String(preview.source_id) === String(target.source_id) &&
    (!release.status || release.status === "available") &&
    release.version &&
    release.version === target.release?.version &&
    release.digest &&
    release.digest === target.release?.digest &&
    (target.action === "install"
      ? !preview.active_version
      : !!target.active_version &&
        preview.active_version === target.active_version) &&
    ["all", "restricted", "none"].includes(preview.visibility) &&
    Object.keys(grants).every((key) => {
      const items = release[key as keyof typeof grants];
      return (
        Array.isArray(items) &&
        items.every((item) => typeof item === "string" && item.trim())
      );
    }),
  );
}

function ReleaseNotes({ release }: { release: CatalogRelease }) {
  const { t, i18n } = useTranslation();
  const notes = release.release_notes;
  const note =
    notes?.[i18n?.language?.startsWith("zh") ? "zh-CN" : "en"] ?? notes?.en;
  return (
    <div className="space-y-1 break-words text-xs text-muted-foreground">
      <p>{note?.summary || t("catalog.notes_unknown")}</p>
      {note?.upgrade_steps && (
        <p className="text-foreground">
          {t("catalog.steps")} · {note.upgrade_steps}
        </p>
      )}
    </div>
  );
}

function AccessSummary({ preview }: { preview: CatalogPreview }) {
  const { t } = useTranslation();
  const policy = preview.visibility_policy;
  return (
    <div className="space-y-1">
      <p>
        {t("page.open_platform.plugins.visibility_mode_label")} ·{" "}
        {t(`catalog.visibility.${preview.visibility}`)}
      </p>
      {preview.domain_scope && (
        <p>
          {t("catalog.domains")} ·{" "}
          {preview.domain_scope === "all"
            ? t("catalog.visibility.all")
            : preview.domain_ids?.join(", ") || t("catalog.none")}
        </p>
      )}
      {policy && preview.visibility === "restricted" && (
        <p>
          {t(
            `page.open_platform.plugins.visibility_mode.${policy.visibility_mode}`,
          )}
        </p>
      )}
      {policy &&
        (
          [
            "domain_ids",
            "group_ids",
            "department_ids",
            "denied_domain_ids",
            "denied_group_ids",
            "denied_department_ids",
          ] as const
        ).map((key) =>
          policy[key]?.length ? (
            <p key={key}>
              {t(`catalog.${key}`)} · {policy[key]?.join(", ")}
            </p>
          ) : null,
        )}
    </div>
  );
}

function Preview({
  target,
  preview,
}: {
  target: CatalogTarget;
  preview: CatalogPreview;
}) {
  const { t } = useTranslation();
  const { release } = preview;
  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
        <span>
          {preview.publisher} · {t("catalog.source", { id: preview.source_id })}
        </span>
        <span className="inline-flex items-center gap-1">
          <ShieldCheck className="size-3.5" />
          {t("catalog.package_verified")}
        </span>
      </div>
      <code className="block break-all text-muted-foreground">
        {release.digest}
      </code>
      <ReleaseNotes release={release} />
      <PermissionList release={release} />
      {target.action !== "install" &&
        Object.entries(preview.permission_diff ?? {}).map(([key, values]) =>
          Array.isArray(values) && values.length > 0 ? (
            <p key={key} className="break-words font-medium">
              {t(`catalog.diff.${key}`, { defaultValue: key })} ·{" "}
              {values.join(", ")}
            </p>
          ) : null,
        )}
      <AccessSummary preview={preview} />
      {target.action === "restore" && (
        <p className="font-medium text-destructive">
          {preview.local != null &&
            t(
              preview.local
                ? "catalog.restore_local"
                : "catalog.restore_remote",
            )}{" "}
          {t("catalog.restore_notice")}
        </p>
      )}
    </div>
  );
}

type Row = {
  target: CatalogTarget;
  preview?: CatalogPreview;
  error?: string;
  result?: string;
};
export function catalogOutcome(
  response: PluginInstallResponse,
  action: CatalogTarget["action"],
  enable: boolean,
) {
  if (response.skipped) return "skipped";
  if (
    response.pending_approval ||
    response.plugin?.status === "pending_reapproval"
  )
    return "pending";
  if (action === "install") {
    if (response.enable_error || (enable && !response.plugin?.enabled))
      return "enable_failed";
    return response.plugin?.enabled ? "enabled" : "installed";
  }
  return action === "restore" ? "restored" : "updated";
}

export function CatalogReviewDialog({
  targets,
  onClose,
  onApplied,
}: {
  targets: CatalogTarget[];
  onClose: () => void;
  onApplied: (result: {
    pluginId: string;
    enabled: boolean;
  }) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const format = useApiErrorMessage();
  const feedback = useRef({ t, format });
  feedback.current = { t, format };
  const [rows, setRows] = useState<Row[]>([]);
  const [stepUp, setStepUp] = useState(false);
  const [autoEnable, setAutoEnable] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [batch, setBatch] = useState(targets);
  const [complete, setComplete] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  const lock = useRef(false);
  useEffect(() => {
    let current = true;
    setAutoEnable(false);
    setRows([]);
    setComplete(false);
    setRefreshError("");
    void Promise.all(
      batch.map(async (target): Promise<Row> => {
        try {
          const preview = await previewCatalogTarget(target);
          if (!matchesReview(target, preview))
            return {
              target,
              error: feedback.current.t("catalog.review_changed"),
            };
          return { target, preview };
        } catch (error) {
          return { target, error: feedback.current.format(error) };
        }
      }),
    ).then((next) => {
      if (current) setRows(next);
    });
    return () => {
      current = false;
    };
  }, [batch, attempt]);

  const ready = rows.filter((r) => r.preview && !r.error);
  const install = batch.length === 1 && batch[0]?.action === "install";
  const restore = batch.length === 1 && batch[0]?.action === "restore";
  const unfinished = rows.filter(
    (row) => row.result === "failed" || row.result === "skipped",
  );
  const submit = async (token: string) => {
    if (lock.current || complete || !ready.length) return;
    lock.current = true;
    setStepUp(false);
    setSubmitting(true);
    let first: { pluginId: string; enabled: boolean } | undefined;
    const next: Row[] = [];
    for (const row of rows) {
      const { target, preview } = row;
      if (!preview) {
        next.push({ ...row, result: "skipped" });
        continue;
      }
      try {
        const res = await commitCatalogTarget(
          target.action,
          preview,
          autoEnable,
          token,
        );
        const result = catalogOutcome(res, target.action, autoEnable);
        next.push({ ...row, result, error: res.enable_error });
        if (!first && !res.skipped)
          first = { pluginId: preview.id, enabled: !!res.plugin?.enabled };
      } catch (error) {
        next.push({ ...row, result: "failed", error: format(error) });
      }
    }
    setRows(next);
    setComplete(true);
    try {
      if (first) await onApplied(first);
    } catch (error) {
      setRefreshError(format(error));
    } finally {
      setSubmitting(false);
      lock.current = false;
    }
  };
  const confirm = install
    ? autoEnable
      ? t("page.plugins.wizard_install_and_enable")
      : t("page.plugins.wizard_install_only")
    : restore
      ? t("page.plugins.compat_downgrade_now")
      : t("catalog.confirm_updates", { count: ready.length });
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !submitting && !stepUp) onClose();
        }}
      >
        <DialogContent className="max-h-[90dvh] max-w-2xl grid-cols-1 overflow-y-auto p-4 sm:p-6">
          <DialogHeader className="pr-5">
            <DialogTitle>
              {t(
                complete
                  ? "catalog.results"
                  : install
                    ? "page.plugins.wizard_install_title"
                    : restore
                      ? "page.plugins.compat_downgrade_now"
                      : "catalog.review_updates",
              )}
            </DialogTitle>
            <DialogDescription>
              {t(
                complete
                  ? install
                    ? "catalog.after_install"
                    : "catalog.check_results"
                  : "catalog.review_hint",
              )}
            </DialogDescription>
          </DialogHeader>
          {!rows.length && <p role="status">{t("catalog.verifying")}</p>}
          {rows.map(({ target, preview, error, result }) => (
            <section
              key={target.id}
              className="min-w-0 space-y-2 border-t pt-3 text-sm"
            >
              <h3 className="flex flex-wrap items-center justify-between gap-1 font-semibold">
                <span className="break-all">{target.name || target.id}</span>
                <span className="tabular-nums">
                  {target.active_version && `v${target.active_version} → `}v
                  {target.release?.version}
                </span>
              </h3>
              {target.name && target.name !== target.id && (
                <p className="text-xs text-muted-foreground">{target.id}</p>
              )}
              {preview && !complete && (
                <Preview target={target} preview={preview} />
              )}
              {result && <p role="status">{t(`catalog.result.${result}`)}</p>}
              {error && (
                <p role="alert" className="break-words text-destructive">
                  {error}
                </p>
              )}
            </section>
          ))}
          {refreshError && <p role="alert">{refreshError}</p>}
          {!complete && install && ready.length > 0 && (
            <label className="flex cursor-pointer gap-2 border-t pt-4 text-sm">
              <Checkbox
                checked={autoEnable}
                disabled={submitting || stepUp}
                onCheckedChange={(checked) => setAutoEnable(checked === true)}
              />
              {t("catalog.enable")}
            </label>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            {complete && unfinished.length > 0 && (
              <Button
                disabled={submitting}
                onClick={() => setBatch(unfinished.map((row) => row.target))}
              >
                {t("catalog.retry_failed")}
              </Button>
            )}
            <Button
              data-testid="catalog-close"
              variant="outline"
              disabled={submitting}
              onClick={onClose}
            >
              {t(complete ? "action.close" : "action.cancel")}
            </Button>
            {!complete && ready.length < rows.length && (
              <Button
                variant="outline"
                disabled={submitting}
                onClick={() => setAttempt((a) => a + 1)}
              >
                {t("action.retry")}
              </Button>
            )}
            {!complete && (
              <Button
                disabled={!ready.length || submitting || stepUp}
                onClick={() => setStepUp(true)}
              >
                {confirm}
              </Button>
            )}
            {complete &&
              install &&
              ["installed", "enabled", "enable_failed"].includes(
                rows[0]?.result ?? "",
              ) && (
                <Button asChild>
                  <Link
                    to={`/console/plugins/${encodeURIComponent(targets[0].id)}`}
                  >
                    {t("workspace.apps.settings")}
                  </Link>
                </Button>
              )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <StepUpDialog
        description={t("catalog.step_up")}
        open={stepUp}
        onOpenChange={setStepUp}
        onVerified={(token) => void submit(token)}
      />
    </>
  );
}

export function CatalogHistory({
  id,
  source,
  onClose,
}: {
  id: string;
  source?: number | string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const format = useApiErrorMessage();
  const formatRef = useRef(format);
  formatRef.current = format;
  const [entry, setEntry] = useState<CatalogPluginEntry>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void catalogDetail(id, source)
      .then((data) => {
        if (current) setEntry(data);
      })
      .catch((err) => {
        if (current) setError(formatRef.current(err));
      });
    return () => {
      current = false;
    };
  }, [id, source]);
  const meta = entry?.i18n?.[i18n?.language?.startsWith("zh") ? "zh-CN" : "en"];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] max-w-2xl grid-cols-1 overflow-y-auto">
        <DialogHeader className="pr-5">
          <DialogTitle>
            {meta?.name || entry?.name || id} ·{" "}
            {t("page.plugins.version_history")}
          </DialogTitle>
          <DialogDescription>
            {meta?.description || entry?.description || entry?.publisher || id}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert">{error}</p>
        ) : !entry ? (
          <p role="status">{t("catalog.loading")}</p>
        ) : !entry.releases?.length ? (
          <p>{t("page.plugins.no_versions")}</p>
        ) : (
          entry.releases.map((release) => (
            <section
              key={release.version}
              className="space-y-1 border-t pt-3 text-sm"
            >
              <h3 className="font-medium">
                v{release.version}{" "}
                {release.status &&
                  t(`catalog.status.${release.status}`, {
                    defaultValue: release.status,
                  })}
              </h3>
              {release.status_reason && <p>{release.status_reason}</p>}
              {release.replacement_version && (
                <p>
                  {t("catalog.replacement", {
                    version: release.replacement_version,
                  })}
                </p>
              )}
              <ReleaseNotes release={release} />
              <code className="block break-all text-xs text-muted-foreground">
                {release.digest}
              </code>
            </section>
          ))
        )}
      </DialogContent>
    </Dialog>
  );
}
