import {
  BuiltinAccessContext,
  canOpenBuiltin,
  useBuiltinAccess,
} from "./builtin-access";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  isWorkspacePopoutPath,
  isWorkspacePopoutWindowMode,
} from "@/features/mail/popout-url";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { useOptionalAuth } from "@/app/auth-context";
import { request } from "@/lib/api/client";
import { useWorkspaceDocumentMarker } from "./use-workspace-document-marker";
import {
  scheduleWorkspaceIdlePrefetch,
  workspaceRouteIdForPath,
} from "@/app/workspace-route-prefetch";
import { useOptionalThemeMode, type ThemeMode } from "@/app/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useToast } from "@/components/ui/toast";
import {
  BrandAppearance,
  safeBrandURL,
  usePublicBrand,
} from "@/components/brand/public-brand";
import {
  clearMailboxSession,
  deleteMailboxSession,
  getMailboxAddress,
  hasMailboxSession,
  listFolders,
  mailboxRequest,
} from "@/features/mailbox/mailbox-api";
import { purgeClientSessionCaches } from "@/lib/query-client";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import {
  normalizeWorkspaceApps,
  type NormalizedWorkspaceAppItem,
  type WorkspaceAppsResponse,
} from "@/features/workspace/apps/workspace-apps-model";
import { WorkspaceCommandPalette } from "@/features/workspace/components/workspace-command-palette";
import { listTasks } from "@/features/workspace/tasks/api";
import {
  PINNED_APPS_STORAGE_KEY,
  persistAppearancePreference,
  readStoredPinnedApps,
  writeStorageValue,
} from "./workspace-storage";
import { WorkspaceRuntimeProvider } from "./workspace-runtime";
import { MailOverlayProvider } from "./mail-overlay/mail-overlay-provider";
import { useWorkspaceTheme } from "./workspace-theme-context";
import { NotificationBell } from "./notification-bell";
import { WebmailReminderToastHost } from "@/features/mailbox/mailbox-reminders";
import { isNavItemActive, WORKSPACE_NAV_ITEMS } from "./shell/nav-items";
import { useSidebarMode } from "./shell/use-sidebar-mode";
import { WorkspaceSidebar } from "./shell/workspace-sidebar";
import { WorkspaceMobileChrome } from "./shell/workspace-mobile-chrome";

export {
  useWorkspaceTheme,
  type ThemeBootstrapPreview,
  type WorkspaceThemeContextValue,
} from "./workspace-theme-context";

const EMPTY_HIDDEN_CORE_APPS: string[] = [];
const noopPatchUserPreferences = () => {};

