import { useConsoleTriggers } from "@/hooks/use-console-modal-focus";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/app/auth-context";
import { ConsoleProvider, useConsoleContext } from "@/app/console-context";
import { ApiRequestError, request } from "@/lib/api/client";
import { consoleQueryKeys } from "@/lib/query/keys";
import { cn } from "@/lib/utils";
import {
  BrandAppearance,
  usePublicBrand,
} from "@/components/brand/public-brand";
import { BrandTheme, ThemeInjector } from "@/components/brand/theme-injector";
import {
  CommandPalette,
  type CommandPaletteRouteItem,
  InlineAlert,
} from "@/components/console";
import { usePublicStatus } from "@/features/auth/public-status";
import { buildConsoleNav } from "./console/shell/nav-items";
import { ConsoleSidebar } from "./console/shell/sidebar";
import {
  ConsoleTopbar,
  type ConsoleHealthStatus,
} from "./console/shell/topbar";
import { useConsoleDocumentMarker } from "./use-console-document-marker";

const SIDEBAR_COLLAPSED_KEY = "urmail.console.sidebar_collapsed";

interface ConsoleLayoutProps {
  children?: ReactNode;
}

const APP_CENTER_TAB_PATHS = new Set([
  "/console/plugins",
  "/console/plugins/catalog",
  "/console/plugins/sources",
  "/console/plugins/governance",
  "/console/plugins/declarative",
]);

interface ConsoleThemeOverview {
  theme?: {
    theme?: BrandTheme;
    logo_url?: string | null;
    primary_color?: string | null;
  } | null;
  platform?: {
    quarantined?: boolean;
    workers_held?: boolean;
    db_ok?: boolean;
    agent?: {
      status?: "synced" | "pending" | "degraded" | "unknown";
      degraded?: boolean;
    };
  };
  assets?: {
    domains_attention?: number;
  };
  health?: {
    certificates?: {
      expiring_30d?: number;
      error_count?: number;
    };
  };
}

export function ConsoleLayout({ children }: ConsoleLayoutProps) {
  useConsoleTriggers();
  return (
    <ConsoleProvider>
      <ConsoleLayoutInner>{children}</ConsoleLayoutInner>
    </ConsoleProvider>
  );
}

