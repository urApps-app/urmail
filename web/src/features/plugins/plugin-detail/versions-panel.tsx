import type { ColumnDef } from "@tanstack/react-table";
import { useTranslation } from "react-i18next";
import { ArrowUpCircle, History, RefreshCw } from "lucide-react";
import { DataTable, InlineAlert } from "@/components/console";
import { Button } from "@/components/ui/button";
import { SuperAdminHint } from "../plugin-lifecycle";
import type {
  CatalogUpdateRecord,
  ExtendedPluginRecord,
  PluginPackageVersion,
} from "../types";

export function PluginVersionsPanel({
  plugin,
  catalogUpdate,
  packages,
  loadingPackages,
  upgrading,
  restoring,
  canWritePlugins,
  canManageLifecycle,
  versionColumns,
  handleUpgrade,
  handleRestore,
  loadPackages,
}: {
  plugin: ExtendedPluginRecord;
  catalogUpdate: CatalogUpdateRecord | null;
  packages: PluginPackageVersion[];
  loadingPackages: boolean;
  upgrading: boolean;
  restoring: boolean;
  canWritePlugins: boolean;
  canManageLifecycle: boolean;
  versionColumns: ColumnDef<PluginPackageVersion, unknown>[];
  handleUpgrade: () => void;
  handleRestore: () => void | Promise<void>;
  loadPackages: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      {catalogUpdate && (
        <InlineAlert
          variant={
            catalogUpdate.action === "compat_downgrade" ? "warning" : "info"
          }
          title={
            catalogUpdate.action === "compat_downgrade"
              ? t("page.plugins.compat_downgrade_available_inline", {
                  defaultValue:
                    "Compatible version {{version}} is available (downgrade to restore compatibility).",
                  version: catalogUpdate.release.version,
                })
              : t("page.plugins.update_available_inline", {
                  defaultValue: "Version {{version}} is available.",
                  version: catalogUpdate.release.version,
                })
          }
          message={`${t("page.plugins.source", { defaultValue: "Source" })}: ${catalogUpdate.source_name}`}
          action={
            canWritePlugins ? (
              <Button
                size="sm"
                disabled={upgrading}
                onClick={() => void handleUpgrade()}
              >
                <ArrowUpCircle className="h-3.5 w-3.5 mr-1.5" />
                {upgrading
                  ? t("page.plugins.updating", {
                      defaultValue: "Updating…",
                    })
                  : catalogUpdate.action === "compat_downgrade"
                    ? t("page.plugins.compat_downgrade_now", {
                        defaultValue: "Downgrade to restore",
                      })
                    : t("page.plugins.upgrade", {
                        defaultValue: "Upgrade",
                      })}
              </Button>
            ) : undefined
          }
        />
      )}

      {(plugin.permission_diff || plugin.status === "pending_reapproval") && (
        <InlineAlert
          variant="warning"
          title={t("page.plugins.permission_diff_title", {
            defaultValue: "Expanded permissions require re-approval",
          })}
          message={[
            ...(plugin.permission_diff?.added_scopes ?? []),
            ...(plugin.permission_diff?.added_delegated_scopes ?? []),
            ...(plugin.permission_diff?.added_host_capabilities ?? []),
            ...(plugin.permission_diff?.added_allowed_hosts ?? []),
            ...(plugin.permission_diff?.added_routes ?? []),
            ...(plugin.permission_diff?.added_provider_access ?? []),
            ...(plugin.permission_diff?.elevated_hooks ?? []),
            // Show every category the backend treats as a permission
            // expansion, not only the original seven fields. (X-c361d6c451)
            ...(plugin.permission_diff?.added_published_events ?? []),
            ...(plugin.permission_diff?.added_provides ?? []),
            ...(plugin.permission_diff?.added_requires ?? []),
            ...(plugin.permission_diff?.added_collections ?? []),
            ...(plugin.permission_diff?.added_declarative_ops ?? []),
          ].join(", ")}
          action={
            canWritePlugins ? (
              <SuperAdminHint allowed={canManageLifecycle}>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={restoring || !canManageLifecycle}
                  onClick={() => void handleRestore()}
                >
                  {t("page.plugins.reapprove_restore", {
                    defaultValue: "Approve & Restore",
                  })}
                </Button>
              </SuperAdminHint>
            ) : undefined
          }
        />
      )}

      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-[15px] font-semibold">
            {t("page.plugins.version_history", {
              defaultValue: "Version History",
            })}
          </h3>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => void loadPackages()}
            disabled={loadingPackages}
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1" />
            {t("action.refresh", { defaultValue: "Refresh" })}
          </Button>
        </div>
        <DataTable
          columns={versionColumns}
          data={packages}
          getRowId={(pkg) => `${pkg.version}-${pkg.digest}`}
          loading={loadingPackages}
          skeletonRows={3}
          emptyIcon={<History className="h-5 w-5" />}
          emptyTitle={t("page.plugins.no_versions", {
            defaultValue: "No archived package versions found.",
          })}
        />
      </section>
    </div>
  );
}