function WorkspaceShellDefault() {
  useWorkspaceDocumentMarker();
  const builtinAccess = useBuiltinAccess();
  const { t } = useTranslation();
  const auth = useOptionalAuth();
  const themeCtx = useOptionalThemeMode();
  const { dismiss: dismissToasts } = useToast();
  const brand = usePublicBrand();
  const location = useLocation();
  const navigate = useNavigate();
  const workspace = useWorkspaceTheme();
  if (!workspace) {
    throw new Error("WorkspaceShellDefault requires WorkspaceRuntimeProvider");
  }
  const {
    themeOptions,
    themeIdentity,
    hiddenCoreApps = EMPTY_HIDDEN_CORE_APPS,
    bootstrapVersion = 0,
    userPreferences,
    patchUserPreferences = noopPatchUserPreferences,
  } = workspace;

  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [mobileMenuAnchor, setMobileMenuAnchor] = useState<
    "header" | "more" | null
  >(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [pinnedAppIds, setPinnedAppIds] = useState<string[] | null>(() =>
    readStoredPinnedApps(),
  );

  const mainRef = useRef<HTMLElement>(null);
  const userEditedPinnedRef = useRef(false);

  const { data: adminDomainsData } = useQuery({
    queryKey: ["workspace", "admin-domain-dns-check"],
    queryFn: ({ signal }) =>
      request<{
        domains?: Array<{
          id: number;
          fqdn: string;
          display_fqdn?: string;
          lifecycle_state?: string;
        }>;
      }>("/api/v1/domains?page_size=5", { signal }),
    enabled: Boolean(auth?.isAdmin && auth?.isAuthenticated),
    staleTime: 60_000,
    retry: false,
  });

  const pendingDnsDomain = useMemo(() => {
    const list = adminDomainsData?.domains;
    if (!Array.isArray(list)) return null;
    return (
      list.find((d) =>
        ["pending_dns", "configuring", "attention"].includes(
          d.lifecycle_state ?? "",
        ),
      ) ?? null
    );
  }, [adminDomainsData]);

  const canPersistPreferences =
    hasMailboxSession() || Boolean(auth?.isAuthenticated);
  const patchAppearancePreference = useCallback(
    (payload: Record<string, unknown>) =>
      persistAppearancePreference(payload, canPersistPreferences),
    [canPersistPreferences],
  );

  const { mode: sidebarMode, toggle: handleToggleSidebarMode } = useSidebarMode(
    {
      pathname: location.pathname,
      bootstrapVersion,
      userPreferences,
      themeSidebar: themeOptions?.layout?.sidebar,
      patchUserPreferences,
      patchAppearancePreference,
    },
  );

  // The plugin OAuth callback (`?plugin_oauth_id=&code=&state=`) is handled by
  // WorkspaceRuntimeProvider so it keeps working when a theme replaces this shell.

  // Applies server pinned-app preferences once per theme bootstrap response.
  // Sidebar mode bootstrap lives in useSidebarMode and keeps the same triggers.
  useEffect(() => {
    if (bootstrapVersion === 0) return;
    if (
      !userEditedPinnedRef.current &&
      Array.isArray(userPreferences?.pinned_apps)
    ) {
      const serverPinned = userPreferences.pinned_apps.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      );
      setPinnedAppIds(serverPinned);
      writeStorageValue(PINNED_APPS_STORAGE_KEY, JSON.stringify(serverPinned));
    }
  }, [bootstrapVersion, userPreferences, themeOptions?.layout?.sidebar]);

  useEffect(() => {
    dismissToasts();
    setMobileMenuAnchor(null);
    if (mainRef.current) {
      mainRef.current.scrollTop = 0;
    }
  }, [location.pathname, dismissToasts]);

  // Warm the other workspace route chunks during idle time so the first click
  // on mail/calendar/... does not pay the chunk download + parse waterfall.
  useEffect(() => {
    if (import.meta.env.MODE === "test") return;
    return scheduleWorkspaceIdlePrefetch(
      workspaceRouteIdForPath(window.location.pathname),
    );
  }, []);

  const effectiveBrand = useMemo(() => {
    if (!brand || (!themeIdentity?.site_name && !themeIdentity?.logo_url)) {
      return brand;
    }
    return {
      ...brand,
      ...(themeIdentity.site_name ? { name: themeIdentity.site_name } : {}),
      ...(themeIdentity.logo_url ? { logo_url: themeIdentity.logo_url } : {}),
    };
  }, [brand, themeIdentity]);

  const isAdmin = Boolean(
    auth?.isAuthenticated && (auth.isAdmin || auth.admin),
  );
  const brandName =
    effectiveBrand?.name?.trim() ||
    themeIdentity?.site_name?.trim() ||
    t("workspace.context.brand_default");
  const logoUrl = safeBrandURL(effectiveBrand?.logo_url);
  const userEmail = auth?.user?.email || getMailboxAddress() || "";
  const userDisplayName = auth?.user?.display_name?.trim() || "";
  const mailboxScope = userEmail.toLowerCase();
  const queriesEnabled = Boolean(hasMailboxSession() || auth?.isAuthenticated);

  const foldersQuery = useQuery({
    queryKey: workspaceKeys.folders(mailboxScope),
    queryFn: () => listFolders({ withCounts: true }),
    staleTime: 30_000,
    retry: 1,
    enabled: queriesEnabled,
  });

  const tasksQuery = useQuery({
    queryKey: workspaceKeys.tasks(mailboxScope),
    queryFn: () => listTasks(),
    staleTime: 30_000,
    retry: 1,
    enabled: queriesEnabled && builtinAccess.tasks,
  });

  const appsQuery = useQuery({
    queryKey: workspaceKeys.apps(mailboxScope),
    queryFn: async () => {
      const res = await mailboxRequest<WorkspaceAppsResponse>(
        "/api/v1/mailbox/workspace/apps",
      );
      return normalizeWorkspaceApps(res);
    },
    staleTime: 30_000,
    retry: 1,
    enabled: queriesEnabled && !workspace?.safeMode?.active,
  });

  const unreadMailCount = useMemo(() => {
    const folders = foldersQuery.data?.folders ?? [];
    const inbox = folders.find((f) => f.name.toUpperCase() === "INBOX");
    return inbox?.unseen ?? 0;
  }, [foldersQuery.data]);

  const { openTasksCount, hasOverdueTasks } = useMemo(() => {
    const tasks = tasksQuery.data ?? [];
    const nowMs = Date.now();
    let open = 0;
    let overdue = false;
    for (const task of tasks) {
      if (task.status !== "done" && task.status !== "archived") {
        open += 1;
        if (task.due_at && new Date(task.due_at).getTime() < nowMs) {
          overdue = true;
        }
      }
    }
    return { openTasksCount: open, hasOverdueTasks: overdue };
  }, [tasksQuery.data]);

  const visibleApps = useMemo(
    () => (workspace?.safeMode?.active ? [] : (appsQuery.data ?? [])),
    [appsQuery.data, workspace?.safeMode?.active],
  );
  const pinnedApps = useMemo(() => {
    if (pinnedAppIds === null) {
      return [];
    }
    const byId = new Map(visibleApps.map((app) => [app.plugin_id, app]));
    return pinnedAppIds
      .map((id) => byId.get(id))
      .filter((app): app is NormalizedWorkspaceAppItem => Boolean(app));
  }, [visibleApps, pinnedAppIds]);

  const effectivePinnedIds = useMemo(
    () => pinnedApps.map((app) => app.plugin_id),
    [pinnedApps],
  );

  const activeNav = WORKSPACE_NAV_ITEMS.find((item) =>
    isNavItemActive(item, location.pathname),
  );

  const activeSectionLabel = location.pathname.startsWith("/workspace/settings")
    ? t("workspace.nav.settings")
    : location.pathname.startsWith("/workspace/trash")
      ? t("workspace.trash.title", { defaultValue: "Trash" })
      : location.pathname.startsWith("/workspace/notifications")
        ? t("workspace.notifications.title", { defaultValue: "Notifications" })
        : t((activeNav ?? WORKSPACE_NAV_ITEMS[0]).labelKey);

  const routeSectionKey = useMemo(() => {
    const trimmed = location.pathname.replace(/^\/workspace\/?/, "");
    return trimmed ? trimmed.split("/")[0] : "home";
  }, [location.pathname]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.title = `${activeSectionLabel} · ${brandName}`;
    }
  }, [activeSectionLabel, brandName]);

  const handleSignOut = async () => {
    setUserMenuOpen(false);
    try {
      await Promise.allSettled([deleteMailboxSession(), auth?.logout()]);
    } finally {
      clearMailboxSession();
      purgeClientSessionCaches();
      navigate("/login", { replace: true });
    }
  };

  const colorModeLocked = Boolean(themeOptions?.color_mode_locked);
  const setThemeMode = themeCtx?.setMode;
  const applyAndPersistThemeMode = useCallback(
    (nextMode: ThemeMode) => {
      if (colorModeLocked || !setThemeMode) return;
      setThemeMode(nextMode);
      patchUserPreferences({ theme_mode: nextMode });
      patchAppearancePreference({ theme_mode: nextMode });
    },
    [
      colorModeLocked,
      setThemeMode,
      patchUserPreferences,
      patchAppearancePreference,
    ],
  );

  const updatePinnedApps = useCallback(
    (nextIds: string[]) => {
      const deduped = Array.from(new Set(nextIds));
      userEditedPinnedRef.current = true;
      setPinnedAppIds(deduped);
      writeStorageValue(PINNED_APPS_STORAGE_KEY, JSON.stringify(deduped));
      patchUserPreferences({ pinned_apps: deduped });
      patchAppearancePreference({ pinned_apps: deduped });
    },
    [patchAppearancePreference, patchUserPreferences],
  );

  const handleTogglePinApp = useCallback(
    (pluginId: string) => {
      if (effectivePinnedIds.includes(pluginId)) {
        updatePinnedApps(effectivePinnedIds.filter((id) => id !== pluginId));
      } else {
        updatePinnedApps([...effectivePinnedIds, pluginId]);
      }
    },
    [effectivePinnedIds, updatePinnedApps],
  );

  const handleMovePinnedApp = useCallback(
    (pluginId: string, direction: -1 | 1) => {
      const idx = effectivePinnedIds.indexOf(pluginId);
      if (idx === -1) return;
      const targetIdx = idx + direction;
      if (targetIdx < 0 || targetIdx >= effectivePinnedIds.length) return;
      const next = [...effectivePinnedIds];
      const [moved] = next.splice(idx, 1);
      next.splice(targetIdx, 0, moved);
      updatePinnedApps(next);
    },
    [effectivePinnedIds, updatePinnedApps],
  );

  const visibleNavItems = useMemo(
    () =>
      WORKSPACE_NAV_ITEMS.filter(
        (item) =>
          canOpenBuiltin(builtinAccess, item.to) &&
          (item.id === "home" ||
            item.id === "apps" ||
            !hiddenCoreApps.includes(item.id)),
      ),
    [builtinAccess, hiddenCoreApps],
  );

  return (
    <>
      <TooltipProvider delayDuration={300}>
        <div
          data-radius={themeOptions?.radius ?? "standard"}
          data-font-stack={themeOptions?.font_stack ?? "system"}
          data-um-workspace=""
          className="um-shell flex h-dvh w-full flex-col md:flex-row overflow-hidden bg-background text-foreground"
        >
          <BrandAppearance brand={effectiveBrand} applyTitle={false} />

          <WorkspaceSidebar
            mode={sidebarMode}
            onToggleMode={handleToggleSidebarMode}
            brandName={brandName}
            logoUrl={logoUrl}
            pathname={location.pathname}
            navItems={visibleNavItems}
            unreadMailCount={unreadMailCount}
            openTasksCount={openTasksCount}
            hasOverdueTasks={hasOverdueTasks}
            onOpenCommandPalette={() => setCommandOpen(true)}
            isAdmin={isAdmin}
            visibleApps={visibleApps}
            pinnedApps={pinnedApps}
            onTogglePinApp={handleTogglePinApp}
            onMovePinnedApp={handleMovePinnedApp}
            userEmail={userEmail}
            userDisplayName={userDisplayName}
            onSignOut={() => void handleSignOut()}
            notificationBell={
              <NotificationBell scope={mailboxScope} enabled={queriesEnabled} />
            }
            userMenuOpen={userMenuOpen}
            onUserMenuOpenChange={setUserMenuOpen}
            colorModeLocked={colorModeLocked}
            onThemeMode={applyAndPersistThemeMode}
          />

          <WorkspaceMobileChrome
            brandName={brandName}
            logoUrl={logoUrl}
            pathname={location.pathname}
            navItems={visibleNavItems}
            unreadMailCount={unreadMailCount}
            openTasksCount={openTasksCount}
            hasOverdueTasks={hasOverdueTasks}
            onOpenCommandPalette={() => setCommandOpen(true)}
            isAdmin={isAdmin}
            pinnedApps={pinnedApps}
            userEmail={userEmail}
            userDisplayName={userDisplayName}
            onSignOut={() => void handleSignOut()}
            notificationBell={
              <NotificationBell scope={mailboxScope} enabled={queriesEnabled} />
            }
            menuAnchor={mobileMenuAnchor}
            onMenuAnchorChange={setMobileMenuAnchor}
            colorModeLocked={colorModeLocked}
            onThemeMode={applyAndPersistThemeMode}
          >
            <main
              ref={mainRef}
              className="flex min-w-0 min-h-0 flex-1 flex-col overflow-auto"
            >
              {pendingDnsDomain && (
                <div
                  role="status"
                  data-testid="workspace-dns-pending-banner"
                  className="shrink-0 border-b border-[var(--um-warning-border)] bg-[var(--um-warning-fill-soft)] px-4 py-2 text-xs text-[var(--um-warning-text)] flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--um-warning-text-strong)]" />
                    <span className="truncate">
                      {t("workspace.dns_pending_banner", {
                        domain:
                          pendingDnsDomain.display_fqdn ||
                          pendingDnsDomain.fqdn,
                        defaultValue:
                          "域名 {{domain}} 的 DNS 解析尚未完成，暂不可收发外部邮件。",
                      })}
                    </span>
                  </div>
                  <Link
                    to={`/console/domains/${pendingDnsDomain.id}`}
                    className="shrink-0 font-medium text-[var(--um-warning-text-deep)] underline underline-offset-2 transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] rounded-[var(--um-radius-sm)]"
                  >
                    {t("workspace.dns_pending_cta", {
                      defaultValue: "去完成 DNS 配置",
                    })}
                  </Link>
                </div>
              )}
              {canOpenBuiltin(builtinAccess, location.pathname) ? (
                <div
                  key={routeSectionKey}
                  className="ws-view-enter flex min-w-0 min-h-0 flex-1 flex-col"
                >
                  <Outlet />
                </div>
              ) : (
                <p
                  role="status"
                  className="p-6 text-sm text-[var(--um-ink-muted)]"
                >
                  {t("workspace.apps.access_unavailable")}
                </p>
              )}
            </main>
          </WorkspaceMobileChrome>
        </div>

        {/*
          Residual R2: the mail overlay lives in the shell, next to the routed
          outlet, so bridge-driven reads/composers open above the app iframe
          instead of navigating away and unmounting it.
        */}
        <MailOverlayProvider />

        <WebmailReminderToastHost
          enabled={queriesEnabled}
          onOpenCalendar={() => navigate("/workspace/calendar")}
        />

        <WorkspaceCommandPalette
          open={commandOpen}
          onOpenChange={setCommandOpen}
          apps={visibleApps}
          isAdmin={isAdmin}
        />
      </TooltipProvider>
    </>
  );
}

