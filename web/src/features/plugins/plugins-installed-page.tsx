import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type ColumnDef } from "@tanstack/react-table";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowUpCircle,
  Blocks,
  Calendar,
  CheckSquare,
  ChevronDown,
  Download,
  Eye,
  FileCode2,
  FileText,
  History,
  Inbox,
  LayoutGrid,
  Mail,
  MoreHorizontal,
  Play,
  Power,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  X,
  Zap,
} from "lucide-react";
import { useOptionalAuth } from "@/app/auth-context";
import {
  DataTable,
  DetailDrawer,
  FilterBar,
  InlineAlert,
  PageHeader,
} from "@/components/console";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/notice-dialog";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import {
  PluginVisibilityPanel,
  type PluginVisibilityPolicy,
} from "@/features/openplatform/plugin-visibility-panel";
import { StepUpDialog } from "@/features/openplatform/step-up-dialog";
import {
  isStepUpCancelled,
  useStepUpRetry,
} from "@/features/openplatform/use-step-up-retry";
import {
  approveDeclarativeApp,
  disableDeclarativeApp,
  enableDeclarativeApp,
  exportDeclarativeApp,
  listDeclarativeApps,
  rollbackDeclarativeApp,
  uninstallDeclarativeApp,
} from "@/features/declarative-apps/api";
import { ApproveDialog } from "@/features/declarative-apps/approve-dialog";
import { DECLARATIVE_APPS_QUERY_KEY } from "@/features/declarative-apps/declarative-apps-page";
import { ImportPanel } from "@/features/declarative-apps/import-panel";
import type { DeclarativeAppRecord } from "@/features/declarative-apps/types";
import {
  declarativeVersionsKey,
  VersionsDialog,
} from "@/features/declarative-apps/versions-dialog";
import {
  ViewPreviewDialog,
  type PreviewTarget,
} from "@/features/declarative-apps/view-preview-dialog";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { formatH23DateTime } from "@/lib/format-h23";
import { resolveLocalizedExtensionMeta } from "@/lib/extension-meta";
import { cn } from "@/lib/utils";
import {
  ackSafeMode,
  disablePlugin,
  enablePlugin,
  getBuiltinAppVisibility,
  invalidateConsolePluginQueries,
  listCatalogEntriesWithMeta,
  listCatalogUpdates,
  listPlugins,
  listSafeMode,
  putBuiltinAppVisibility,
  restorePlugin,
  runPluginAction,
  setPluginAutoUpdate,
  syncAllCatalogSources,
  uninstallPlugin,
} from "./api";
import {
  buildStoreRows,
  parseStoreFilter,
  type AppStoreRow,
  type StoreFilter,
  type ToggleableBuiltinId,
} from "./app-store-rows";
import {
  CatalogReviewDialog,
  CatalogHistory,
  PermissionList,
} from "./catalog-review";
import { ExtensionInstallDialog } from "./extension-install-dialog";
import {
  isReapprovalRequiredError,
  ReapprovalDialog,
  SuperAdminHint,
  usePluginLifecycleErrorMessage,
  usePluginSuperAdmin,
} from "./plugin-lifecycle";
import {
  getHighRiskScopes,
  getPluginId,
  getPluginName,
  getPluginVersion,
  type CatalogPluginEntry,
  type CatalogTarget,
  type CatalogMeta,
  updateTarget,
  lifecycleReview,
  matchesCatalogOrigin,
  activationBlocked,
  restoreBlocked,
  type CatalogUpdateRecord,
  type ExtendedPluginRecord,
  type HookStageSafeMode,
  type PluginActionManifest,
} from "./types";

type StepUpAction =
  | {
      kind: "approve";
      plugin: ExtendedPluginRecord;
      approvedScopes: string[];
      approvedHosts: string[];
    }
  | { kind: "enable"; plugin: ExtendedPluginRecord }
  | { kind: "uninstall"; plugin: ExtendedPluginRecord; purgeData: boolean }
  | { kind: "ack_safe_mode"; stage: string };

type DeclarativeBusy = { id: string; action: string } | null;

