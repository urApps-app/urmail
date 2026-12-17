import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ExternalLink, Plus, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import {
  deletePersonalDeclarativeApp,
  listPersonalDeclarativeApps,
  parseManifestDocument,
  previewPersonalDeclarativeApp,
  savePersonalDeclarativeApp,
} from "./api";
import { buildTemplateManifest, DECLARATIVE_TEMPLATES } from "./templates";
import type { DeclarativePreview } from "./types";

interface PersonalAppsPanelProps {
  onOpenApp: (appId: string) => void;
  onChanged: () => Promise<void> | void;
}

export function PersonalAppsPanel({
  onOpenApp,
  onChanged,
}: PersonalAppsPanelProps) {
  const { t, i18n } = useTranslation();
  const isZh = (i18n.language || "").toLowerCase().startsWith("zh");
  const qc = useQueryClient();

  const [editorOpen, setEditorOpen] = useState(false);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<DeclarativePreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const personalQuery = useQuery({
    queryKey: ["workspace", "personal-declarative-apps"],
    queryFn: listPersonalDeclarativeApps,
    retry: false,
  });

  const policy = personalQuery.data?.policy;
  const mailboxId = personalQuery.data?.mailbox_id ?? 1;
  const personalApps = personalQuery.data?.apps ?? [];

  const previewMut = useMutation({
    mutationFn: async () => {
      const doc = parseManifestDocument(text);
      if (!doc) {
        throw new Error(
          t("declarative_app.personal.invalid_json", {
            defaultValue: "Invalid JSON manifest.",
          }),
        );
      }
      return previewPersonalDeclarativeApp(doc);
    },
    onSuccess: (res) => {
      setPreview(res);
      setError(null);
    },
    onError: (err) => {
      setPreview(null);
      setError(err instanceof Error ? err.message : String(err));
    },
  });

  const saveMut = useMutation({
    mutationFn: async () => {
      const doc = parseManifestDocument(text);
      if (!doc) {
        throw new Error(
          t("declarative_app.personal.invalid_json", {
            defaultValue: "Invalid JSON manifest.",
          }),
        );
      }
      return savePersonalDeclarativeApp(doc);
    },
    onSuccess: async (saved) => {
      toast.success(
        t("declarative_app.personal.saved", {
          defaultValue: "Personal app saved and enabled.",
        }),
      );
      setEditorOpen(false);
      setText("");
      setPreview(null);
      setError(null);
      await qc.invalidateQueries({
        queryKey: ["workspace", "personal-declarative-apps"],
      });
      await onChanged();
      if (saved?.id) {
        onOpenApp(saved.id);
      }
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : String(err));
    },
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => deletePersonalDeclarativeApp(id),
    onSuccess: async () => {
      toast.success(
        t("declarative_app.personal.deleted", {
          defaultValue: "Personal app removed.",
        }),
      );
      await qc.invalidateQueries({
        queryKey: ["workspace", "personal-declarative-apps"],
      });
      await onChanged();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const loadTemplate = (templateId: string) => {
    const manifest = buildTemplateManifest(templateId, "personal", mailboxId);
    setText(JSON.stringify(manifest, null, 2));
    setPreview(null);
    setError(null);
    setEditorOpen(true);
  };

  if (personalQuery.isError) {
    return null;
  }

  return (
    <section
      data-testid="workspace-personal-declarative-section"
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[var(--um-ink)]">
            {t("declarative_app.personal.title", {
              defaultValue: "My Self-Built Apps",
            })}
          </h2>
          <p className="text-xs text-[var(--um-ink-secondary)]">
            {t("declarative_app.personal.subtitle", {
              defaultValue:
                "Create private no-code declarative apps and dashboard widgets for your own workspace.",
            })}
          </p>
        </div>
        {policy?.personal_enabled !== false && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setEditorOpen((v) => !v)}
          >
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            {editorOpen
              ? t("common.cancel", { defaultValue: "Cancel" })
              : t("declarative_app.personal.create", {
                  defaultValue: "New Personal App",
                })}
          </Button>
        )}
      </div>

      {policy && !policy.personal_enabled && (
        <div className="rounded-lg border border-[var(--um-border)] bg-[var(--um-surface-muted)] px-4 py-3 text-xs text-[var(--um-ink-secondary)]">
          {t("declarative_app.personal.disabled_hint", {
            defaultValue:
              "Personal declarative apps are currently disabled by your administrator.",
          })}
        </div>
      )}

      {editorOpen && policy?.personal_enabled !== false && (
        <div className="space-y-3 rounded-lg border border-[var(--um-border)] bg-[var(--um-surface)] p-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--um-ink-secondary)]">
              <Sparkles className="h-3.5 w-3.5" />
              {t("declarative_app.templates.label", {
                defaultValue: "Start from a template",
              })}
            </div>
            <div className="flex flex-wrap gap-2">
              {DECLARATIVE_TEMPLATES.map((tpl) => (
                <Button
                  key={tpl.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => loadTemplate(tpl.id)}
                  title={isZh ? tpl.descriptionZh : tpl.descriptionEn}
                >
                  {isZh ? tpl.titleZh : tpl.titleEn}
                </Button>
              ))}
            </div>
          </div>

          <Textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setPreview(null);
              setError(null);
            }}
            rows={12}
            spellCheck={false}
            placeholder={`{"schema_version": 5, "kind": "plugin", "runtime": "declarative", "id": "user.${mailboxId}.my-app", "publisher": "user", ...}`}
            className="font-mono text-xs"
          />

          {error && (
            <div className="rounded-md border border-[var(--um-danger-border)] bg-[var(--um-danger-bg)] px-3 py-2 text-xs text-[var(--um-danger-text)]">
              {error}
            </div>
          )}

          {preview && (
            <div className="space-y-1.5 rounded-md border border-[var(--um-border)] bg-[var(--um-surface-muted)] p-3 text-xs">
              <div className="font-medium text-[var(--um-ink)]">
                {preview.valid
                  ? t("declarative_app.personal.preview_ok", {
                      defaultValue:
                        "Validation passed. Ready to save and enable.",
                    })
                  : t("declarative_app.personal.preview_failed", {
                      defaultValue: "Validation found issues:",
                    })}
              </div>
              {preview.permissions?.allowed_hosts &&
                preview.permissions.allowed_hosts.length > 0 && (
                  <div className="text-[var(--um-ink-secondary)]">
                    {t("declarative_app.personal.http_hosts", {
                      defaultValue: "External HTTPS hosts: ",
                    })}
                    <span className="font-mono">
                      {preview.permissions.allowed_hosts.join(", ")}
                    </span>
                  </div>
                )}
              {preview.issues.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-4 text-[var(--um-danger-text)]">
                  {preview.issues.map((is, idx) => (
                    <li key={`${is.path}-${idx}`}>
                      <span className="font-mono">{is.path || "/"}</span> [
                      {is.code}]: {is.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!text.trim() || previewMut.isPending}
              onClick={() => previewMut.mutate()}
            >
              {t("declarative_app.preview_btn", { defaultValue: "Validate" })}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!text.trim() || saveMut.isPending}
              onClick={() => saveMut.mutate()}
            >
              {t("declarative_app.personal.save_enable", {
                defaultValue: "Save & Enable",
              })}
            </Button>
          </div>
        </div>
      )}

      {personalApps.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {personalApps.map((app) => (
            <div
              key={app.id}
              className="flex flex-col justify-between rounded-lg border border-[var(--um-border)] bg-[var(--um-surface)] p-4"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="truncate text-sm font-semibold text-[var(--um-ink)]">
                    {app.manifest?.name || app.id}
                  </h3>
                  <span className="rounded bg-[var(--um-surface-muted)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--um-ink-secondary)]">
                    v{app.version}
                  </span>
                </div>
                <p className="line-clamp-2 text-xs text-[var(--um-ink-secondary)]">
                  {app.manifest?.description || app.id}
                </p>
              </div>
              <div className="mt-3 flex items-center justify-end gap-2 border-t border-[var(--um-border)] pt-2.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={deleteMut.isPending}
                  onClick={() => deleteMut.mutate(app.id)}
                >
                  <Trash2 className="mr-1 h-3.5 w-3.5" />
                  {t("common.delete", { defaultValue: "Delete" })}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onOpenApp(app.id)}
                >
                  <ExternalLink className="mr-1 h-3.5 w-3.5" />
                  {t("common.open", { defaultValue: "Open" })}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
