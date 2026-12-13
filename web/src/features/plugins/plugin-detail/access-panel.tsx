import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { PluginVisibilityPanel } from "@/features/openplatform/plugin-visibility-panel";
import { SuperAdminHint } from "../plugin-lifecycle";
import type { DomainItem } from "../types";

export function PluginAccessPanel({
  pid,
  displayName,
  canWritePlugins,
  canManageLifecycle,
  domains,
  domainScope,
  selectedDomainIds,
  savingDomainScope,
  setDomainScope,
  setSelectedDomainIds,
  handleSaveDomainScope,
}: {
  pid: string;
  displayName: string;
  canWritePlugins: boolean;
  canManageLifecycle: boolean;
  domains: DomainItem[];
  domainScope: "all" | "selected";
  selectedDomainIds: number[];
  savingDomainScope: boolean;
  setDomainScope: Dispatch<SetStateAction<"all" | "selected">>;
  setSelectedDomainIds: Dispatch<SetStateAction<number[]>>;
  handleSaveDomainScope: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      <PluginVisibilityPanel
        pluginId={pid}
        pluginName={displayName}
        canWrite={canWritePlugins}
      />

      <section className="rounded-lg border border-border bg-card p-5 space-y-4">
        <div className="space-y-1">
          <h3 className="text-[15px] font-semibold">
            {t("page.plugins.domain_scope_title", {
              defaultValue: "Domain Scope",
            })}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t("page.plugins.domain_scope_desc", {
              defaultValue:
                "Restrict which mail domains this plugin can operate on.",
            })}
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="radio"
              name="domain-scope-mode"
              checked={domainScope === "all"}
              onChange={() => setDomainScope("all")}
              disabled={!canWritePlugins}
            />
            <span>
              {t("page.plugins.domain_scope_all", {
                defaultValue: "All domains",
              })}
            </span>
          </label>
          <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="radio"
              name="domain-scope-mode"
              checked={domainScope === "selected"}
              onChange={() => setDomainScope("selected")}
              disabled={!canWritePlugins}
            />
            <span>
              {t("page.plugins.domain_scope_selected", {
                defaultValue: "Selected domains only",
              })}
            </span>
          </label>
        </div>

        {domainScope === "selected" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-md border border-border p-3 max-h-60 overflow-y-auto">
            {domains.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("page.plugins.no_domains", {
                  defaultValue: "No domains available.",
                })}
              </p>
            ) : (
              domains.map((d) => {
                const label = d.name || d.domain || `#${d.id}`;
                const checked = selectedDomainIds.includes(d.id);
                return (
                  <label
                    key={d.id}
                    className="flex items-center gap-2 text-xs cursor-pointer"
                  >
                    <Checkbox
                      checked={checked}
                      disabled={!canWritePlugins}
                      onCheckedChange={(next) => {
                        setSelectedDomainIds((prev) =>
                          next
                            ? [...prev, d.id]
                            : prev.filter((x) => x !== d.id),
                        );
                      }}
                    />
                    <span className="truncate">{label}</span>
                  </label>
                );
              })
            )}
          </div>
        )}

        {canWritePlugins && (
          <div className="flex justify-end">
            <SuperAdminHint allowed={canManageLifecycle}>
              <Button
                type="button"
                size="sm"
                disabled={savingDomainScope || !canManageLifecycle}
                onClick={() => void handleSaveDomainScope()}
              >
                <Save className="h-3.5 w-3.5 mr-1.5" />
                {savingDomainScope
                  ? t("common.saving", { defaultValue: "Saving…" })
                  : t("page.plugins.save_domain_scope", {
                      defaultValue: "Save Domain Scope",
                    })}
              </Button>
            </SuperAdminHint>
          </div>
        )}
      </section>
    </div>
  );
}
