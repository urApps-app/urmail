import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowUpCircle,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { useOptionalAuth } from "@/app/auth-context";
import { useConsoleBreadcrumb } from "@/app/console-context";
import { InlineAlert, PageHeader } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { JsonSchemaForm } from "@/features/openplatform/json-schema-form";
import { PluginVisibilityPanel } from "@/features/openplatform/plugin-visibility-panel";
import { StepUpDialog } from "@/features/openplatform/step-up-dialog";
import {
  isStepUpCancelled,
  useStepUpRetry,
} from "@/features/openplatform/use-step-up-retry";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { resolveLocalizedExtensionMeta } from "@/lib/extension-meta";
import {
  disablePlugin,
  enablePlugin,
  getPluginConfig,
  invalidateConsolePluginQueries,
  listCatalogUpdates,
  listPlugins,
  restorePlugin,
  runPluginAction,
  savePluginConfig,
  setPluginAutoUpdate,
  uninstallPlugin,
  upgradePluginFromCatalog,
} from "./api";
import { isDeclarativePlugin } from "./app-store-rows";
import {
  isReapprovalRequiredError,
  ReapprovalDialog,
  SuperAdminHint,
  usePluginLifecycleErrorMessage,
  usePluginSuperAdmin,
} from "./plugin-lifecycle";
import {
  getActionButtonVariant,
  getHighRiskScopes,
  getPluginId,
  getPluginName,
  getPluginVersion,
  getRuntimeStatusVariant,
  type CatalogUpdateRecord,
  type ExtendedPluginRecord,
  type PluginActionManifest,
} from "./types";

type StepUpAction =
  | {
      kind: "approve";
      approvedScopes: string[];
      approvedHosts: string[];
    }
  | { kind: "enable" }
  | { kind: "upgrade" }
  | { kind: "uninstall"; purgeData: boolean };

function collectPermissionSummary(plugin: ExtendedPluginRecord): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  const pushAll = (list?: string[]) => {
    for (const item of list ?? []) {
      const trimmed = item.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        items.push(trimmed);
      }
    }
  };
  pushAll(plugin.approved_scopes ?? plugin.manifest?.scopes);
  pushAll(plugin.manifest?.delegated_scopes);
  pushAll(plugin.approved_hosts ?? plugin.manifest?.allowed_hosts);
  pushAll(
    plugin.approved_host_capabilities ?? plugin.manifest?.host_capabilities,
  );
  pushAll(
    plugin.manifest?.provides_capabilities ?? plugin.manifest?.capabilities,
  );
  return items;
}

