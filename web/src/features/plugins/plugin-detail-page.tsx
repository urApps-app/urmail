import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type ColumnDef } from "@tanstack/react-table";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Blocks,
  ChevronRight,
  Eye,
  History,
  Info,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
} from "lucide-react";
import { useOptionalAuth } from "@/app/auth-context";
import {
  InlineAlert,
  PageHeader,
  SettingsShell,
  type SettingsShellItem,
} from "@/components/console";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { resolveLocalizedExtensionMeta } from "@/lib/extension-meta";
import { formatH23DateTime } from "@/lib/format-h23";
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
import { toast } from "@/components/ui/toast";
import { StepUpDialog } from "@/features/openplatform/step-up-dialog";
import {
  isStepUpCancelled,
  useStepUpRetry,
} from "@/features/openplatform/use-step-up-retry";
import {
  disablePlugin,
  enablePlugin,
  getPluginConfig,
  invalidateConsolePluginQueries,
  listCatalogUpdates,
  listDomains,
  listPluginPackages,
  listPlugins,
  restorePlugin,
  rollbackPlugin,
  runPluginAction,
  savePluginConfig,
  setPluginAutoUpdate,
  setPluginDomainScope,
  upgradePluginFromCatalog,
} from "./api";
import { PluginAccessPanel } from "./plugin-detail/access-panel";
import { PluginIntegrationPanel } from "./plugin-detail/integration-panel";
import { PluginOverviewPanel } from "./plugin-detail/overview-panel";
import { PluginPermissionsPanel } from "./plugin-detail/permissions-panel";
import { PluginSettingsPanel } from "./plugin-detail/settings-panel";
import { PluginVersionsPanel } from "./plugin-detail/versions-panel";
import {
  isReapprovalRequiredError,
  ReapprovalDialog,
  SuperAdminHint,
  usePluginLifecycleErrorMessage,
  usePluginSuperAdmin,
} from "./plugin-lifecycle";
import {
  getHighRiskScopes,
  getInstallSourceI18nKey,
  getPluginId,
  getPluginName,
  getPluginVersion,
  getRuntimeStatusVariant,
  type CatalogUpdateRecord,
  type DomainItem,
  type ExtendedPluginRecord,
  type PluginPackageVersion,
} from "./types";

type DetailTab =
  | "overview"
  | "settings"
  | "access"
  | "permissions"
  | "integration"
  | "versions";

type StepUpAction =
  | {
      kind: "approve";
      approvedScopes: string[];
      approvedHosts: string[];
    }
  | { kind: "enable" }
  | { kind: "upgrade" };