function downloadJsonFile(filename: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function StoreAppIcon({ row }: { row: AppStoreRow }) {
  const iconCls = "h-4 w-4 text-foreground";
  if (row.rowKind === "builtin") {
    switch (row.builtinId) {
      case "mail":
        return <Mail className={iconCls} aria-hidden="true" />;
      case "contacts":
        return <Users className={iconCls} aria-hidden="true" />;
      case "calendar":
        return <Calendar className={iconCls} aria-hidden="true" />;
      case "tasks":
        return <CheckSquare className={iconCls} aria-hidden="true" />;
      case "notes":
        return <FileText className={iconCls} aria-hidden="true" />;
    }
  }
  if (row.rowKind === "declarative") {
    return <LayoutGrid className={iconCls} aria-hidden="true" />;
  }
  const provides =
    row.rowKind === "official_installed"
      ? (row.plugin.manifest?.provides ?? [])
      : [];
  if (provides.some((p) => p.startsWith("ai."))) {
    return <Zap className={iconCls} aria-hidden="true" />;
  }
  if (
    provides.some(
      (p) => p.startsWith("approval.channel") || p.startsWith("notification"),
    )
  ) {
    return <Send className={iconCls} aria-hidden="true" />;
  }
  if (provides.some((p) => p.startsWith("source.mail"))) {
    return <Inbox className={iconCls} aria-hidden="true" />;
  }
  return <Blocks className={iconCls} aria-hidden="true" />;
}

export function PluginsInstalledPage() {
  const { t, i18n } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const errorMessageRef = useRef(errorMessage);
  errorMessageRef.current = errorMessage;

  const auth = useOptionalAuth();
  const canWritePlugins = auth ? auth.hasPermission("plugins:write") : true;
  // enable / approve / uninstall / auto-update / restore are super-admin-only.
  const isSuperAdmin = usePluginSuperAdmin();
  const canManageVisibility =
    canWritePlugins && auth?.domainScope !== "selected";
  const canManageDeclarative = canWritePlugins && isSuperAdmin;
  const lifecycleErrorMessage = usePluginLifecycleErrorMessage();
  const { withStepUp, stepUpDialog } = useStepUpRetry();

  const [plugins, setPlugins] = useState<ExtendedPluginRecord[]>([]);
  const [catalogEntries, setCatalogEntries] = useState<CatalogPluginEntry[]>(
    [],
  );
  const [declarativeApps, setDeclarativeApps] = useState<
    DeclarativeAppRecord[]
  >([]);
  const [builtinPolicies, setBuiltinPolicies] = useState<
    Partial<Record<ToggleableBuiltinId, PluginVisibilityPolicy | null>>
  >({});
  const [devMode, setDevMode] = useState(false);
  const [safeModes, setSafeModes] = useState<HookStageSafeMode[]>([]);
  const [catalogUpdates, setCatalogUpdates] = useState<CatalogUpdateRecord[]>(
    [],
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const retired = searchParams.get("retired");
  const rawFilterParam = searchParams.get("filter") ?? searchParams.get("cat");
  const categoryFilter: StoreFilter = parseStoreFilter(rawFilterParam);

  const setCategoryFilter = useCallback(
    (next: StoreFilter) => {
      setSearchParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          p.delete("cat");
          if (next === "all") {
            p.delete("filter");
          } else {
            p.set("filter", next);
          }
          return p;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // Secondary dialogs & drawers
  const [uploadOpen, setUploadOpen] = useState(false);
  const [importDeclarativeOpen, setImportDeclarativeOpen] = useState(false);
  const [targets, setTargets] = useState<CatalogTarget[]>([]);
  const [history, setHistory] = useState<CatalogPluginEntry>();
  const [meta, setMeta] = useState<CatalogMeta>({});
  const [catalogErrors, setCatalogErrors] = useState<string[]>([]);
  const loadId = useRef(0);
  const [visibilityDrawerBuiltin, setVisibilityDrawerBuiltin] =
    useState<ToggleableBuiltinId | null>(null);
  const [togglingBuiltinId, setTogglingBuiltinId] =
    useState<ToggleableBuiltinId | null>(null);

  // Official plugin action states
  const [uninstallTarget, setUninstallTarget] =
    useState<ExtendedPluginRecord | null>(null);
  const [purgeData, setPurgeData] = useState(false);
  const [approvalPlugin, setApprovalPlugin] =
    useState<ExtendedPluginRecord | null>(null);
  const [approvalConfirmed, setApprovalConfirmed] = useState(false);
  const [stepUpAction, setStepUpAction] = useState<StepUpAction | null>(null);
  const [runningActionKey, setRunningActionKey] = useState<string | null>(null);
  const [togglingAutoUpdateId, setTogglingAutoUpdateId] = useState<
    string | null
  >(null);

  const [restoringPluginId, setRestoringPluginId] = useState<string | null>(
    null,
  );
  const [reapprovalPlugin, setReapprovalPlugin] =
    useState<ExtendedPluginRecord | null>(null);

  // Declarative app action states
  const [declarativeBusy, setDeclarativeBusy] = useState<DeclarativeBusy>(null);
  const [approveDeclarativeTarget, setApproveDeclarativeTarget] =
    useState<DeclarativeAppRecord | null>(null);
  const [versionsDeclarativeTarget, setVersionsDeclarativeTarget] =
    useState<DeclarativeAppRecord | null>(null);
  const [uninstallDeclarativeTarget, setUninstallDeclarativeTarget] =
    useState<DeclarativeAppRecord | null>(null);
  const [previewDeclarativeTarget, setPreviewDeclarativeTarget] =
    useState<PreviewTarget | null>(null);

  const loadAll = useCallback(async () => {
    const id = ++loadId.current;
    const errors: string[] = [];
    function fallback<T>(empty: T) {
      return (err: unknown) => {
        errors.push(errorMessageRef.current(err));
        return empty;
      };
    }
    setLoading(true);
    setLoadError(null);
    try {
      const [
        pluginRes,
        safeModeRes,
        updatesRes,
        catalogRes,
        declarativeRes,
        tasksPolicy,
        notesPolicy,
      ] = await Promise.all([
        listPlugins(),
        listSafeMode().catch(() => [] as HookStageSafeMode[]),
        listCatalogUpdates().catch(fallback([] as CatalogUpdateRecord[])),
        listCatalogEntriesWithMeta("plugin").catch(
          fallback({ entries: [] as CatalogPluginEntry[] } as CatalogMeta & {
            entries: CatalogPluginEntry[];
          }),
        ),
        listDeclarativeApps().catch(() => [] as DeclarativeAppRecord[]),
        getBuiltinAppVisibility("tasks").catch(() => null),
        getBuiltinAppVisibility("notes").catch(() => null),
      ]);
      if (id !== loadId.current) return;
      setMeta(catalogRes);
      setCatalogErrors([
        ...errors,
        ...(catalogRes.error ? [catalogRes.error] : []),
      ]);
      setPlugins(pluginRes.plugins);
      setDevMode(pluginRes.devMode);
      setSafeModes(safeModeRes);
      setCatalogUpdates(updatesRes);
      setCatalogEntries(catalogRes.entries);
      setDeclarativeApps(declarativeRes);
      setBuiltinPolicies({ tasks: tasksPolicy, notes: notesPolicy });
    } catch (err: unknown) {
      if (id !== loadId.current) return;
      setCatalogErrors([]);
      setCatalogUpdates([]);
      setBuiltinPolicies({});
      setMeta({});
      setLoadError(errorMessageRef.current(err));
      setPlugins([]);
      setCatalogEntries([]);
      setDeclarativeApps([]);
    } finally {
      if (id === loadId.current) setLoading(false);
    }
  }, []);

  const refreshAfterMutation = useCallback(async () => {
    await Promise.all([
      loadAll(),
      invalidateConsolePluginQueries(queryClient),
      queryClient.invalidateQueries({ queryKey: DECLARATIVE_APPS_QUERY_KEY }),
    ]);
  }, [loadAll, queryClient]);

  const handleRefreshCatalog = async () => {
    setRefreshing(true);
    try {
      if (canWritePlugins) {
        try {
          const syncRes = await syncAllCatalogSources();
          if (syncRes.failed > 0) {
            const reasons = (syncRes.errors ?? [])
              .map((item) => {
                const msg = item.error?.trim();
                if (!msg) return "";
                return item.name ? `${item.name}: ${msg}` : msg;
              })
              .filter(Boolean);
            toast.error(
              t("page.plugins.catalog_sync_failed", {
                reason: reasons.join("; ") || String(syncRes.failed),
                defaultValue: "Catalog sync failed: {{reason}}",
              }),
            );
          }
        } catch (err) {
          toast.error(errorMessage(err));
        }
      }
      await refreshAfterMutation();
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const updateMap = useMemo(() => {
    const map = new Map<string, CatalogUpdateRecord>();
    for (const u of catalogUpdates) {
      if (
        (u.kind === "plugin" || !u.kind) &&
        u.source_id &&
        u.release?.digest &&
        plugins.some((p) => !p.staged_version && matchesCatalogOrigin(p, u))
      ) {
        map.set(u.id, u);
      }
    }
    return map;
  }, [catalogUpdates, plugins]);

  const upgradeableUpdates = useMemo(
    () =>
      [...updateMap.values()].filter(
        (u) => updateTarget(u).action === "upgrade",
      ),
    [updateMap],
  );

  const resolvePluginMeta = useCallback(
    (p: ExtendedPluginRecord) => {
      const pid = getPluginId(p);
      return resolveLocalizedExtensionMeta(
        {
          id: pid,
          kind: "plugin",
          name: p.manifest?.name ?? getPluginName(p),
          description: p.manifest?.description,
          readme: p.manifest?.readme,
          i18n: p.manifest?.i18n,
        },
        i18n?.language ?? "en",
        t,
      );
    },
    [i18n?.language, t],
  );

  const resolveCatalogMeta = useCallback(
    (entry: CatalogPluginEntry) =>
      resolveLocalizedExtensionMeta(
        {
          id: entry.id,
          kind: "plugin",
          name: entry.name,
          description: entry.description,
          readme: entry.readme,
          i18n: entry.i18n,
        },
        i18n?.language ?? "en",
        t,
      ),
    [i18n?.language, t],
  );

  const allRows = useMemo(
    () =>
      buildStoreRows({
        plugins,
        catalogEntries,
        declarativeApps,
        updateMap,
        builtinPolicies,
        loadError,
        resolvePluginMeta,
        resolveCatalogMeta,
        t,
      }),
    [
      plugins,
      catalogEntries,
      declarativeApps,
      updateMap,
      builtinPolicies,
      loadError,
      resolvePluginMeta,
      resolveCatalogMeta,
      t,
    ],
  );

  const counts = useMemo(() => {
    let installed = 0;
    let builtin = 0;
    let official = 0;
    let declarative = 0;
    for (const row of allRows) {
      if (row.installed) installed += 1;
      if (row.category === "builtin") builtin += 1;
      if (
        row.category === "official" &&
        (row.rowKind === "official_available" || row.plugin.catalog_source_id)
      )
        official += 1;
      if (row.category === "declarative") declarative += 1;
    }
    return {
      all: allRows.length,
      installed,
      builtin,
      official,
      declarative,
    };
  }, [allRows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((row) => {
      if (categoryFilter === "installed" && !row.installed) return false;
      if (categoryFilter === "builtin" && row.category !== "builtin")
        return false;
      if (
        categoryFilter === "official" &&
        (row.category !== "official" ||
          (row.rowKind === "official_installed" &&
            !row.plugin.catalog_source_id))
      )
        return false;
      if (categoryFilter === "declarative" && row.category !== "declarative")
        return false;
      if (q) {
        const hay = [
          row.id,
          row.name,
          row.description,
          row.rowKind === "official_installed" ||
          row.rowKind === "official_available"
            ? (row.publisher ?? "")
            : "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, categoryFilter, search]);

  const reloadBuiltin = async (id: ToggleableBuiltinId) => {
    setTogglingBuiltinId(id);
    try {
      const policy = await getBuiltinAppVisibility(id);
      setBuiltinPolicies((prev) => ({ ...prev, [id]: policy }));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTogglingBuiltinId(null);
    }
  };

  const handleToggleBuiltin = async (
    builtinId: ToggleableBuiltinId,
    nextEnabled: boolean,
  ) => {
    const version = builtinPolicies[builtinId]?.version;
    if (!canManageVisibility || !version || togglingBuiltinId || loading)
      return;
    setTogglingBuiltinId(builtinId);
    try {
      const saved = await putBuiltinAppVisibility(builtinId, {
        version,
        deny_all: !nextEnabled,
      });
      setBuiltinPolicies((prev) => ({ ...prev, [builtinId]: saved }));
      toast.success(t("page.open_platform.plugins.visibility_saved"));
    } catch (err: unknown) {
      toast.error(
        (err as { status?: number })?.status === 409
          ? t("catalog.visibility_changed")
          : errorMessage(err),
      );
      setBuiltinPolicies((prev) => ({ ...prev, [builtinId]: null }));
    } finally {
      setTogglingBuiltinId(null);
    }
  };

  const handleToggleEnable = async (plugin: ExtendedPluginRecord) => {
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
      setApprovalPlugin(plugin);
      setApprovalConfirmed(false);
      return;
    }
    setStepUpAction({ kind: "enable", plugin });
  };

  const handleConfirmApproval = () => {
    if (!approvalPlugin || !approvalConfirmed) return;
    const plugin = approvalPlugin;
    setApprovalPlugin(null);
    setApprovalConfirmed(false);
    const scopes = [
      ...(plugin.manifest?.scopes ?? []),
      ...(plugin.manifest?.delegated_scopes ?? []),
    ];
    const hosts = plugin.manifest?.allowed_hosts ?? [];
    setStepUpAction({
      kind: "approve",
      plugin,
      approvedScopes: scopes,
      approvedHosts: hosts,
    });
  };

  const handleToggleAutoUpdate = async (
    plugin: ExtendedPluginRecord,
    next: boolean,
  ) => {
    const pid = getPluginId(plugin);
    setTogglingAutoUpdateId(pid);
    try {
      await withStepUp((stepUpToken) =>
        setPluginAutoUpdate(pid, next, stepUpToken),
      );
      toast.success(t("page.open_platform.plugins.auto_update_saved"));
      await refreshAfterMutation();
    } catch (err: unknown) {
      if (!isStepUpCancelled(err)) toast.error(lifecycleErrorMessage(err));
    } finally {
      setTogglingAutoUpdateId(null);
    }
  };

  const handleRunAction = async (
    plugin: ExtendedPluginRecord,
    action: PluginActionManifest,
  ) => {
    const pid = getPluginId(plugin);
    const key = `${pid}:${action.id}`;
    setRunningActionKey(key);
    try {
      const res = await runPluginAction(pid, action.id);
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
      if (isOk) {
        toast.success(msg);
      } else {
        toast.error(msg);
      }
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setRunningActionKey(null);
    }
  };

  const runRestore = async (
    plugin: ExtendedPluginRecord,
    approveExpanded: boolean,
  ) => {
    const pid = getPluginId(plugin);
    setRestoringPluginId(pid);
    try {
      await withStepUp((stepUpToken) =>
        restorePlugin(pid, {
          approveExpanded,
          stepUpToken,
          review: lifecycleReview(plugin, approveExpanded),
        }),
      );
      toast.success(t("page.open_platform.plugins.restore_succeeded"));
      await refreshAfterMutation();
    } catch (err: unknown) {
      if (isStepUpCancelled(err)) return;
      if (!approveExpanded && isReapprovalRequiredError(err)) {
        setReapprovalPlugin(plugin);
        return;
      }
      toast.error(lifecycleErrorMessage(err));
    } finally {
      setRestoringPluginId(null);
    }
  };

  const handleRestore = async (plugin: ExtendedPluginRecord) => {
    if (plugin.permission_diff || plugin.status === "pending_reapproval") {
      setReapprovalPlugin(plugin);
      return;
    }
    await runRestore(plugin, false);
  };

  const handleStepUpVerified = async (stepUpToken: string) => {
    if (!stepUpAction) return;
    const action = stepUpAction;
    setStepUpAction(null);
    const formatErr = lifecycleErrorMessage;

    if (action.kind === "enable") {
      try {
        await enablePlugin(
          getPluginId(action.plugin),
          stepUpToken,
          lifecycleReview(action.plugin, false),
        );
        await refreshAfterMutation();
      } catch (err: unknown) {
        toast.error(formatErr(err));
      }
    } else if (action.kind === "approve") {
      try {
        await enablePlugin(getPluginId(action.plugin), stepUpToken, {
          approved_scopes: action.approvedScopes,
          approved_hosts: action.approvedHosts,
          ...lifecycleReview(action.plugin, true),
        });
        toast.success(t("page.open_platform.plugins.approve_succeeded"));
        await refreshAfterMutation();
      } catch (err: unknown) {
        toast.error(formatErr(err));
      }
    } else if (action.kind === "uninstall") {
      try {
        const pid = getPluginId(action.plugin);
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
        await refreshAfterMutation();
      } catch (err: unknown) {
        toast.error(formatErr(err));
      }
    } else if (action.kind === "ack_safe_mode") {
      try {
        await ackSafeMode(action.stage, stepUpToken);
        toast.success(
          t("page.open_platform.plugins.ack_safe_mode_succeeded", {
            stage: action.stage,
          }),
        );
        await refreshAfterMutation();
      } catch (err: unknown) {
        toast.error(formatErr(err));
      }
    }
  };

  // Declarative app lifecycle handlers
  const runDeclarativeAction = async (
    app: DeclarativeAppRecord,
    action: string,
    run: () => Promise<void>,
    successKey: string,
  ): Promise<boolean> => {
    setDeclarativeBusy({ id: app.id, action });
    try {
      await run();
      toast.success(t(successKey));
      await refreshAfterMutation();
      return true;
    } catch (err) {
      if (!isStepUpCancelled(err)) toast.error(lifecycleErrorMessage(err));
      return false;
    } finally {
      setDeclarativeBusy(null);
    }
  };

  const handleApproveDeclarative = async (
    app: DeclarativeAppRecord,
    digest: string,
  ) => {
    const ok = await runDeclarativeAction(
      app,
      "approve",
      () =>
        withStepUp((token) => approveDeclarativeApp(app.id, digest, token), {
          proactive: true,
        }),
      "declarative_app.approve.done",
    );
    if (ok) setApproveDeclarativeTarget(null);
  };

  const handleToggleDeclarative = (app: DeclarativeAppRecord) =>
    runDeclarativeAction(
      app,
      app.enabled ? "disable" : "enable",
      () =>
        app.enabled
          ? disableDeclarativeApp(app.id)
          : withStepUp((token) => enableDeclarativeApp(app.id, token)),
      app.enabled
        ? "declarative_app.disable_done"
        : "declarative_app.enable_done",
    );

  const handleRollbackDeclarative = async (
    app: DeclarativeAppRecord,
    version: string,
  ) => {
    const ok = await runDeclarativeAction(
      app,
      "rollback",
      () =>
        withStepUp((token) => rollbackDeclarativeApp(app.id, version, token)),
      "declarative_app.versions.rollback_done",
    );
    if (ok) {
      await queryClient.invalidateQueries({
        queryKey: declarativeVersionsKey(app.id),
      });
      setVersionsDeclarativeTarget(null);
    }
  };

  const handleUninstallDeclarative = async (app: DeclarativeAppRecord) => {
    setUninstallDeclarativeTarget(null);
    await runDeclarativeAction(
      app,
      "uninstall",
      () => withStepUp((token) => uninstallDeclarativeApp(app.id, token)),
      "declarative_app.uninstall_done",
    );
  };

  const handleExportDeclarative = async (app: DeclarativeAppRecord) => {
    setDeclarativeBusy({ id: app.id, action: "export" });
    try {
      const res = await exportDeclarativeApp(app.id);
      downloadJsonFile(
        `${app.id}-${res.version || app.version}.json`,
        JSON.stringify(res.manifest, null, 2),
      );
    } catch (err) {
      toast.error(lifecycleErrorMessage(err));
    } finally {
      setDeclarativeBusy(null);
    }
  };

  const filterPills: Array<{
    id: StoreFilter;
    label: string;
    count: number;
  }> = [
    {
      id: "all",
      label: t("page.plugins.filter_all", { defaultValue: "全部" }),
      count: counts.all,
    },
    {
      id: "installed",
      label: t("page.plugins.installed_badge", { defaultValue: "已安装" }),
      count: counts.installed,
    },
    {
      id: "builtin",
      label: t("workspace.apps.builtins", { defaultValue: "内置应用" }),
      count: counts.builtin,
    },
    {
      id: "official",
      label: t("page.plugins.store_filter_official", {
        defaultValue: "官方应用",
      }),
      count: counts.official,
    },
    ...(counts.declarative > 0 || categoryFilter === "declarative"
      ? [
          {
            id: "declarative" as const,
            label: t("declarative_app.title", { defaultValue: "自建应用" }),
            count: counts.declarative,
          },
        ]
      : []),
  ];

  const unackedSafeModes = safeModes.filter((s) => !s.acked_at);

  const columns: ColumnDef<AppStoreRow, unknown>[] = [
    {
      id: "app",
      header: () =>
        t("page.plugins.store_col_app", { defaultValue: "应用名称" }),
      cell: ({ row }) => {
        const item = row.original;
        const isInstalledOfficial = item.rowKind === "official_installed";
        const isDeclarative = item.rowKind === "declarative";
        const plugin = isInstalledOfficial ? item.plugin : null;
        const entry =
          item.category === "official" ? item.catalogEntry : undefined;
        const pid = isInstalledOfficial
          ? item.pluginId
          : isDeclarative
            ? item.appId
            : null;
        const isRestoring = pid !== null && restoringPluginId === pid;
        const versionText =
          item.rowKind === "builtin"
            ? null
            : item.version && item.version !== "-"
              ? `v${item.version}`
              : null;

        return (
          <div className="flex min-w-0 items-start gap-3 py-1">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))]">
              <StoreAppIcon row={item} />
            </div>
            <div className="min-w-0 flex-1 overflow-hidden space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {pid ? (
                  <Link
                    to={`/console/plugins/${encodeURIComponent(pid)}`}
                    className="text-sm font-semibold text-foreground hover:underline"
                  >
                    {item.name}
                  </Link>
                ) : (
                  <span className="text-sm font-semibold text-foreground">
                    {item.name}
                  </span>
                )}

                {versionText && (
                  <span className="inline-flex h-[19px] items-center rounded-full border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-1.5 font-mono text-[11px] text-muted-foreground">
                    {versionText}
                  </span>
                )}

                {item.category === "builtin" && (
                  <Badge
                    variant="outline"
                    className="h-[19px] px-1.5 text-[11px] font-normal text-muted-foreground"
                  >
                    {t("workspace.apps.builtin_badge", {
                      defaultValue: "内置",
                    })}
                  </Badge>
                )}

                {item.category === "official" &&
                  (!plugin || !!plugin.catalog_source_id) && (
                    <Badge
                      variant="outline"
                      className="h-[19px] px-1.5 text-[11px] font-medium border-[var(--console-status-info-border,var(--border))] bg-[var(--console-status-info-fill,transparent)] text-[var(--console-status-info-text,var(--foreground))]"
                    >
                      {t("page.plugins.store_badge_official", {
                        defaultValue: "官方",
                      })}
                    </Badge>
                  )}

                {item.category === "declarative" && (
                  <Badge
                    variant="warning"
                    className="h-[19px] px-1.5 text-[11px] font-medium"
                    data-testid={`declarative-unsigned-${item.appId}`}
                  >
                    {t("page.plugins.store_badge_declarative", {
                      defaultValue: "自建",
                    })}
                  </Badge>
                )}

                {plugin?.warning_untested && (
                  <Badge
                    variant="warning"
                    className="h-[19px] px-1.5 text-[11px]"
                  >
                    {t("page.plugins.untested", { defaultValue: "Untested" })}
                  </Badge>
                )}
              </div>

              {plugin && (
                <div className="text-xs text-muted-foreground">
                  {plugin.install_source && (
                    <>
                      {t(`page.plugins.source.${plugin.install_source}`, {
                        defaultValue: plugin.install_source,
                      })}{" "}
                      ·{" "}
                    </>
                  )}
                  {t(
                    plugin.catalog_source_id
                      ? "catalog.linked"
                      : "catalog.unlinked",
                  )}
                </div>
              )}
              {entry && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <button
                    type="button"
                    className="text-foreground underline-offset-2 hover:underline focus-visible:underline"
                    onClick={() => setHistory(entry)}
                  >
                    {t("page.plugins.version_history")}
                  </button>
                  {entry.latest_version && (
                    <span>
                      {t("catalog.latest", { version: entry.latest_version })}
                    </span>
                  )}
                  {entry.release?.version &&
                    entry.latest_version !== entry.release.version && (
                      <span>
                        {t("catalog.recommended", {
                          version: entry.release.version,
                        })}
                      </span>
                    )}
                  {entry.auto_update_version && (
                    <span>
                      {t("catalog.automatic", {
                        version: entry.auto_update_version,
                      })}
                    </span>
                  )}
                  {entry.installed_release_status &&
                    entry.installed_release_status !== "available" && (
                      <Badge variant="warning">
                        {t(`catalog.status.${entry.installed_release_status}`, {
                          defaultValue: entry.installed_release_status,
                        })}
                      </Badge>
                    )}
                  {entry.staged_release_status &&
                    entry.staged_release_status !== "available" && (
                      <Badge variant="warning">
                        {plugin?.staged_version} ·{" "}
                        {t(`catalog.status.${entry.staged_release_status}`, {
                          defaultValue: entry.staged_release_status,
                        })}
                      </Badge>
                    )}
                  {entry.compatibility_reason && (
                    <span className="text-destructive">
                      {t(`catalog.${entry.compatibility_reason}`, {
                        defaultValue: entry.compatibility_reason,
                      })}
                    </span>
                  )}
                </div>
              )}
              {item.description && (
                <p
                  title={item.description}
                  className="block max-w-[220px] sm:max-w-[360px] lg:max-w-[460px] xl:max-w-[540px] truncate text-xs leading-relaxed text-muted-foreground"
                >
                  {item.description}
                </p>
              )}

              {plugin && (plugin.last_error || plugin.incompatible_reason) && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-md border border-[var(--console-status-danger-border,var(--destructive))] bg-[var(--console-status-danger-fill,transparent)] px-2.5 py-1.5 text-xs text-[var(--console-status-danger-text,var(--destructive))]">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">
                    {plugin.last_error ||
                      t("page.plugins.incompatible_inline", {
                        defaultValue: "Incompatible with current core version.",
                      })}
                  </span>
                  {plugin.was_enabled_before_incompat && canWritePlugins && (
                    <SuperAdminHint allowed={isSuperAdmin}>
                      <button
                        type="button"
                        disabled={
                          isRestoring ||
                          !isSuperAdmin ||
                          restoreBlocked(plugin, entry)
                        }
                        onClick={() => void handleRestore(plugin)}
                        className="inline-flex cursor-pointer items-center gap-1 font-medium underline disabled:opacity-50"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {t("page.plugins.restore", { defaultValue: "Restore" })}
                      </button>
                    </SuperAdminHint>
                  )}
                </div>
              )}

              {plugin &&
                canWritePlugins &&
                plugin.status === "pending_reapproval" && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-md border border-[var(--console-status-warn-border)] bg-[var(--console-status-warn-fill)] px-2.5 py-1.5 text-xs text-[var(--console-status-warn-text)]">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 flex-1">
                      {t("page.plugins.permission_diff_title", {
                        defaultValue:
                          "Expanded permissions require re-approval",
                      })}
                    </span>
                    <SuperAdminHint allowed={isSuperAdmin}>
                      <button
                        type="button"
                        disabled={
                          isRestoring ||
                          !isSuperAdmin ||
                          restoreBlocked(plugin, entry)
                        }
                        onClick={() => void handleRestore(plugin)}
                        className="inline-flex cursor-pointer items-center gap-1 font-medium underline disabled:opacity-50"
                      >
                        {t("page.plugins.reapprove_restore", {
                          defaultValue: "Approve & Restore",
                        })}
                      </button>
                    </SuperAdminHint>
                  </div>
                )}

              {isDeclarative && item.app.last_error && (
                <p className="text-xs text-[var(--console-status-danger-text,var(--destructive))] truncate max-w-xl">
                  {item.app.last_error}
                </p>
              )}
            </div>
          </div>
        );
      },
    },
    {
      id: "status",
      header: () => t("page.plugins.col_status", { defaultValue: "状态" }),
      cell: ({ row }) => {
        const item = row.original;
        if (item.rowKind === "builtin") {
          if (!item.immutable && !item.visibilityPolicy?.version)
            return (
              <Badge variant="warning">{t("catalog.visibility_unknown")}</Badge>
            );
          return item.enabled ? (
            <Badge variant="success">
              {t("page.plugins.status_running", { defaultValue: "运行中" })}
            </Badge>
          ) : (
            <Badge variant="secondary">
              {t("page.plugins.filter_disabled", { defaultValue: "已停用" })}
            </Badge>
          );
        }

        if (item.rowKind === "official_available") {
          return (
            <Badge variant="secondary">
              {t("page.plugins.store_status_uninstalled", {
                defaultValue: "未安装",
              })}
            </Badge>
          );
        }

        if (item.rowKind === "declarative") {
          const app = item.app;
          if (app.last_error || app.status === "degraded") {
            return (
              <Badge variant="destructive">
                {t("declarative_app.status.error")}
              </Badge>
            );
          }
          if (!app.approved_by_operator || app.staged_version) {
            return (
              <Badge variant="warning">
                {t("declarative_app.status.pending")}
              </Badge>
            );
          }
          return app.enabled ? (
            <Badge variant="success">
              {t("page.plugins.status_running", { defaultValue: "运行中" })}
            </Badge>
          ) : (
            <Badge variant="secondary">
              {t("page.plugins.filter_disabled", { defaultValue: "已停用" })}
            </Badge>
          );
        }

        const plugin = item.plugin;
        if (
          item.updateInfo &&
          updateTarget(item.updateInfo).action === "upgrade"
        ) {
          return (
            <Badge variant="warning">
              {t("page.plugins.store_status_updatable", {
                defaultValue: "可更新 v{{version}}",
                version: item.updateInfo.release.version,
              })}
            </Badge>
          );
        }
        if (
          item.updateInfo &&
          updateTarget(item.updateInfo).action === "restore"
        ) {
          return (
            <Badge variant="warning">
              {t("page.plugins.compat_downgrade_now", {
                defaultValue: "降级恢复",
              })}{" "}
              v{item.updateInfo.release.version}
            </Badge>
          );
        }
        if (plugin.incompatible_reason) {
          return (
            <Badge variant="destructive">
              {t("page.plugins.status_incompatible", {
                defaultValue: "不兼容",
              })}
            </Badge>
          );
        }
        if (plugin.status === "pending_reapproval") {
          return (
            <Badge variant="warning">
              {t("page.open_platform.plugins.status_pending_reapproval", {
                defaultValue: "待重新审批",
              })}
            </Badge>
          );
        }
        if (plugin.status === "degraded") {
          return (
            <Badge variant="destructive">
              {t("page.plugins.status_degraded", { defaultValue: "异常" })}
            </Badge>
          );
        }
        return plugin.enabled ? (
          <Badge variant="success">
            {t("page.plugins.status_running", { defaultValue: "运行中" })}
          </Badge>
        ) : (
          <Badge variant="secondary">
            {t("page.plugins.filter_disabled", { defaultValue: "已停用" })}
          </Badge>
        );
      },
    },
    {
      id: "scope_or_auto",
      header: () =>
        t("page.plugins.store_col_scope_auto", {
          defaultValue: "范围 / 自动更新",
        }),
      cell: ({ row }) => {
        const item = row.original;

        if (item.rowKind === "builtin") {
          if (item.immutable) {
            return (
              <span className="text-xs text-muted-foreground whitespace-nowrap">
                {t("page.plugins.store_core_always_on", {
                  defaultValue: "全员常驻",
                })}
              </span>
            );
          }
          if (!item.visibilityPolicy?.version) return <span>—</span>;
          const mode = item.visibilityPolicy.visibility_mode;
          const modeLabel = t(
            `page.open_platform.plugins.visibility_mode.${mode}`,
            { defaultValue: "全员可见" },
          );
          return (
            <button
              type="button"
              onClick={() =>
                setVisibilityDrawerBuiltin(
                  item.builtinId as ToggleableBuiltinId,
                )
              }
              className="inline-flex items-center gap-1 rounded-full border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-2.5 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-[var(--console-surface-hover,var(--accent))] cursor-pointer console-press whitespace-nowrap"
              data-testid={`builtin-scope-pill-${item.builtinId}`}
            >
              <span>{modeLabel}</span>
              <ChevronDown className="h-3 w-3 text-muted-foreground" />
            </button>
          );
        }

        if (item.rowKind === "official_available") {
          return <span className="text-xs text-muted-foreground">—</span>;
        }

        if (item.rowKind === "declarative") {
          const scopeLabel =
            item.app.domain_scope === "selected"
              ? t("declarative_app.list.scope_selected", {
                  count: item.app.domain_ids?.length ?? 0,
                })
              : t("declarative_app.list.scope_all");
          return (
            <span className="text-xs text-muted-foreground whitespace-nowrap">
              {scopeLabel}
            </span>
          );
        }

        const plugin = item.plugin;
        const pid = item.pluginId;
        return (
          <div className="inline-flex items-center gap-2 whitespace-nowrap">
            <SuperAdminHint allowed={isSuperAdmin}>
              <Switch
                checked={Boolean(plugin.auto_update)}
                disabled={
                  !canWritePlugins ||
                  !isSuperAdmin ||
                  (!plugin.catalog_source_id && !plugin.auto_update) ||
                  togglingAutoUpdateId === pid
                }
                aria-label={t("page.open_platform.plugins.auto_update")}
                onCheckedChange={(checked) =>
                  void handleToggleAutoUpdate(plugin, checked)
                }
              />
            </SuperAdminHint>
            <span className="text-xs text-muted-foreground">
              {t("page.open_platform.plugins.auto_update")}
            </span>
          </div>
        );
      },
    },
    {
      id: "actions",
      header: () => (
        <div className="text-right">
          {t("common.actions", { defaultValue: "操作" })}
        </div>
      ),
      cell: ({ row }) => {
        const item = row.original;

        if (item.rowKind === "builtin") {
          if (item.immutable) {
            return (
              <div className="text-right whitespace-nowrap">
                <span className="text-xs text-muted-foreground">
                  {t("page.plugins.store_core_builtin", {
                    defaultValue: "核心内置",
                  })}
                </span>
              </div>
            );
          }
          const bid = item.builtinId as ToggleableBuiltinId;
          return (
            <div className="flex items-center justify-end gap-2 whitespace-nowrap">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!item.visibilityPolicy?.version}
                className="h-7 px-2.5 text-xs console-press"
                onClick={() => setVisibilityDrawerBuiltin(bid)}
                data-testid={`builtin-scope-btn-${bid}`}
              >
                {t("page.plugins.store_visibility_scope", {
                  defaultValue: "可见范围",
                })}
              </Button>
              {!item.visibilityPolicy?.version ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loading || Boolean(togglingBuiltinId)}
                  onClick={() => void reloadBuiltin(bid)}
                  data-testid={`builtin-retry-${bid}`}
                >
                  {t("page.open_platform.plugins.visibility_retry")}
                </Button>
              ) : (
                <Switch
                  checked={item.enabled}
                  disabled={
                    !canManageVisibility ||
                    Boolean(togglingBuiltinId) ||
                    loading
                  }
                  aria-label={`${item.name} ${t("page.plugins.action_enable", { defaultValue: "启用" })}`}
                  data-testid={`builtin-toggle-${bid}`}
                  onCheckedChange={(next) =>
                    void handleToggleBuiltin(bid, next)
                  }
                />
              )}
            </div>
          );
        }

        if (item.rowKind === "official_available") {
          return (
            <div className="flex items-center justify-end whitespace-nowrap">
              {canWritePlugins ? (
                <SuperAdminHint allowed={isSuperAdmin}>
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 px-3 text-xs console-press"
                    disabled={
                      !isSuperAdmin ||
                      !item.catalogEntry.release?.digest ||
                      item.catalogEntry.compatible === false ||
                      loading
                    }
                    onClick={() =>
                      setTargets([
                        {
                          id: item.pluginId,
                          name: item.name,
                          publisher: item.catalogEntry.publisher,
                          source_id: item.catalogEntry.source_id,
                          release: item.catalogEntry.release,
                          action: "install",
                        },
                      ])
                    }
                    data-testid={`catalog-install-${item.pluginId}`}
                  >
                    {t("page.plugins.install", { defaultValue: "安装" })}
                  </Button>
                </SuperAdminHint>
              ) : (
                <span className="text-xs text-muted-foreground">—</span>
              )}
            </div>
          );
        }

        if (item.rowKind === "declarative") {
          const app = item.app;
          const rowBusy =
            declarativeBusy?.id === app.id ? declarativeBusy.action : null;
          const needsApproval =
            !app.approved_by_operator || Boolean(app.staged_version);
          const name = app.manifest.name || app.id;
          return (
            <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
              {needsApproval && canWritePlugins && (
                <SuperAdminHint allowed={canManageDeclarative}>
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 px-2.5 text-xs console-press"
                    disabled={!canManageDeclarative || rowBusy !== null}
                    onClick={() => setApproveDeclarativeTarget(app)}
                    data-testid={`declarative-approve-${app.id}`}
                  >
                    <ShieldCheck
                      className="mr-1 h-3.5 w-3.5"
                      aria-hidden="true"
                    />
                    {t("declarative_app.approve.action")}
                  </Button>
                </SuperAdminHint>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-xs console-press"
                asChild
              >
                <Link to={`/console/plugins/${encodeURIComponent(app.id)}`}>
                  {t("workspace.apps.settings", { defaultValue: "设置" })}
                </Link>
              </Button>
              {!needsApproval && canWritePlugins && (
                <SuperAdminHint allowed={canManageDeclarative}>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs console-press"
                    disabled={!canManageDeclarative || rowBusy !== null}
                    onClick={() => void handleToggleDeclarative(app)}
                    data-testid={`declarative-toggle-${app.id}`}
                  >
                    {app.enabled
                      ? t("declarative_app.disable")
                      : t("declarative_app.enable")}
                  </Button>
                </SuperAdminHint>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7"
                    aria-label={t("common.actions", { defaultValue: "操作" })}
                    data-testid={`declarative-actions-${app.id}`}
                  >
                    <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() =>
                      setPreviewDeclarativeTarget({
                        appId: app.id,
                        name,
                        manifest: app.manifest,
                      })
                    }
                    data-testid={`declarative-preview-${app.id}`}
                  >
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("declarative_app.preview.action", { name })}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => setVersionsDeclarativeTarget(app)}
                    data-testid={`declarative-versions-${app.id}`}
                  >
                    <History className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("declarative_app.versions.action", { name })}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={rowBusy !== null}
                    onSelect={() => void handleExportDeclarative(app)}
                    data-testid={`declarative-export-${app.id}`}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("declarative_app.export.action", { name })}
                  </DropdownMenuItem>
                  {canWritePlugins && (
                    <>
                      <DropdownMenuSeparator />
                      <SuperAdminHint allowed={canManageDeclarative}>
                        <DropdownMenuItem
                          className="w-full text-destructive focus:text-destructive"
                          disabled={!canManageDeclarative || rowBusy !== null}
                          onSelect={() => setUninstallDeclarativeTarget(app)}
                          data-testid={`declarative-uninstall-${app.id}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          {t("declarative_app.uninstall.action", { name })}
                        </DropdownMenuItem>
                      </SuperAdminHint>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        }

        // Installed official app
        const plugin = item.plugin;
        const pid = item.pluginId;
        const primaryAction = plugin.manifest?.actions?.[0];

        return (
          <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
            {item.updateInfo && canWritePlugins && (
              <SuperAdminHint allowed={isSuperAdmin}>
                <Button
                  type="button"
                  size="sm"
                  className="h-7 px-2.5 text-xs console-press"
                  disabled={!isSuperAdmin || loading}
                  onClick={() =>
                    item.updateInfo &&
                    setTargets([updateTarget(item.updateInfo)])
                  }
                  data-testid={`plugin-upgrade-${pid}`}
                >
                  {t(
                    updateTarget(item.updateInfo).action === "restore"
                      ? "page.plugins.compat_downgrade_now"
                      : "page.plugins.store_update",
                  )}
                </Button>
              </SuperAdminHint>
            )}
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2.5 text-xs console-press"
              asChild
            >
              <Link to={`/console/plugins/${encodeURIComponent(pid)}`}>
                {t("workspace.apps.settings", { defaultValue: "设置" })}
              </Link>
            </Button>
            {canWritePlugins && (
              <>
                <SuperAdminHint
                  allowed={isSuperAdmin || Boolean(plugin.enabled)}
                >
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs console-press"
                    disabled={
                      (!isSuperAdmin ||
                        activationBlocked(plugin, item.catalogEntry)) &&
                      !plugin.enabled
                    }
                    onClick={() => void handleToggleEnable(plugin)}
                    data-testid={`plugin-toggle-${pid}`}
                  >
                    {plugin.enabled
                      ? t("page.plugins.action_disable", {
                          defaultValue: "停用",
                        })
                      : t("page.plugins.action_enable", {
                          defaultValue: "启用",
                        })}
                  </Button>
                </SuperAdminHint>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      aria-label={t("common.actions", {
                        defaultValue: "Actions",
                      })}
                      data-testid={`plugin-actions-${pid}`}
                    >
                      <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {primaryAction && (
                      <DropdownMenuItem
                        disabled={
                          !plugin.enabled ||
                          runningActionKey === `${pid}:${primaryAction.id}`
                        }
                        onSelect={() =>
                          void handleRunAction(plugin, primaryAction)
                        }
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        {t(primaryAction.label_key, {
                          defaultValue: primaryAction.id,
                        })}
                      </DropdownMenuItem>
                    )}
                    <SuperAdminHint
                      allowed={isSuperAdmin || Boolean(plugin.enabled)}
                    >
                      <DropdownMenuItem
                        className="w-full"
                        disabled={
                          (!isSuperAdmin ||
                            activationBlocked(plugin, item.catalogEntry)) &&
                          !plugin.enabled
                        }
                        onSelect={() => void handleToggleEnable(plugin)}
                      >
                        {plugin.enabled ? (
                          <PowerOff
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                        ) : (
                          <Power className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {plugin.enabled
                          ? t("page.plugins.action_disable", {
                              defaultValue: "Disable",
                            })
                          : t("page.plugins.action_enable", {
                              defaultValue: "Enable",
                            })}
                      </DropdownMenuItem>
                    </SuperAdminHint>
                    <DropdownMenuSeparator />
                    <SuperAdminHint allowed={isSuperAdmin}>
                      <DropdownMenuItem
                        className="w-full text-destructive focus:text-destructive"
                        disabled={!isSuperAdmin}
                        onSelect={() => {
                          setPurgeData(false);
                          setUninstallTarget(plugin);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {t("page.plugins.store_uninstall", {
                          defaultValue: "卸载",
                        })}
                      </DropdownMenuItem>
                    </SuperAdminHint>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-5 console-view-enter">
      <PageHeader
        title={t("nav.plugins", { defaultValue: "应用中心" })}
        description={t("page.plugins.installed_desc", {
          defaultValue: "管理内置工作台应用与官方扩展应用",
        })}
        badge={
          devMode ? (
            <Badge variant="warning">
              {t("page.plugins.dev_mode_badge", { defaultValue: "Dev Mode" })}
            </Badge>
          ) : undefined
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canWritePlugins &&
              isSuperAdmin &&
              upgradeableUpdates.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs console-press"
                  disabled={loading}
                  onClick={() =>
                    setTargets(upgradeableUpdates.map(updateTarget))
                  }
                >
                  <ArrowUpCircle className="mr-1.5 h-3.5 w-3.5" />
                  {t("page.plugins.upgrade_all", {
                    defaultValue: "Upgrade All ({{count}})",
                    count: upgradeableUpdates.length,
                  })}
                </Button>
              )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs console-press"
              disabled={loading || refreshing}
              onClick={() => void handleRefreshCatalog()}
            >
              <RefreshCw
                className={cn(
                  "mr-1.5 h-3.5 w-3.5",
                  (loading || refreshing) && "animate-spin",
                )}
              />
              {t("action.refresh", { defaultValue: "刷新" })}
            </Button>
            {canWritePlugins && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-8 w-8 console-press"
                    aria-label={t("common.actions", {
                      defaultValue: "更多操作",
                    })}
                    data-testid="app-center-more-actions"
                  >
                    <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    disabled={!isSuperAdmin}
                    onSelect={() => setUploadOpen(true)}
                    data-testid="app-center-upload-urplug"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("page.plugins.upload_urplug", {
                      defaultValue: "上传离线 .urplug",
                    })}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => setImportDeclarativeOpen(true)}
                    data-testid="app-center-import-declarative"
                  >
                    <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("page.plugins.store_import_declarative", {
                      defaultValue: "导入自建应用 (JSON)",
                    })}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        }
      />

      {(categoryFilter === "all" ||
        categoryFilter === "official" ||
        categoryFilter === "installed") &&
        !loadError && (
          <div
            aria-live="polite"
            className="space-y-1 text-xs text-muted-foreground"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
              <span className="font-medium text-foreground">
                {t("catalog.official")}
                {meta.sequence != null && ` #${meta.sequence}`}
              </span>
              {!loading && (
                <span>
                  {t(
                    meta.verified
                      ? "catalog.index_verified"
                      : "catalog.index_unknown",
                  )}
                </span>
              )}
              {meta.last_synced_at && (
                <span>
                  {t("catalog.synced", {
                    date: formatH23DateTime(meta.last_synced_at),
                  })}
                </span>
              )}
              {meta.expires_at && (
                <span>
                  {t("catalog.expires", {
                    date: formatH23DateTime(meta.expires_at),
                  })}
                </span>
              )}
            </div>
            {catalogErrors.length > 0 && (
              <p className="break-words text-destructive">
                {t("catalog.unavailable")} ·{" "}
                {[...new Set(catalogErrors)]
                  .map((e) =>
                    e === "CATALOG_NOT_SYNCED"
                      ? t("catalog.CATALOG_NOT_SYNCED")
                      : e,
                  )
                  .join(" · ")}
              </p>
            )}
          </div>
        )}
      {(retired === "sources" || retired === "governance") && (
        <aside
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-md border p-4 text-sm"
        >
          <p className="min-w-0 flex-1 basis-60 break-words">
            {auth && !auth.hasPermission("plugins:read")
              ? t("console.retired.restricted")
              : retired === "sources"
                ? t("console.retired.sources")
                : t("console.retired.governance")}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setSearchParams(
                (prev) => {
                  const p = new URLSearchParams(prev);
                  p.delete("retired");
                  return p;
                },
                { replace: true },
              )
            }
          >
            {t("action.close")}
          </Button>
        </aside>
      )}
      {unackedSafeModes.length > 0 && (
        <div className="space-y-2">
          {unackedSafeModes.map((sm) => (
            <InlineAlert
              key={sm.stage}
              variant="warning"
              title={t("page.open_platform.plugins.safe_mode_title", {
                stage: sm.stage,
              })}
              message={
                typeof sm.reason === "string"
                  ? sm.reason
                  : JSON.stringify(sm.reason)
              }
              action={
                canWritePlugins ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setStepUpAction({
                        kind: "ack_safe_mode",
                        stage: sm.stage,
                      })
                    }
                  >
                    {t("page.open_platform.plugins.ack_safe_mode")}
                  </Button>
                ) : undefined
              }
            />
          ))}
        </div>
      )}

      {loadError && (
        <InlineAlert
          variant="destructive"
          title={t("common.load_failed", { defaultValue: "Failed to load" })}
          message={loadError}
          action={
            <Button size="sm" variant="outline" onClick={() => void loadAll()}>
              <RefreshCw className="mr-1 h-3.5 w-3.5" />
              {t("action.retry", { defaultValue: "Retry" })}
            </Button>
          }
        />
      )}

      <FilterBar
        filters={
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="tablist"
            aria-label={t("page.plugins.store_filter_aria", {
              defaultValue: "应用分类筛选",
            })}
          >
            {filterPills.map((pill) => {
              const active = categoryFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategoryFilter(pill.id)}
                  data-testid={`store-filter-${pill.id}`}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors cursor-pointer console-press",
                    active
                      ? "border-[var(--console-accent,var(--primary))] bg-[var(--console-accent,var(--primary))] text-[var(--console-accent-fg,var(--primary-foreground))]"
                      : "border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--background))] text-[var(--console-ink-secondary,var(--muted-foreground))] hover:text-foreground hover:bg-[var(--console-surface-hover,var(--accent))]",
                  )}
                >
                  <span>{pill.label}</span>
                  <span
                    className={cn(
                      "tabular-nums text-[11px]",
                      active ? "opacity-85" : "text-muted-foreground",
                    )}
                  >
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>
        }
        actions={
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("page.plugins.store_search_placeholder", {
                defaultValue: "搜索应用名称或功能...",
              })}
              className="h-8 bg-[var(--console-surface-subtle,var(--background))] border-[var(--console-border-strong,var(--input))] pl-8 pr-8 text-xs sm:text-sm"
              data-testid="store-search-input"
            />
            {search && (
              <button
                type="button"
                aria-label={t("action.clear", { defaultValue: "清空" })}
                onClick={() => setSearch("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        }
        hasActiveFilters={Boolean(search) || categoryFilter !== "all"}
        onReset={() => {
          setSearch("");
          setCategoryFilter("all");
        }}
      />

      <DataTable
        columns={columns}
        data={filteredRows}
        getRowId={(r) => r.id}
        loading={loading && plugins.length === 0 && catalogEntries.length === 0}
        skeletonRows={5}
        emptyIcon={<Blocks className="h-5 w-5" />}
        emptyTitle={t("page.plugins.store_empty_title", {
          defaultValue: "未找到匹配的应用",
        })}
        emptyDescription={
          categoryFilter === "declarative"
            ? t("declarative_app.list.empty")
            : t("page.plugins.store_empty_desc", {
                defaultValue: "请尝试调整筛选条件或搜索关键词。",
              })
        }
        emptyAction={
          categoryFilter === "declarative" && canWritePlugins ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setImportDeclarativeOpen(true)}
            >
              <FileCode2 className="mr-1.5 h-4 w-4" />
              {t("page.plugins.store_import_declarative", {
                defaultValue: "导入自建应用 (JSON)",
              })}
            </Button>
          ) : search || categoryFilter !== "all" ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setSearch("");
                setCategoryFilter("all");
              }}
            >
              {t("action.reset", { defaultValue: "重置" })}
            </Button>
          ) : undefined
        }
      />

      {/* Built-in App Visibility Drawer */}
      <DetailDrawer
        open={Boolean(visibilityDrawerBuiltin)}
        onOpenChange={(open) => {
          if (!open) setVisibilityDrawerBuiltin(null);
        }}
        title={
          visibilityDrawerBuiltin
            ? `${t(`workspace.nav.${visibilityDrawerBuiltin}`)} · ${t("page.open_platform.plugins.visibility_title")}`
            : ""
        }
        width="lg"
      >
        {visibilityDrawerBuiltin && (
          <PluginVisibilityPanel
            key={visibilityDrawerBuiltin}
            builtin
            pluginId={visibilityDrawerBuiltin}
            pluginName={t(`workspace.nav.${visibilityDrawerBuiltin}`)}
            canWrite={canManageVisibility}
            onSaved={(policy) => {
              setBuiltinPolicies((prev) => ({
                ...prev,
                [visibilityDrawerBuiltin]: policy,
              }));
            }}
          />
        )}
      </DetailDrawer>

      {/* Offline .urplug Upload Dialog */}
      <ExtensionInstallDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        mode="upload"
        onSuccess={() => refreshAfterMutation()}
      />

      {targets.length > 0 && canWritePlugins && isSuperAdmin && (
        <CatalogReviewDialog
          targets={targets}
          onClose={() => setTargets([])}
          onApplied={refreshAfterMutation}
        />
      )}
      {history && (
        <CatalogHistory
          id={history.id}
          source={history.source_id}
          onClose={() => setHistory(undefined)}
        />
      )}

      {/* Declarative App JSON Import Dialog */}
      <Dialog
        open={importDeclarativeOpen}
        onOpenChange={setImportDeclarativeOpen}
      >
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {t("page.plugins.store_import_declarative", {
                defaultValue: "导入自建应用 (JSON)",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("declarative_app.description")}
            </DialogDescription>
          </DialogHeader>
          <ImportPanel
            embedded
            canImport={canManageDeclarative}
            withStepUp={withStepUp}
            errorMessage={lifecycleErrorMessage}
            onImported={() => {
              setImportDeclarativeOpen(false);
              void refreshAfterMutation();
            }}
          />
        </DialogContent>
      </Dialog>

      {/* Safe Uninstall Confirmation Dialog */}
      <Dialog
        open={Boolean(uninstallTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setUninstallTarget(null);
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
                name: uninstallTarget
                  ? resolvePluginMeta(uninstallTarget).name
                  : "",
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
                setUninstallTarget(null);
                setPurgeData(false);
              }}
            >
              {t("action.cancel", { defaultValue: "Cancel" })}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                if (!uninstallTarget) return;
                const target = uninstallTarget;
                const shouldPurge = purgeData;
                setUninstallTarget(null);
                setPurgeData(false);
                setStepUpAction({
                  kind: "uninstall",
                  plugin: target,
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
      <Dialog
        open={Boolean(approvalPlugin)}
        onOpenChange={(open) => {
          if (!open) {
            setApprovalPlugin(null);
            setApprovalConfirmed(false);
          }
        }}
      >
        <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-primary" />
              {t("page.open_platform.plugins.approval_title", {
                name: approvalPlugin
                  ? resolvePluginMeta(approvalPlugin).name
                  : "",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("page.open_platform.plugins.approval_desc")}
            </DialogDescription>
          </DialogHeader>
          {approvalPlugin && (
            <div className="space-y-3 text-xs">
              <div className="rounded-md border bg-[var(--console-surface-subtle,var(--muted))] p-2.5 font-mono">
                {getPluginId(approvalPlugin)} · v
                {getPluginVersion(approvalPlugin)}
                {approvalPlugin.manifest?.publisher
                  ? ` · ${approvalPlugin.manifest.publisher}`
                  : ""}
              </div>
              {getHighRiskScopes(
                approvalPlugin.manifest?.scopes,
                approvalPlugin.manifest?.delegated_scopes,
                approvalPlugin.high_risk_scopes,
              ).length > 0 && (
                <InlineAlert
                  variant="warning"
                  title={t("page.plugins.high_risk_scopes", {
                    defaultValue: "High-risk scopes requested",
                  })}
                  message={getHighRiskScopes(
                    approvalPlugin.manifest?.scopes,
                    approvalPlugin.manifest?.delegated_scopes,
                    approvalPlugin.high_risk_scopes,
                  ).join(", ")}
                />
              )}
              <code className="block break-all">
                {approvalPlugin.image_digest}
              </code>
              <PermissionList release={approvalPlugin.manifest ?? {}} />
              <label className="flex cursor-pointer items-start gap-2 pt-2">
                <Checkbox
                  checked={approvalConfirmed}
                  onCheckedChange={(c) => setApprovalConfirmed(Boolean(c))}
                />
                <span>{t("page.open_platform.plugins.approval_confirm")}</span>
              </label>
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setApprovalPlugin(null)}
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
        plugin={reapprovalPlugin}
        busy={restoringPluginId !== null}
        onCancel={() => setReapprovalPlugin(null)}
        onConfirm={(target) => {
          setReapprovalPlugin(null);
          void runRestore(target, true);
        }}
      />

      {/* Declarative App Dialogs */}
      <ApproveDialog
        app={approveDeclarativeTarget}
        busy={declarativeBusy?.action === "approve"}
        onCancel={() => setApproveDeclarativeTarget(null)}
        onConfirm={(app, digest) => void handleApproveDeclarative(app, digest)}
      />

      <VersionsDialog
        app={versionsDeclarativeTarget}
        canWrite={canManageDeclarative}
        busy={declarativeBusy?.action === "rollback"}
        onClose={() => setVersionsDeclarativeTarget(null)}
        onRollback={(app, version) =>
          void handleRollbackDeclarative(app, version)
        }
      />

      <ViewPreviewDialog
        target={previewDeclarativeTarget}
        onClose={() => setPreviewDeclarativeTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(uninstallDeclarativeTarget)}
        onOpenChange={(open) => {
          if (!open) setUninstallDeclarativeTarget(null);
        }}
        title={t("declarative_app.uninstall.title", {
          name:
            uninstallDeclarativeTarget?.manifest.name ||
            uninstallDeclarativeTarget?.id ||
            "",
        })}
        description={t("declarative_app.uninstall.description")}
        confirmLabel={t("declarative_app.uninstall.confirm")}
        destructive
        onConfirm={() => {
          if (uninstallDeclarativeTarget) {
            void handleUninstallDeclarative(uninstallDeclarativeTarget);
          }
        }}
      />

      <StepUpDialog
        open={Boolean(stepUpAction)}
        onOpenChange={(open) => {
          if (!open) setStepUpAction(null);
        }}
        onVerified={(token) => {
          void handleStepUpVerified(token);
        }}
      />
      {stepUpDialog}
    </div>
  );
}
