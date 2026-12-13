import { useTranslation } from "react-i18next";
import { Play, RotateCcw } from "lucide-react";
import { InlineAlert } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { ResolvedExtensionMeta } from "@/lib/extension-meta";
import { SuperAdminHint } from "../plugin-lifecycle";
import {
  getActionButtonVariant,
  type ExtendedPluginRecord,
  type PluginActionManifest,
} from "../types";

export function PluginOverviewPanel({
  plugin,
  pluginMeta,
  pid,
  version,
  canWritePlugins,
  canManageLifecycle,
  restoring,
  runningActionId,
  handleRestore,
  handleToggleEnable,
  handleToggleAutoUpdate,
  handleRunAction,
}: {
  plugin: ExtendedPluginRecord;
  pluginMeta: ResolvedExtensionMeta | null;
  pid: string;
  version: string;
  canWritePlugins: boolean;
  canManageLifecycle: boolean;
  restoring: boolean;
  runningActionId: string | null;
  handleRestore: () => void | Promise<void>;
  handleToggleEnable: () => void | Promise<void>;
  handleToggleAutoUpdate: (next: boolean) => void | Promise<void>;
  handleRunAction: (actionId: string) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      {plugin.last_error && (
        <InlineAlert
          variant="destructive"
          title={t("page.plugins.runtime_error", {
            defaultValue: "Runtime Error",
          })}
          message={plugin.last_error}
        />
      )}

      {plugin.incompatible_reason && (
        <InlineAlert
          variant="warning"
          title={t("page.plugins.incompatible_inline", {
            defaultValue: "Incompatible with current core version.",
          })}
          message={
            plugin.incompatible_reason.failed_contracts
              ?.map(
                (fc) =>
                  `${fc.kind} ${fc.id}: required ${fc.required}, actual ${fc.actual}`,
              )
              .join("; ") ?? ""
          }
          action={
            plugin.was_enabled_before_incompat && canWritePlugins ? (
              <SuperAdminHint allowed={canManageLifecycle}>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={restoring || !canManageLifecycle}
                  onClick={() => void handleRestore()}
                >
                  <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                  {t("page.plugins.restore", { defaultValue: "Restore" })}
                </Button>
              </SuperAdminHint>
            ) : undefined
          }
        />
      )}

      <section className="rounded-lg border border-border bg-card p-5 space-y-4">
        <h3 className="text-[15px] font-semibold">
          {t("page.plugins.metadata_title", {
            defaultValue: "Package Details",
          })}
        </h3>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-xs">
          <div>
            <dt className="text-muted-foreground">
              {t("page.plugins.plugin_id", { defaultValue: "Plugin ID" })}
            </dt>
            <dd className="font-mono mt-0.5">{pid}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {t("page.open_platform.plugins.active_version")}
            </dt>
            <dd className="font-mono mt-0.5">v{version}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {t("page.plugins.publisher", { defaultValue: "Publisher" })}
            </dt>
            <dd className="mt-0.5 flex items-center gap-1.5">
              <span>
                {plugin.publisher ?? plugin.manifest?.publisher ?? "-"}
              </span>
              {plugin.approved_by_operator && (
                <Badge variant="success" className="text-[10px]">
                  {t("page.plugins.approved", {
                    defaultValue: "Approved",
                  })}
                </Badge>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {t("page.plugins.digest", { defaultValue: "Image Digest" })}
            </dt>
            <dd className="font-mono truncate mt-0.5">
              {plugin.image_digest ?? "-"}
            </dd>
          </div>
        </dl>
      </section>

      {pluginMeta?.readme && (
        <section className="rounded-lg border border-border bg-card p-5 space-y-4">
          <h3 className="text-[15px] font-semibold">
            {t("page.plugins.readme", { defaultValue: "README" })}
          </h3>
          <div className="text-xs text-foreground whitespace-pre-wrap leading-relaxed">
            {pluginMeta.readme}
          </div>
        </section>
      )}

      <section className="rounded-lg border border-border bg-card p-5 space-y-4">
        <h3 className="text-[15px] font-semibold">
          {t("page.plugins.controls_title", {
            defaultValue: "Runtime Controls",
          })}
        </h3>
        <div className="flex items-center justify-between gap-4 py-1">
          <div className="space-y-0.5">
            <div className="text-xs font-medium">
              {t("page.plugins.enabled_label", {
                defaultValue: "Enable Plugin",
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              {t("page.plugins.enabled_desc", {
                defaultValue:
                  "Run this plugin in the WASM host and expose its slots and hooks.",
              })}
            </p>
          </div>
          {/* Disabling stays a plain plugins:write action. */}
          <SuperAdminHint allowed={canManageLifecycle || plugin.enabled}>
            <Switch
              checked={Boolean(plugin.enabled)}
              disabled={
                !canWritePlugins || (!canManageLifecycle && !plugin.enabled)
              }
              onCheckedChange={() => void handleToggleEnable()}
            />
          </SuperAdminHint>
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-border pt-3">
          <div className="space-y-0.5">
            <div className="text-xs font-medium">
              {t("page.open_platform.plugins.auto_update")}
            </div>
            <p className="text-xs text-muted-foreground">
              {t("page.plugins.auto_update_desc", {
                defaultValue:
                  "Automatically install compatible updates from trusted catalog sources.",
              })}
            </p>
          </div>
          <SuperAdminHint allowed={canManageLifecycle}>
            <Switch
              checked={Boolean(plugin.auto_update)}
              disabled={!canWritePlugins || !canManageLifecycle}
              onCheckedChange={(c) => void handleToggleAutoUpdate(c)}
            />
          </SuperAdminHint>
        </div>

        {(plugin.manifest?.actions?.length ?? 0) > 0 && canWritePlugins && (
          <div className="border-t border-border pt-3 space-y-2">
            <div className="text-xs font-medium">
              {t("page.plugins.quick_actions", {
                defaultValue: "Quick Actions",
              })}
            </div>
            <div className="flex flex-wrap gap-2">
              {plugin.manifest?.actions?.map((action: PluginActionManifest) => (
                <Button
                  key={action.id}
                  size="sm"
                  variant={getActionButtonVariant(action.kind)}
                  disabled={!plugin.enabled || runningActionId === action.id}
                  onClick={() => void handleRunAction(action.id)}
                >
                  <Play className="h-3.5 w-3.5 mr-1.5" />
                  {t(action.label_key, { defaultValue: action.id })}
                </Button>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