/**
 * Loads which builtin apps (tasks/notes) the mailbox may open and provides the
 * access context to everything inside the shell.
 *
 * Review N3: window-mode popouts used to render without this provider and fell
 * back to the permissive default, so actions for disabled apps stayed visible.
 * Both branches are wrapped now.
 */
function WorkspaceAccessProvider({ children }: { children: ReactNode }) {
  const auth = useOptionalAuth();
  const mailbox = (
    getMailboxAddress() ||
    auth?.user?.email ||
    ""
  ).toLowerCase();
  const builtinQuery = useQuery({
    queryKey: ["workspace", "builtin-apps", mailbox],
    queryFn: () =>
      mailboxRequest<{ apps: { id: string }[] }>(
        "/api/v1/mailbox/workspace/builtin-apps",
      ),
    enabled: Boolean(hasMailboxSession() || auth?.isAuthenticated),
    staleTime: 30_000,
    retry: 1,
  });
  const access = useMemo(() => {
    const apps = builtinQuery.isError ? [] : (builtinQuery.data?.apps ?? []);
    return {
      tasks: apps.some((app) => app.id === "tasks"),
      notes: apps.some((app) => app.id === "notes"),
    };
  }, [builtinQuery.data, builtinQuery.isError]);
  return (
    <BuiltinAccessContext.Provider value={access}>
      {children}
    </BuiltinAccessContext.Provider>
  );
}