export function PluginDetailPage() {
  const { pluginId, id } = useParams<{ pluginId?: string; id?: string }>();
  const rawId = pluginId ?? id;
  const pluginIdParam = rawId ? decodeURIComponent(rawId) : "";
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const errorMessageRef = useRef(errorMessage);
  errorMessageRef.current = errorMessage;

  const auth = useOptionalAuth();
  const canWritePlugins = auth ? auth.hasPermission("plugins:write") : true;
  // enable / approve / auto-update / uninstall / upgrade / restore are super-admin-only.
  const canManageLifecycle = usePluginSuperAdmin();
  const lifecycleErrorMessage = usePluginLifecycleErrorMessage();
  const { withStepUp, stepUpDialog } = useStepUpRetry();

  const [plugin, setPlugin] = useState<ExtendedPluginRecord | null>(null);
  const [catalogUpdate, setCatalogUpdate] =
    useState<CatalogUpdateRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Config state
  const [configDraft, setConfigDraft] = useState<Record<string, unknown>>({});
  const [configSecrets, setConfigSecrets] = useState<Record<string, boolean>>(
    {},
  );
  const [configDecryptionReset, setConfigDecryptionReset] = useState(false);
  const [configLoadError, setConfigLoadError] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [runningActionId, setRunningActionId] = useState<string | null>(null);

  // Lifecycle action states
  const [upgrading, setUpgrading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [togglingAutoUpdate, setTogglingAutoUpdate] = useState(false);
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [purgeData, setPurgeData] = useState(false);

  // Approval & Step-Up
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approvalConfirmed, setApprovalConfirmed] = useState(false);
  const [stepUpAction, setStepUpAction] = useState<StepUpAction | null>(null);
  const [reapprovalOpen, setReapprovalOpen] = useState(false);

  const loadPlugin = useCallback(async () => {
    if (!pluginIdParam) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const [{ plugins }, updates] = await Promise.all([
        listPlugins(),
        listCatalogUpdates().catch(() => [] as CatalogUpdateRecord[]),
      ]);
      const found =
        plugins.find((p) => getPluginId(p) === pluginIdParam) ?? null;
      setPlugin(found);
      setCatalogUpdate(updates.find((u) => u.id === pluginIdParam) ?? null);
    } catch (err: unknown) {
      setLoadError(errorMessageRef.current(err));
    } finally {
      setLoading(false);
    }
  }, [pluginIdParam]);

  useEffect(() => {
    void loadPlugin();
  }, [loadPlugin]);

  useEffect(() => {
    if (!pluginIdParam || !plugin) return;
    let cancelled = false;
    setConfigLoadError(null);
    setConfigDecryptionReset(false);
    getPluginConfig(pluginIdParam)
      .then((res) => {
        if (cancelled) return;
        setConfigDraft(res.config ?? plugin.config ?? {});
        setConfigSecrets(res.configured_secrets ?? {});
        if (res.decryption_reset_required) {
          setConfigDecryptionReset(true);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setConfigLoadError(errorMessageRef.current(err));
      });
    return () => {
      cancelled = true;
    };
  }, [pluginIdParam, plugin]);

  const pluginMeta = useMemo(() => {
    if (!plugin) return null;
    const pid = getPluginId(plugin);
    return resolveLocalizedExtensionMeta(
      {
        id: pid,
        kind: "plugin",
        name: plugin.manifest?.name ?? getPluginName(plugin),
        description: plugin.manifest?.description,
        readme: plugin.manifest?.readme,
        i18n: plugin.manifest?.i18n,
      },
      i18n?.language ?? "en",
      t,
    );
  }, [plugin, i18n?.language, t]);

  const displayName = pluginMeta?.name ?? pluginIdParam;
  useConsoleBreadcrumb(displayName || null);

  const refreshAfterMutation = useCallback(async () => {
    await Promise.all([
      loadPlugin(),
      invalidateConsolePluginQueries(queryClient),
    ]);
  }, [loadPlugin, queryClient]);

  const handleToggleEnable = async () => {
    if (!plugin) return;
    const pid = getPluginId(plugin);
    if (plugin.enabled) {
      try {
        await disablePlugin(pid);
        toast.success(
          t("page.plugins.disabled_success", {
            defaultValue: "App disabled",
          }),
        );
        await refreshAfterMutation();
      } catch (err: unknown) {
        toast.error(errorMessage(err));
      }
      return;
    }
    if (plugin.approved_by_operator === false) {
      setApprovalConfirmed(false);
      setApprovalOpen(true);
      return;
    }
    setStepUpAction({ kind: "enable" });
  };

  const handleConfirmApproval = () => {
    if (!plugin || !approvalConfirmed) return;
    setApprovalOpen(false);
    setApprovalConfirmed(false);
    setStepUpAction({
      kind: "approve",
      approvedScopes: [
        ...(plugin.manifest?.scopes ?? []),
        ...(plugin.manifest?.delegated_scopes ?? []),
      ],
      approvedHosts: plugin.manifest?.allowed_hosts ?? [],
    });
  };

  const handleStepUpVerified = async (stepUpToken: string) => {
    if (!plugin || !stepUpAction) return;
    const action = stepUpAction;
    setStepUpAction(null);
    const pid = getPluginId(plugin);
    const formatErr = lifecycleErrorMessage;

    if (action.kind === "enable") {
      try {
        await enablePlugin(pid, stepUpToken);
        await refreshAfterMutation();
      } catch (err: unknown) {
        toast.error(formatErr(err));
      }
    } else if (action.kind === "approve") {
      try {
        await enablePlugin(pid, stepUpToken, {
          approved_scopes: action.approvedScopes,
          approved_hosts: action.approvedHosts,
        });
        toast.success(t("page.open_platform.plugins.approve_succeeded"));
        await refreshAfterMutation();
      } catch (err: unknown) {
        toast.error(formatErr(err));
      }
    } else if (action.kind === "upgrade") {
      setUpgrading(true);
      try {
        const { pendingReapproval } = await upgradePluginFromCatalog(
          pid,
          stepUpToken,
        );
        if (pendingReapproval) {
          toast.warning(t("page.open_platform.plugins.upgrade_staged"));
        } else {
          toast.success(t("page.open_platform.plugins.upgrade_succeeded"));
        }
        await refreshAfterMutation();
      } catch (err: unknown) {
        toast.error(formatErr(err));
      } finally {
        setUpgrading(false);
      }
    } else if (action.kind === "uninstall") {
      try {
        await uninstallPlugin(pid, stepUpToken, action.purgeData);
        toast.success(
          action.purgeData
            ? t("page.plugins.uninstalled_purged_success", {
                defaultValue: "App uninstalled and all data purged",
              })
            : t("page.plugins.uninstalled_success", {
                defaultValue: "App uninstalled",
              }),
        );
        await invalidateConsolePluginQueries(queryClient);
        navigate("/console/plugins", { replace: true });
      } catch (err: unknown) {
        toast.error(formatErr(err));
      }
    }
  };

  const handleToggleAutoUpdate = async (next: boolean) => {
    if (!plugin) return;
    const pid = getPluginId(plugin);
    setTogglingAutoUpdate(true);
    try {
      await withStepUp((stepUpToken) =>
        setPluginAutoUpdate(pid, next, stepUpToken),
      );
      toast.success(t("page.open_platform.plugins.auto_update_saved"));
      await refreshAfterMutation();
    } catch (err: unknown) {
      if (!isStepUpCancelled(err)) toast.error(lifecycleErrorMessage(err));
    } finally {
      setTogglingAutoUpdate(false);
    }
  };

  const handleRunAction = async (actionId: string) => {
    if (!plugin) return;
    const pid = getPluginId(plugin);
    setRunningActionId(actionId);
    try {
      const res = await runPluginAction(pid, actionId);
      const isOk = Boolean(res.ok) && !res.error;
      const baseMsg = res.message_key
        ? t(res.message_key, res.data ?? {})
        : res.message;
      const msg =
        !isOk && res.error
          ? baseMsg
            ? `${baseMsg}: ${res.error}`
            : res.error
          : (baseMsg ??
            (isOk
              ? t("page.open_platform.plugins.action_succeeded")
              : t("page.open_platform.plugins.action_failed")));
      if (isOk) toast.success(msg);
      else toast.error(msg);
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setRunningActionId(null);
    }
  };

  const handleSaveConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!plugin) return;
    setSavingConfig(true);
    try {
      await savePluginConfig(getPluginId(plugin), configDraft);
      toast.success(t("page.open_platform.plugins.config_saved"));
      await refreshAfterMutation();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setSavingConfig(false);
    }
  };

  const runRestore = async (approveExpanded: boolean) => {
    if (!plugin) return;
    setRestoring(true);
    try {
      await withStepUp((stepUpToken) =>
        restorePlugin(getPluginId(plugin), { approveExpanded, stepUpToken }),
      );
      toast.success(t("page.open_platform.plugins.restore_succeeded"));
      await refreshAfterMutation();
    } catch (err: unknown) {
      if (isStepUpCancelled(err)) return;
      if (!approveExpanded && isReapprovalRequiredError(err)) {
        setReapprovalOpen(true);
        return;
      }
      toast.error(lifecycleErrorMessage(err));
    } finally {
      setRestoring(false);
    }
  };

  const handleRestore = async () => {
    if (!plugin) return;
    if (plugin.permission_diff || plugin.status === "pending_reapproval") {
      setReapprovalOpen(true);
      return;
    }
    await runRestore(false);
  };

  if (loading && !plugin) {
    return (
      <div className="max-w-[880px] space-y-5">
        <Skeleton className="h-12 w-64 console-skeleton-fade" />
        <Skeleton className="h-44 w-full console-skeleton-fade" />
        <Skeleton className="h-52 w-full console-skeleton-fade" />
      </div>
    );
  }

  if (loadError || !plugin) {
    return (
      <div className="max-w-[880px] space-y-4">
        <PageHeader
          title={displayName}
          backTo="/console/plugins"
          backLabel={t("nav.plugins", { defaultValue: "应用中心" })}
        />
        <InlineAlert
          variant="destructive"
          title={t("common.load_failed", { defaultValue: "Failed to load" })}
          message={
            loadError ??
            t("page.plugins.not_found", { defaultValue: "App not found." })
          }
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => void loadPlugin()}
            >
              <RefreshCw className="mr-1 h-3.5 w-3.5" />
              {t("action.retry", { defaultValue: "Retry" })}
            </Button>
          }
        />
      </div>
    );
  }

  const pid = getPluginId(plugin);
  const version = getPluginVersion(plugin);
  const declarative = isDeclarativePlugin(plugin);
  const runtimeStatus = plugin.incompatible_reason
    ? "incompatible"
    : (plugin.status ?? (plugin.enabled ? "running" : "stopped"));
  const permissions = collectPermissionSummary(plugin);
  const hasConfigSchema = Boolean(
    plugin.manifest?.config_schema &&
    typeof plugin.manifest.config_schema === "object" &&
    Object.keys(
      (
        plugin.manifest.config_schema as {
          properties?: Record<string, unknown>;
        }
      ).properties ?? {},
    ).length > 0,
  );

  return (
    <div className="max-w-[880px] space-y-5 console-view-enter">
      <PageHeader
        title={displayName}
        description={pluginMeta?.description}
        backTo="/console/plugins"
        backLabel={t("nav.plugins", { defaultValue: "应用中心" })}
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-5 items-center rounded-full border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-2 font-mono text-xs text-muted-foreground">
              v{version}
            </span>
            <Badge variant={getRuntimeStatusVariant(runtimeStatus)}>
              {t(`page.plugins.status_${runtimeStatus}`, {
                defaultValue: runtimeStatus,
              })}
            </Badge>
          </div>
        }
        actions={
          <div className="inline-flex items-center gap-2.5 rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] px-3 py-1.5">
            <span className="text-xs font-medium text-foreground">
              {plugin.enabled
                ? t("page.plugins.detail_enabled", { defaultValue: "已启用" })
                : t("page.plugins.filter_disabled", { defaultValue: "已停用" })}
            </span>
            <SuperAdminHint allowed={canManageLifecycle || plugin.enabled}>
              <Switch
                checked={Boolean(plugin.enabled)}
                disabled={
                  !canWritePlugins || (!canManageLifecycle && !plugin.enabled)
                }
                aria-label={t("page.plugins.enabled_label", {
                  defaultValue: "启用应用",
                })}
                onCheckedChange={() => void handleToggleEnable()}
              />
            </SuperAdminHint>
          </div>
        }
      />

      {/* Conditional status alerts */}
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
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                  {t("page.plugins.restore", { defaultValue: "Restore" })}
                </Button>
              </SuperAdminHint>
            ) : undefined
          }
        />
      )}

      {canWritePlugins && plugin.status === "pending_reapproval" && (
        <InlineAlert
          variant="warning"
          title={t("page.plugins.permission_diff_title", {
            defaultValue: "Expanded permissions require re-approval",
          })}
          message={t("page.open_platform.plugins.upgrade_staged")}
          action={
            <SuperAdminHint allowed={canManageLifecycle}>
              <Button
                size="sm"
                variant="outline"
                disabled={restoring || !canManageLifecycle}
                onClick={() => void handleRestore()}
              >
                <ShieldAlert className="mr-1.5 h-3.5 w-3.5" />
                {t("page.plugins.reapprove_restore", {
                  defaultValue: "Approve & Restore",
                })}
              </Button>
            </SuperAdminHint>
          }
        />
      )}

      {catalogUpdate && canWritePlugins && (
        <InlineAlert
          variant="info"
          title={t("page.plugins.store_status_updatable", {
            defaultValue: "可更新 v{{version}}",
            version: catalogUpdate.release.version,
          })}
          message={t("page.plugins.update_available_inline", {
            defaultValue: "Version {{version}} is available.",
            version: catalogUpdate.release.version,
          })}
          action={
            <SuperAdminHint allowed={canManageLifecycle}>
              <Button
                size="sm"
                disabled={upgrading || !canManageLifecycle}
                onClick={() => setStepUpAction({ kind: "upgrade" })}
              >
                <ArrowUpCircle className="mr-1.5 h-3.5 w-3.5" />
                {upgrading
                  ? t("page.plugins.updating", { defaultValue: "Updating…" })
                  : t("page.plugins.update_now", {
                      defaultValue: "Update now",
                    })}
              </Button>
            </SuperAdminHint>
          }
        />
      )}

      {/* Card 1: Visibility Scope & Auto-Update */}
      <div className="space-y-4">
        <PluginVisibilityPanel
          pluginId={pid}
          pluginName={displayName}
          canWrite={canWritePlugins}
        />

        {!declarative && (
          <section className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)] px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-0.5">
                <h2 className="text-sm font-semibold text-foreground">
                  {t("page.open_platform.plugins.auto_update")}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {t("page.plugins.auto_update_desc", {
                    defaultValue: "检测到官方签名新版本时自动升级。",
                  })}
                </p>
              </div>
              <SuperAdminHint allowed={canManageLifecycle}>
                <Switch
                  checked={Boolean(plugin.auto_update)}
                  disabled={
                    !canWritePlugins ||
                    !canManageLifecycle ||
                    togglingAutoUpdate
                  }
                  aria-label={t("page.open_platform.plugins.auto_update")}
                  onCheckedChange={(c) => void handleToggleAutoUpdate(c)}
                />
              </SuperAdminHint>
            </div>
          </section>
        )}
      </div>

      {/* Card 2: App Configuration Parameters */}
      <section className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--console-border,var(--border))] px-5 py-3.5">
          <h2 className="text-sm font-semibold text-foreground">
            {t("page.plugins.detail_config_title", {
              defaultValue: "应用配置参数",
            })}
          </h2>
          {canWritePlugins && hasConfigSchema && (
            <Button
              type="submit"
              form="plugin-config-form"
              size="sm"
              className="h-8 text-xs console-press"
              disabled={savingConfig}
            >
              <Save className="mr-1.5 h-3.5 w-3.5" />
              {savingConfig
                ? t("common.saving", { defaultValue: "Saving…" })
                : t("page.plugins.detail_save_config", {
                    defaultValue: "保存配置",
                  })}
            </Button>
          )}
        </div>
        <div className="space-y-4 p-5">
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

          {hasConfigSchema ? (
            <form
              id="plugin-config-form"
              onSubmit={handleSaveConfig}
              className="space-y-4"
            >
              <JsonSchemaForm
                schema={plugin.manifest?.config_schema}
                value={configDraft}
                configuredFields={configSecrets}
                i18nPrefix={`plugin.${pid}.config`}
                onChange={setConfigDraft}
                onAction={(actionId) => void handleRunAction(actionId)}
                runningActionId={runningActionId}
              />
            </form>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t("page.plugins.detail_no_config", {
                defaultValue: "此应用无需额外配置参数。",
              })}
            </p>
          )}

          {(plugin.manifest?.actions?.length ?? 0) > 0 && canWritePlugins && (
            <div className="space-y-2 border-t border-[var(--console-border,var(--border))] pt-4">
              <div className="text-xs font-medium text-muted-foreground">
                {t("page.plugins.quick_actions", {
                  defaultValue: "Quick Actions",
                })}
              </div>
              <div className="flex flex-wrap gap-2">
                {plugin.manifest?.actions?.map(
                  (action: PluginActionManifest) => (
                    <Button
                      key={action.id}
                      type="button"
                      size="sm"
                      variant={getActionButtonVariant(action.kind)}
                      className="h-8 text-xs console-press"
                      disabled={
                        !plugin.enabled || runningActionId === action.id
                      }
                      onClick={() => void handleRunAction(action.id)}
                    >
                      <Play className="mr-1.5 h-3.5 w-3.5" />
                      {t(action.label_key, { defaultValue: action.id })}
                    </Button>
                  ),
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Card 3: Authorized Permissions Summary */}
      <section className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--console-border,var(--border))] px-5 py-3.5">
          <h2 className="text-sm font-semibold text-foreground">
            {t("page.plugins.detail_permissions_title", {
              defaultValue: "已授权权限摘要",
            })}
          </h2>
          {declarative ? (
            <Badge variant="warning">
              {t("declarative_app.unsigned_badge")}
            </Badge>
          ) : (
            <Badge variant="success">
              {t("page.plugins.signature_trusted", {
                defaultValue: "官方签名验证通过",
              })}
            </Badge>
          )}
        </div>
        <div className="p-5">
          {permissions.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("workspace.apps.no_scopes", {
                defaultValue: "无需额外权限。",
              })}
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {permissions.map((perm) => (
                <span
                  key={perm}
                  className="inline-flex items-center rounded-full border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-2.5 py-0.5 font-mono text-[11px] text-foreground"
                >
                  {perm}
                </span>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Card 4: Danger Zone — Uninstall */}
      {canWritePlugins && (
        <section className="rounded-lg border border-[var(--console-status-danger-border,var(--destructive))] bg-[var(--console-surface,var(--card))] px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-[var(--console-status-danger-text,var(--destructive))]">
                {t("page.plugins.detail_danger_title", {
                  defaultValue: "危险操作",
                })}
              </h2>
              <p className="text-xs text-muted-foreground">
                {t("page.plugins.detail_danger_desc", {
                  defaultValue:
                    "卸载后工作台成员将无法访问此应用；可选择同时清理应用专属数据。",
                })}
              </p>
            </div>
            <SuperAdminHint allowed={canManageLifecycle}>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-8 text-xs console-press"
                disabled={!canManageLifecycle}
                onClick={() => {
                  setPurgeData(false);
                  setUninstallOpen(true);
                }}
                data-testid="plugin-detail-uninstall"
              >
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                {t("page.plugins.detail_uninstall_btn", {
                  defaultValue: "卸载应用",
                })}
              </Button>
            </SuperAdminHint>
          </div>
        </section>
      )}

      {/* Safe Uninstall Confirmation Dialog */}
      <Dialog
        open={uninstallOpen}
        onOpenChange={(open) => {
          if (!open) {
            setUninstallOpen(false);
            setPurgeData(false);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Trash2 className="h-4 w-4 text-destructive" />
              {t("page.plugins.uninstall_dialog_title", {
                defaultValue: "Uninstall {{name}}",
                name: displayName,
              })}
            </DialogTitle>
            <DialogDescription>
              {t("page.plugins.uninstall_preserve_notice", {
                defaultValue:
                  "Saved configuration, secrets, and user data are preserved by default (recoverable on reinstall).",
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-[var(--console-status-danger-border,var(--destructive))] bg-[var(--console-status-danger-fill,transparent)] p-3">
              <Checkbox
                checked={purgeData}
                onCheckedChange={(c) => setPurgeData(Boolean(c))}
              />
              <span className="font-medium leading-relaxed text-[var(--console-status-danger-text,var(--destructive))]">
                {t("page.plugins.uninstall_purge_data_label", {
                  defaultValue:
                    "Also permanently delete all configuration and user data (including secrets, bindings, and KV data; irreversible)",
                })}
              </span>
            </label>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setUninstallOpen(false);
                setPurgeData(false);
              }}
            >
              {t("action.cancel", { defaultValue: "Cancel" })}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                const shouldPurge = purgeData;
                setUninstallOpen(false);
                setPurgeData(false);
                setStepUpAction({
                  kind: "uninstall",
                  purgeData: shouldPurge,
                });
              }}
            >
              {t("page.plugins.uninstall_confirm_btn", {
                defaultValue: "Confirm Uninstall",
              })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Scope & Host Approval Dialog */}
      <Dialog open={approvalOpen} onOpenChange={setApprovalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-primary" />
              {t("page.open_platform.plugins.approval_title", {
                name: displayName,
              })}
            </DialogTitle>
            <DialogDescription>
              {t("page.open_platform.plugins.approval_desc")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            {getHighRiskScopes(
              plugin.manifest?.scopes,
              plugin.manifest?.delegated_scopes,
              plugin.high_risk_scopes,
            ).length > 0 && (
              <InlineAlert
                variant="warning"
                title={t("page.plugins.high_risk_scopes", {
                  defaultValue: "High-risk scopes requested",
                })}
                message={getHighRiskScopes(
                  plugin.manifest?.scopes,
                  plugin.manifest?.delegated_scopes,
                  plugin.high_risk_scopes,
                ).join(", ")}
              />
            )}
            <label className="flex cursor-pointer items-start gap-2 pt-1">
              <Checkbox
                checked={approvalConfirmed}
                onCheckedChange={(c) => setApprovalConfirmed(Boolean(c))}
              />
              <span>{t("page.open_platform.plugins.approval_confirm")}</span>
            </label>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setApprovalOpen(false)}
            >
              {t("action.cancel", { defaultValue: "Cancel" })}
            </Button>
            <Button
              type="button"
              disabled={!approvalConfirmed}
              onClick={handleConfirmApproval}
            >
              {t("page.open_platform.plugins.approval_proceed")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ReapprovalDialog
        plugin={reapprovalOpen ? plugin : null}
        busy={restoring}
        onCancel={() => setReapprovalOpen(false)}
        onConfirm={() => {
          setReapprovalOpen(false);
          void runRestore(true);
        }}
      />

      {stepUpDialog}

      <StepUpDialog
        open={Boolean(stepUpAction)}
        onOpenChange={(open) => {
          if (!open) setStepUpAction(null);
        }}
        onVerified={(token) => {
          void handleStepUpVerified(token);
        }}
      />
    </div>
  );
}