export function PluginDetailPage() {
  const { pluginId, id } = useParams<{ pluginId?: string; id?: string }>();
  const rawId = pluginId ?? id;
  const pluginIdParam = rawId ? decodeURIComponent(rawId) : "";
  const [searchParams, setSearchParams] = useSearchParams();
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const errorMessageRef = useRef(errorMessage);
  errorMessageRef.current = errorMessage;

  const auth = useOptionalAuth();
  const canWritePlugins = auth ? auth.hasPermission("plugins:write") : true;
  // enable / approve / auto-update / domain-scope / rollback / restore are
  // super-admin-only on the backend (403 FORBIDDEN for other admins).
  const canManageLifecycle = usePluginSuperAdmin();
  const lifecycleErrorMessage = usePluginLifecycleErrorMessage();
  const { withStepUp, stepUpDialog } = useStepUpRetry();

  const [plugin, setPlugin] = useState<ExtendedPluginRecord | null>(null);
  const [catalogUpdate, setCatalogUpdate] =
    useState<CatalogUpdateRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Settings tab state
  const [configDraft, setConfigDraft] = useState<Record<string, unknown>>({});
  const [configSecrets, setConfigSecrets] = useState<Record<string, boolean>>(
    {},
  );
  const [configDecryptionReset, setConfigDecryptionReset] = useState(false);
  const [configLoadError, setConfigLoadError] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [runningActionId, setRunningActionId] = useState<string | null>(null);

  // Access / domain scope state
  const [domains, setDomains] = useState<DomainItem[]>([]);
  const [domainScope, setDomainScope] = useState<"all" | "selected">("all");
  const [selectedDomainIds, setSelectedDomainIds] = useState<number[]>([]);
  const [savingDomainScope, setSavingDomainScope] = useState(false);

  // Versions tab state
  const [packages, setPackages] = useState<PluginPackageVersion[]>([]);
  const [loadingPackages, setLoadingPackages] = useState(false);
  const [rollingBackVersion, setRollingBackVersion] = useState<string | null>(
    null,
  );
  const [upgrading, setUpgrading] = useState(false);
  const [restoring, setRestoring] = useState(false);

  // Approval & Step-Up
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approvalConfirmed, setApprovalConfirmed] = useState(false);
  const [stepUpAction, setStepUpAction] = useState<StepUpAction | null>(null);
  const [reapprovalOpen, setReapprovalOpen] = useState(false);

  const rawTab = searchParams.get("tab") as DetailTab | null;
  const activeTab: DetailTab =
    rawTab === "overview" ||
    rawTab === "settings" ||
    rawTab === "access" ||
    rawTab === "permissions" ||
    rawTab === "integration" ||
    rawTab === "versions"
      ? rawTab
      : "overview";

  const handleTabChange = (next: DetailTab) => {
    setSearchParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set("tab", next);
        return p;
      },
      { replace: false },
    );
  };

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
      if (found) {
        setDomainScope(found.domain_scope === "selected" ? "selected" : "all");
        setSelectedDomainIds(found.domain_ids ?? []);
      }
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
    if (!pluginIdParam || activeTab !== "settings") return;
    let cancelled = false;
    setConfigLoadError(null);
    setConfigDecryptionReset(false);
    getPluginConfig(pluginIdParam)
      .then((res) => {
        if (cancelled) return;
        setConfigDraft(res.config ?? plugin?.config ?? {});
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
  }, [pluginIdParam, activeTab, plugin?.config]);

  useEffect(() => {
    if (activeTab !== "access") return;
    let cancelled = false;
    listDomains()
      .then((items) => {
        if (!cancelled) setDomains(items);
      })
      .catch(() => {
        if (!cancelled) setDomains([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab]);

  const loadPackages = useCallback(async () => {
    if (!pluginIdParam) return;
    setLoadingPackages(true);
    try {
      const list = await listPluginPackages(pluginIdParam);
      setPackages(list);
    } catch (err: unknown) {
      setPackages([]);
      toast.error(errorMessageRef.current(err));
    } finally {
      setLoadingPackages(false);
    }
  }, [pluginIdParam]);

  useEffect(() => {
    if (activeTab === "versions") {
      void loadPackages();
    }
  }, [activeTab, loadPackages]);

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

  const refreshAfterMutation = useCallback(
    async (includePackages = false) => {
      await Promise.all([
        loadPlugin(),
        ...(includePackages ? [loadPackages()] : []),
        invalidateConsolePluginQueries(queryClient),
      ]);
    },
    [loadPlugin, loadPackages, queryClient],
  );

  const handleToggleEnable = async () => {
    if (!plugin) return;
    const pid = getPluginId(plugin);
    if (plugin.enabled) {
      try {
        await disablePlugin(pid);
        toast.success(
          t("page.plugins.disabled_success", {
            defaultValue: "Plugin disabled",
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
    // A non-super admin gets 403 FORBIDDEN from every action here.
    const errorMessage = lifecycleErrorMessage;

    if (action.kind === "enable") {
      try {
        await enablePlugin(pid, stepUpToken);
        await refreshAfterMutation();
      } catch (err: unknown) {
        toast.error(errorMessage(err));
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
        toast.error(errorMessage(err));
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
        await refreshAfterMutation(true);
      } catch (err: unknown) {
        toast.error(errorMessage(err));
      } finally {
        setUpgrading(false);
      }
    }
  };

  const handleToggleAutoUpdate = async (next: boolean) => {
    if (!plugin) return;
    const pid = getPluginId(plugin);
    try {
      await withStepUp((stepUpToken) =>
        setPluginAutoUpdate(pid, next, stepUpToken),
      );
      toast.success(t("page.open_platform.plugins.auto_update_saved"));
      await refreshAfterMutation();
    } catch (err: unknown) {
      if (!isStepUpCancelled(err)) toast.error(lifecycleErrorMessage(err));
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

  const handleSaveDomainScope = async () => {
    if (!plugin) return;
    setSavingDomainScope(true);
    try {
      await withStepUp((stepUpToken) =>
        setPluginDomainScope(
          getPluginId(plugin),
          domainScope,
          domainScope === "selected" ? selectedDomainIds : [],
          stepUpToken,
        ),
      );
      toast.success(t("page.open_platform.plugins.domain_scope_saved"));
      await refreshAfterMutation();
    } catch (err: unknown) {
      if (!isStepUpCancelled(err)) toast.error(lifecycleErrorMessage(err));
    } finally {
      setSavingDomainScope(false);
    }
  };

  const handleUpgrade = () => {
    if (!plugin) return;
    setStepUpAction({ kind: "upgrade" });
  };

  const handleRollback = async (version: string) => {
    if (!plugin) return;
    setRollingBackVersion(version);
    try {
      await withStepUp((stepUpToken) =>
        rollbackPlugin(getPluginId(plugin), version, stepUpToken),
      );
      toast.success(
        t("page.open_platform.plugins.rollback_succeeded", { version }),
      );
      await refreshAfterMutation(true);
    } catch (err: unknown) {
      if (!isStepUpCancelled(err)) toast.error(lifecycleErrorMessage(err));
    } finally {
      setRollingBackVersion(null);
    }
  };

  const runRestore = async (approveExpanded: boolean) => {
    if (!plugin) return;
    setRestoring(true);
    try {
      // Step-Up is only demanded for some plugins (re-approval, staged
      // upgrade, UI surface): let the backend decide and retry once.
      await withStepUp((stepUpToken) =>
        restorePlugin(getPluginId(plugin), { approveExpanded, stepUpToken }),
      );
      toast.success(t("page.open_platform.plugins.restore_succeeded"));
      await refreshAfterMutation();
    } catch (err: unknown) {
      if (isStepUpCancelled(err)) return;
      if (!approveExpanded && isReapprovalRequiredError(err)) {
        // The plugin asks for expanded permissions: make the admin confirm.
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

  const handleRollbackRef = useRef(handleRollback);
  handleRollbackRef.current = handleRollback;
  const activePluginVersion = plugin ? getPluginVersion(plugin) : "";

  const versionColumns = useMemo<ColumnDef<PluginPackageVersion, unknown>[]>(
    () => [
      {
        id: "version",
        header: () => t("page.plugins.version", { defaultValue: "Version" }),
        cell: ({ row }) => {
          const pkg = row.original;
          const isCurrent = pkg.version === activePluginVersion;
          return (
            <div className="font-mono text-xs flex items-center">
              <span>v{pkg.version}</span>
              {isCurrent && (
                <Badge variant="success" className="ml-2 text-[10px]">
                  {t("page.plugins.current", {
                    defaultValue: "Current",
                  })}
                </Badge>
              )}
            </div>
          );
        },
      },
      {
        id: "digest",
        header: () => t("page.plugins.digest", { defaultValue: "Digest" }),
        cell: ({ row }) => (
          <div className="font-mono text-xs text-muted-foreground max-w-[200px] truncate">
            {row.original.digest}
          </div>
        ),
      },
      {
        id: "installed_at",
        header: () =>
          t("page.plugins.installed_at", {
            defaultValue: "Installed",
          }),
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground">
            {formatH23DateTime(row.original.installed_at)}
          </span>
        ),
      },
      {
        id: "actions",
        header: () => (
          <div className="text-right">
            {t("page.open_platform.plugins.actions")}
          </div>
        ),
        cell: ({ row }) => {
          const pkg = row.original;
          const isCurrent = pkg.version === activePluginVersion;
          return (
            <div className="flex justify-end">
              {!isCurrent && canWritePlugins && (
                <SuperAdminHint allowed={canManageLifecycle}>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      rollingBackVersion === pkg.version || !canManageLifecycle
                    }
                    onClick={() => void handleRollbackRef.current(pkg.version)}
                  >
                    <RotateCcw className="h-3.5 w-3.5 mr-1" />
                    {rollingBackVersion === pkg.version
                      ? t("page.plugins.rolling_back", {
                          defaultValue: "Rolling back…",
                        })
                      : t("page.plugins.rollback", {
                          defaultValue: "Rollback",
                        })}
                  </Button>
                </SuperAdminHint>
              )}
            </div>
          );
        },
      },
    ],
    [
      t,
      activePluginVersion,
      canWritePlugins,
      canManageLifecycle,
      rollingBackVersion,
    ],
  );

  const navItems: Array<SettingsShellItem<DetailTab>> = [
    {
      id: "overview",
      label: t("page.plugins.tab_overview", { defaultValue: "Overview" }),
      icon: Info,
    },
    {
      id: "settings",
      label: t("page.plugins.tab_settings", { defaultValue: "Settings" }),
      icon: Settings2,
    },
    {
      id: "access",
      label: t("page.plugins.tab_access", { defaultValue: "Access & Domains" }),
      icon: Eye,
    },
    {
      id: "permissions",
      label: t("page.plugins.tab_permissions", {
        defaultValue: "Permissions & Capabilities",
      }),
      icon: ShieldCheck,
    },
    {
      id: "integration",
      label: t("page.plugins.tab_integration", {
        defaultValue: "Data & Integration",
      }),
      icon: Blocks,
    },
    {
      id: "versions",
      label: t("page.plugins.tab_versions", { defaultValue: "Versions" }),
      icon: History,
      badge: catalogUpdate ? (
        <Badge variant="default" className="text-[10px] px-1.5 py-0">
          1
        </Badge>
      ) : undefined,
    },
  ];

  if (loading && !plugin) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-64" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  if (loadError || !plugin) {
    return (
      <div className="space-y-4">
        <PageHeader
          title={displayName}
          backTo="/console/plugins"
          backLabel={t("nav.plugins", { defaultValue: "Plugins" })}
        />
        <InlineAlert
          variant="destructive"
          title={t("common.load_failed", { defaultValue: "Failed to load" })}
          message={
            loadError ??
            t("page.plugins.not_found", { defaultValue: "Plugin not found." })
          }
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => void loadPlugin()}
            >
              <RefreshCw className="h-3.5 w-3.5 mr-1" />
              {t("action.retry", { defaultValue: "Retry" })}
            </Button>
          }
        />
      </div>
    );
  }

  const pid = getPluginId(plugin);
  const version = getPluginVersion(plugin);
  const runtimeStatus = plugin.incompatible_reason
    ? "incompatible"
    : (plugin.status ?? (plugin.enabled ? "running" : "stopped"));

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Link to="/console/plugins" className="hover:text-foreground">
            {t("nav.plugins", { defaultValue: "Plugins" })}
          </Link>
          <ChevronRight className="h-3.5 w-3.5" />
          <span className="text-foreground font-medium truncate">
            {displayName}
          </span>
        </nav>

        <PageHeader
          title={displayName}
          description={pluginMeta?.description}
          badge={
            <div className="flex items-center gap-2">
              <Badge variant={getRuntimeStatusVariant(runtimeStatus)}>
                {t(`page.plugins.status_${runtimeStatus}`, {
                  defaultValue: runtimeStatus,
                })}
              </Badge>
              <span className="font-mono text-xs text-muted-foreground">
                v{version}
              </span>
              {(() => {
                const sourceKey = getInstallSourceI18nKey(
                  plugin.install_source,
                );
                return sourceKey ? (
                  <Badge
                    variant="outline"
                    className="text-[11px] font-normal text-muted-foreground"
                  >
                    {t(sourceKey)}
                  </Badge>
                ) : null;
              })()}
            </div>
          }
        />
      </div>

      <SettingsShell
        items={navItems}
        value={activeTab}
        onChange={handleTabChange}
        wide
        ariaLabel={t("page.plugins.detail_tabs_aria", {
          defaultValue: "Plugin detail sections",
        })}
      >
        {activeTab === "overview" && (
          <PluginOverviewPanel
            plugin={plugin}
            pluginMeta={pluginMeta}
            pid={pid}
            version={version}
            canWritePlugins={canWritePlugins}
            canManageLifecycle={canManageLifecycle}
            restoring={restoring}
            runningActionId={runningActionId}
            handleRestore={handleRestore}
            handleToggleEnable={handleToggleEnable}
            handleToggleAutoUpdate={handleToggleAutoUpdate}
            handleRunAction={handleRunAction}
          />
        )}

        {activeTab === "settings" && (
          <PluginSettingsPanel
            plugin={plugin}
            pid={pid}
            configDraft={configDraft}
            configSecrets={configSecrets}
            configLoadError={configLoadError}
            configDecryptionReset={configDecryptionReset}
            savingConfig={savingConfig}
            runningActionId={runningActionId}
            canWritePlugins={canWritePlugins}
            setConfigDraft={setConfigDraft}
            handleSaveConfig={handleSaveConfig}
            handleRunAction={handleRunAction}
          />
        )}

        {activeTab === "access" && (
          <PluginAccessPanel
            pid={pid}
            displayName={displayName}
            canWritePlugins={canWritePlugins}
            canManageLifecycle={canManageLifecycle}
            domains={domains}
            domainScope={domainScope}
            selectedDomainIds={selectedDomainIds}
            savingDomainScope={savingDomainScope}
            setDomainScope={setDomainScope}
            setSelectedDomainIds={setSelectedDomainIds}
            handleSaveDomainScope={handleSaveDomainScope}
          />
        )}

        {activeTab === "permissions" && (
          <PluginPermissionsPanel plugin={plugin} />
        )}

        {activeTab === "integration" && (
          <PluginIntegrationPanel plugin={plugin} />
        )}

        {activeTab === "versions" && (
          <PluginVersionsPanel
            plugin={plugin}
            catalogUpdate={catalogUpdate}
            packages={packages}
            loadingPackages={loadingPackages}
            upgrading={upgrading}
            restoring={restoring}
            canWritePlugins={canWritePlugins}
            canManageLifecycle={canManageLifecycle}
            versionColumns={versionColumns}
            handleUpgrade={handleUpgrade}
            handleRestore={handleRestore}
            loadPackages={loadPackages}
          />
        )}
      </SettingsShell>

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
            <label className="flex items-start gap-2 pt-1 cursor-pointer">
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
          // Close first: the Step-Up dialog must not stack on this one.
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