/**
 * Window mode (decision Q3 A): a real browser window drops the shell chrome
 * (sidebar, mobile navigation, command palette) but keeps the theme root
 * anchors and the access context. The page itself fills the viewport.
 */
function WorkspacePopoutWindow() {
  useWorkspaceDocumentMarker();
  const workspace = useWorkspaceTheme();
  if (!workspace) {
    throw new Error("WorkspacePopoutWindow requires WorkspaceRuntimeProvider");
  }
  const radius = workspace.themeOptions?.radius ?? "standard";
  const fontStack = workspace.themeOptions?.font_stack ?? "system";
  return (
    <div
      data-radius={radius}
      data-font-stack={fontStack}
      data-um-workspace=""
      className="um-shell flex h-dvh w-full min-h-0 flex-col overflow-hidden bg-background text-foreground"
    >
      <Outlet />
    </div>
  );
}

/**
 * Decision Q3 A: only a `window=1` popout URL hides the shell. An in-app popout
 * keeps the sidebar, mobile navigation and command palette so the user can
 * navigate back instead of relying on `history.back()` alone.
 */
export function WorkspaceShell() {
  const { pathname, search } = useLocation();
  const windowMode =
    isWorkspacePopoutPath(pathname) && isWorkspacePopoutWindowMode(search);
  return (
    <WorkspaceRuntimeProvider>
      <WorkspaceAccessProvider>
        {windowMode ? <WorkspacePopoutWindow /> : <WorkspaceShellDefault />}
      </WorkspaceAccessProvider>
    </WorkspaceRuntimeProvider>
  );
}