function ConsoleLayoutInner({ children }: ConsoleLayoutProps) {
  useConsoleDocumentMarker();

  // Strip workspace/plugin theme stylesheet & skin attribute so extension CSS
  // never leaks into the admin console shell. This effect stays on the layout
  // owner: moving it into a child that unmounts (fullBleed / MFA redirect)
  // would skip or repeat the cleanup.
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.getElementById("urmail-theme-tokens")?.remove();
    document.documentElement.removeAttribute("data-urmail-skin");
    document
      .querySelectorAll(
        'link[data-urmail-ext-css="1"], link[data-urmail-theme-css="1"]',
      )
      .forEach((el) => el.remove());
  }, []);

  const location = useLocation();
  const publicStatus = usePublicStatus();
  const publicBrand = usePublicBrand();
  const { t } = useTranslation();
  const { hasAnyPermission, domainScope, allowedDomainIds } = useAuth();
  const {
    domains,
    selectedDomainId,
    setSelectedDomainId,
    entityLabel,
    fullBleed,
    pluginAttentionCount,
    pluginConsoleMenus,
  } = useConsoleContext();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTop = 0;
    }
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const {
    data: overviewData,
    error: overviewError,
    isStale: overviewStale,
    refetch: refreshOverview,
  } = useQuery({
    queryKey: consoleQueryKeys.overview,
    queryFn: ({ signal }) =>
      request<ConsoleThemeOverview>("/api/v1/console/overview", { signal }),
    staleTime: 60_000,
    refetchInterval: 45_000,
    retry: false,
  });

  const mfaRequiredForConsole =
    overviewError instanceof ApiRequestError &&
    overviewError.status === 403 &&
    overviewError.code === "MFA_REQUIRED_FOR_CONSOLE";

  const brand = overviewData?.theme ?? null;
  const brandLogo =
    brand?.logo_url && /^https?:\/\//.test(brand.logo_url)
      ? brand.logo_url
      : null;
  const brandTheme: BrandTheme | undefined = brand
    ? {
        ...(brand.theme ?? {}),
        ...(brand.primary_color ? { primary: brand.primary_color } : {}),
      }
    : undefined;

  const healthStatus: ConsoleHealthStatus = useMemo(() => {
    if (
      publicStatus.quarantined ||
      publicStatus.failure ||
      overviewData?.platform?.quarantined ||
      overviewData?.platform?.db_ok === false ||
      overviewData?.platform?.agent?.status === "degraded" ||
      overviewData?.platform?.agent?.degraded ||
      (overviewData?.health?.certificates?.error_count ?? 0) > 0
    ) {
      return "error";
    }
    if (
      publicStatus.workersHeld ||
      overviewData?.platform?.workers_held ||
      overviewData?.platform?.agent?.status === "pending" ||
      (overviewData?.health?.certificates?.expiring_30d ?? 0) > 0 ||
      (overviewData?.assets?.domains_attention ?? 0) > 0
    ) {
      return "degraded";
    }
    if (mfaRequiredForConsole) return "mfa";
    if (
      overviewError instanceof ApiRequestError &&
      [401, 403].includes(overviewError.status)
    )
      return "restricted";
    if (
      !publicStatus.complete ||
      publicStatus.error ||
      overviewError ||
      overviewStale ||
      overviewData?.platform?.db_ok !== true ||
      overviewData.platform.agent?.status !== "synced" ||
      typeof overviewData.platform.quarantined !== "boolean" ||
      typeof overviewData.platform.workers_held !== "boolean"
    )
      return "unknown";
    return "healthy";
  }, [
    overviewData,
    publicStatus,
    overviewError,
    overviewStale,
    mfaRequiredForConsole,
  ]);

  const navModel = useMemo(
    () =>
      buildConsoleNav({
        t,
        pluginConsoleMenus,
        pluginAttentionCount,
      }),
    [t, pluginConsoleMenus, pluginAttentionCount],
  );

  const navGroups = useMemo(
    () =>
      navModel.groups
        .map((group) => ({
          ...group,
          items: group.items.filter(
            (item) =>
              !item.permissions || hasAnyPermission(...item.permissions),
          ),
        }))
        .filter((group) => group.items.length > 0),
    [navModel.groups, hasAnyPermission],
  );

  const externalLinks = useMemo(
    () =>
      navModel.externalLinks.filter(
        (item) => !item.permissions || hasAnyPermission(...item.permissions),
      ),
    [navModel.externalLinks, hasAnyPermission],
  );

  const commandRoutes = useMemo<CommandPaletteRouteItem[]>(() => {
    const list: CommandPaletteRouteItem[] = [];
    const overviewGroupLabel = t("nav.group_overview", {
      defaultValue: "概览",
    });
    for (const group of navGroups) {
      const groupTitle = group.title || overviewGroupLabel;
      for (const item of group.items) {
        list.push({
          name: item.name,
          href: item.href,
          group: groupTitle,
          icon: item.icon,
        });
      }
    }
    for (const item of navModel.commandItems) {
      if (item.permissions && !hasAnyPermission(...item.permissions)) {
        continue;
      }
      list.push({
        name: item.name,
        href: item.href,
        group: item.group,
        icon: item.icon,
      });
    }
    for (const ext of externalLinks) {
      list.push({
        name: ext.name,
        href: ext.href,
        group: t("nav.group_external", { defaultValue: "工作区与监控" }),
        icon: ext.icon,
        external: true,
      });
    }
    return list;
  }, [navGroups, navModel.commandItems, externalLinks, hasAnyPermission, t]);

  const activeBreadcrumb = useMemo(() => {
    const path = location.pathname;
    if (path === "/console/account") {
      return {
        group: t("account_menu.label", { defaultValue: "账号" }),
        name: t("console.account.title", { defaultValue: "个人账号与安全" }),
        href: "/console/account",
        isDetail: false,
      };
    }

    // Check exact matches & unified tab paths first
    for (const group of navGroups) {
      for (const item of group.items) {
        if (
          path === item.href ||
          (item.id === "plugins" && APP_CENTER_TAB_PATHS.has(path)) ||
          item.activePrefixes?.some((prefix) => path === prefix)
        ) {
          return {
            group: group.title,
            name: item.name,
            href: item.href,
            isDetail: false,
          };
        }
      }
    }

    // Check prefix matches (detail pages like /console/domains/:id, /console/sites/:id, /console/plugins/:pluginId)
    for (const group of navGroups) {
      for (const item of group.items) {
        if (
          (item.matchPrefix && path.startsWith(`${item.href}/`)) ||
          item.activePrefixes?.some((prefix) => path.startsWith(`${prefix}/`))
        ) {
          return {
            group: group.title,
            name: item.name,
            href: item.href,
            isDetail: true,
          };
        }
      }
    }

    return {
      group: "",
      name: t("layout.dashboard", { defaultValue: "总览" }),
      href: "/console",
      isDetail: false,
    };
  }, [location.pathname, navGroups, t]);

  const isWideContainer = /^\/console\/sites\/[^/]+/.test(location.pathname);

  const sectionKey = useMemo(() => {
    const parts = location.pathname.split("/").filter(Boolean);
    return parts.slice(0, 2).join("/") || "console";
  }, [location.pathname]);

  if (mfaRequiredForConsole && location.pathname !== "/console/account") {
    return <Navigate to="/console/account?tab=mfa" replace />;
  }

  return (
    <div className="console-shell flex min-h-screen bg-[var(--console-canvas,var(--background))] text-foreground">
      <BrandAppearance brand={publicBrand} applyTheme={false} />
      <ThemeInjector theme={brandTheme} />

      {!fullBleed && (
        <ConsoleSidebar
          groups={navGroups}
          externalLinks={externalLinks}
          collapsed={collapsed}
          onToggleCollapsed={toggleCollapsed}
          location={location}
          brand={{
            name: publicBrand?.name ?? "urMail",
            logoUrl: brandLogo,
            mark: (publicBrand?.name ?? "U").slice(0, 1).toUpperCase(),
          }}
          mobileOpen={mobileNavOpen}
          onMobileOpenChange={setMobileNavOpen}
        />
      )}

      <div className="flex-1 flex flex-col min-w-0">
        {!fullBleed && (
          <ConsoleTopbar
            breadcrumb={activeBreadcrumb}
            entityLabel={entityLabel}
            healthStatus={healthStatus}
            onRetryHealth={() => {
              publicStatus.retry();
              void refreshOverview();
            }}
            domainScope={domainScope}
            allowedDomainCount={allowedDomainIds.length}
            domains={domains}
            selectedDomainId={selectedDomainId}
            onDomainChange={setSelectedDomainId}
            onOpenCommand={() => setCommandOpen(true)}
            onOpenMobileNav={() => setMobileNavOpen(true)}
          />
        )}

        {fullBleed ? (
          <main
            ref={mainRef}
            className="flex-1 min-h-0 flex flex-col overflow-hidden h-screen"
          >
            {(publicStatus.quarantined || mfaRequiredForConsole) && (
              <div className="shrink-0 px-5 sm:px-6 pt-4 space-y-3">
                {publicStatus.quarantined && (
                  <InlineAlert
                    variant="destructive"
                    message={t("restore.quarantine_banner")}
                  />
                )}
                {mfaRequiredForConsole && (
                  <InlineAlert
                    variant="warning"
                    message={t("console.mfa_required_banner", {
                      defaultValue:
                        "请先完成双因素认证 (MFA) 配置后，再访问管理控制台功能。",
                    })}
                  />
                )}
              </div>
            )}
            <div
              key={sectionKey}
              className="flex-1 min-h-0 flex flex-col overflow-hidden console-view-enter"
            >
              {children ?? <Outlet />}
            </div>
          </main>
        ) : (
          <main ref={mainRef} className="flex-1 overflow-y-auto">
            <div
              className={cn(
                "w-full mx-auto px-4 sm:px-6 py-5 sm:py-6",
                !isWideContainer && "max-w-[1320px]",
              )}
            >
              {publicStatus.quarantined && (
                <InlineAlert
                  variant="destructive"
                  className="mb-5"
                  message={t("restore.quarantine_banner")}
                />
              )}
              {mfaRequiredForConsole && (
                <InlineAlert
                  variant="warning"
                  className="mb-5"
                  message={t("console.mfa_required_banner", {
                    defaultValue:
                      "请先完成双因素认证 (MFA) 配置后，再访问管理控制台功能。",
                  })}
                />
              )}
              <div key={sectionKey} className="console-view-enter">
                {children ?? <Outlet />}
              </div>
            </div>
          </main>
        )}
      </div>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        routes={commandRoutes}
      />
    </div>
  );
}
