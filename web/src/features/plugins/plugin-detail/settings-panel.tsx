import type { FormEvent } from "react";
import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { Save } from "lucide-react";
import { InlineAlert } from "@/components/console";
import { Button } from "@/components/ui/button";
import { JsonSchemaForm } from "@/features/openplatform/json-schema-form";
import type { ExtendedPluginRecord } from "../types";

export function PluginSettingsPanel({
  plugin,
  pid,
  configDraft,
  configSecrets,
  configLoadError,
  configDecryptionReset,
  savingConfig,
  runningActionId,
  canWritePlugins,
  setConfigDraft,
  handleSaveConfig,
  handleRunAction,
}: {
  plugin: ExtendedPluginRecord;
  pid: string;
  configDraft: Record<string, unknown>;
  configSecrets: Record<string, boolean>;
  configLoadError: string | null;
  configDecryptionReset: boolean;
  savingConfig: boolean;
  runningActionId: string | null;
  canWritePlugins: boolean;
  setConfigDraft: Dispatch<SetStateAction<Record<string, unknown>>>;
  handleSaveConfig: (event: FormEvent) => void | Promise<void>;
  handleRunAction: (actionId: string) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      {configLoadError && (
        <InlineAlert
          variant="destructive"
          title={t("page.open_platform.plugins.config_load_error")}
          message={configLoadError}
        />
      )}
      {configDecryptionReset && (
        <InlineAlert
          variant="warning"
          title={t("page.plugins.decryption_reset_title", {
            defaultValue: "Secrets need re-entry",
          })}
          message={t("page.plugins.decryption_reset_desc", {
            defaultValue:
              "Existing encrypted secret fields could not be decrypted and must be re-entered.",
          })}
        />
      )}

      <form onSubmit={handleSaveConfig} className="space-y-4">
        <JsonSchemaForm
          schema={plugin.manifest?.config_schema}
          value={configDraft}
          configuredFields={configSecrets}
          i18nPrefix={`plugin.${pid}.config`}
          onChange={setConfigDraft}
          onAction={(actionId) => void handleRunAction(actionId)}
          runningActionId={runningActionId}
        />

        {canWritePlugins && (
          <div className="sticky bottom-0 z-10 flex items-center justify-end gap-2 rounded-lg border border-border bg-background/95 px-4 py-3 backdrop-blur">
            <Button type="submit" disabled={savingConfig}>
              <Save className="h-4 w-4 mr-1.5" />
              {savingConfig
                ? t("common.saving", { defaultValue: "Saving…" })
                : t("action.save", { defaultValue: "Save Settings" })}
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}
