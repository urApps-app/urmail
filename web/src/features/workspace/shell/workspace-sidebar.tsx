import type { ReactNode } from "react";
import { Link, NavLink } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ChevronsUpDown,
  HelpCircle,
  Info,
  LogOut,
  Search,
  Settings,
} from "lucide-react";
import { workspacePrefetchHandlers } from "@/app/workspace-route-prefetch";
import { SidebarBrandHeader } from "@/components/sidebar-brand-header";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { NormalizedWorkspaceAppItem } from "@/features/workspace/apps/workspace-apps-model";
import type { ThemeMode } from "@/app/theme-provider";
import { cn } from "@/lib/utils";
import {
  vellumNavItem,
  vellumNavItemActive,
  wsPopoverContent,
} from "../components/vellum";
import type { SidebarMode } from "../workspace-storage";
import { formatBadgeCount, isNavItemActive, type NavItem } from "./nav-items";
import { PinnedAppsSection, userInitials } from "./pinned-apps";
import { ShellConsoleLink, ShellQuickControls } from "./shell-quick-controls";
import { routeWantsRail } from "./use-sidebar-mode";

export interface WorkspaceSidebarProps {
  mode: SidebarMode;
  onToggleMode: () => void;
  darkRail?: boolean;
  brandName: string;
  logoUrl?: string | null;
  pathname: string;
  navItems: NavItem[];
  unreadMailCount: number;
  openTasksCount: number;
  hasOverdueTasks: boolean;
  onOpenCommandPalette: () => void;
  isAdmin: boolean;
  visibleApps: NormalizedWorkspaceAppItem[];
  pinnedApps: NormalizedWorkspaceAppItem[];
  onTogglePinApp: (pluginId: string) => void;
  onMovePinnedApp: (pluginId: string, direction: -1 | 1) => void;
  userEmail: string;
  userDisplayName: string;
  onSignOut: () => void;
  notificationBell: ReactNode;
  userMenuOpen: boolean;
  onUserMenuOpenChange: (open: boolean) => void;
  colorModeLocked: boolean;
  onThemeMode: (mode: ThemeMode) => void;
}

export function WorkspaceSidebar({
  mode,
  onToggleMode,
  darkRail,
  brandName,
  logoUrl,
  pathname,
  navItems,
  unreadMailCount,
  openTasksCount,
  hasOverdueTasks,
  onOpenCommandPalette,
  isAdmin,
  visibleApps,
  pinnedApps,
  onTogglePinApp,
  onMovePinnedApp,
  userEmail,
  userDisplayName,
  onSignOut,
  notificationBell,
  userMenuOpen,
  onUserMenuOpenChange,
  colorModeLocked,
  onThemeMode,
}: WorkspaceSidebarProps) {
  const { t } = useTranslation();
  const isExpanded = mode === "expanded";
  const isMailDarkRail =
    darkRail ??
    (pathname === "/workspace/mail" || pathname.startsWith("/workspace/mail/"));
  const isSettingsActive = pathname.startsWith("/workspace/settings");
  // F16: on a forced-rail route an expansion is "this page only" — leaving the
  // route section collapses it again, so the control says so explicitly.
  const forcedRail = routeWantsRail(pathname);
  const temporaryExpansion = forcedRail && isExpanded;
  const expandLabel = forcedRail
    ? t("workspace.nav.expand_sidebar_temporary", {
        defaultValue: "Expand for this page only",
      })
    : t("workspace.nav.expand_sidebar", {
        defaultValue: "Expand sidebar",
      });

  return (
    <aside
      data-testid="workspace-app-rail"
      data-sidebar-mode={mode}
      data-sidebar-rail-forced={forcedRail ? "true" : "false"}
      data-mail-dark-rail={isMailDarkRail ? "true" : undefined}
      className={[
        "hidden md:flex shrink-0 border-r border-[var(--um-border)] bg-[var(--um-sidebar)] flex-col justify-between pt-3.5 pb-3 overflow-y-auto overflow-x-hidden select-none z-40 transition-[width] duration-[220ms] ease-[var(--ws-ease-out,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none",
        isExpanded
          ? "w-[var(--ws-sidebar-expanded)] items-stretch px-2.5"
          : "w-[var(--ws-rail-width)] items-center px-1",
      ].join(" ")}
    >
      <div
        className={[
          "flex flex-col w-full",
          isExpanded ? "items-stretch gap-0.5" : "items-center gap-1",
        ].join(" ")}
      >
        <div className={isExpanded ? "mb-2 w-full" : "mb-1.5 w-full"}>
          <SidebarBrandHeader
            variant="vellum"
            to="/workspace"
            brandName={brandName}
            logoUrl={logoUrl}
            collapsed={!isExpanded}
            onToggleCollapse={onToggleMode}
            collapseLabel={t("workspace.nav.collapse_sidebar", {
              defaultValue: "Collapse sidebar",
            })}
            expandLabel={expandLabel}
            toggleTestId="workspace-sidebar-toggle"
          />
        </div>

        {isExpanded ? (
          <div className="mb-2.5 flex items-center gap-1">
            <button
              type="button"
              data-testid="workspace-command-trigger"
              onClick={onOpenCommandPalette}
              aria-label={t("workspace.command.trigger_label", {
                defaultValue: "Search workspace (⌘K)",
              })}
              className="flex h-8 min-w-0 flex-1 items-center justify-between gap-2 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-2.5 text-[12.5px] text-[var(--um-ink-muted)] transition-colors ws-press hover:border-[var(--um-border-strong)] hover:text-[var(--um-ink-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Search className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {t("workspace.command.open", {
                    defaultValue: "Quick search",
                  })}
                </span>
              </span>
              <kbd className="shrink-0 font-sans text-[11px] tabular-nums text-[var(--um-ink-muted)]">
                ⌘K
              </kbd>
            </button>
            <div
              data-testid="workspace-sidebar-notifications"
              className="shrink-0"
            >
              {notificationBell}
            </div>
          </div>
        ) : (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-testid="workspace-command-trigger"
                  onClick={onOpenCommandPalette}
                  aria-label={t("workspace.command.trigger_label", {
                    defaultValue: "Search workspace (⌘K)",
                  })}
                  className="mb-1 flex h-8 w-full items-center justify-center gap-0.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-1 text-[10.5px] font-medium text-[var(--um-ink-muted)] transition-colors ws-press hover:border-[var(--um-border-strong)] hover:text-[var(--um-ink-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                >
                  <Search className="h-3 w-3 shrink-0" />
                  <span>⌘K</span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                {t("workspace.command.trigger_label", {
                  defaultValue: "Search workspace (⌘K)",
                })}
              </TooltipContent>
            </Tooltip>
            <div
              data-testid="workspace-sidebar-notifications"
              className="mb-1 flex justify-center"
            >
              {notificationBell}
            </div>
          </>
        )}

        {navItems.map((item) => {
          const Icon = item.icon;
          const label = t(item.labelKey);
          const isItemActive = isNavItemActive(item, pathname);
          const showMailBadge = item.id === "mail" && unreadMailCount > 0;
          const showTasksBadge = item.id === "tasks" && openTasksCount > 0;

          if (isExpanded) {
            return (
              <NavLink
                key={item.id}
                to={item.to}
                {...workspacePrefetchHandlers(item.to)}
                data-testid={`workspace-nav-${item.id}`}
                aria-label={label}
                className={() =>
                  cn(
                    vellumNavItem,
                    "gap-2.5 py-[7px] ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
                    isItemActive && vellumNavItemActive,
                  )
                }
              >
                <span className="flex min-w-0 flex-1 items-center gap-2.5">
                  <Icon className="h-[15px] w-[15px] shrink-0" />
                  <span className="truncate">{label}</span>
                </span>
                {showMailBadge && (
                  <span
                    data-testid="workspace-nav-mail-badge"
                    className="text-[11.5px] font-medium leading-none text-[var(--um-ink-muted)] tabular-nums"
                  >
                    {formatBadgeCount(unreadMailCount)}
                  </span>
                )}
                {showTasksBadge && (
                  <span
                    data-testid="workspace-nav-tasks-badge"
                    className={cn(
                      "text-[11.5px] font-medium leading-none tabular-nums",
                      hasOverdueTasks
                        ? "rounded-full bg-[var(--um-warning-fill)] px-1.5 py-0.5 text-[var(--um-warning-text)]"
                        : "text-[var(--um-ink-muted)]",
                    )}
                  >
                    {formatBadgeCount(openTasksCount)}
                  </span>
                )}
              </NavLink>
            );
          }

          return (
            <Tooltip key={item.id}>
              <TooltipTrigger asChild>
                <NavLink
                  to={item.to}
                  {...workspacePrefetchHandlers(item.to)}
                  data-testid={`workspace-nav-${item.id}`}
                  aria-label={label}
                  className={[
                    "relative flex w-full flex-col items-center justify-center gap-0.5 rounded-[var(--um-radius-md)] px-0.5 py-1.5 text-[10.5px] leading-tight transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
                    isItemActive
                      ? vellumNavItemActive
                      : "font-medium text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]",
                  ].join(" ")}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="max-w-full truncate text-center">
                    {label}
                  </span>
                  {showMailBadge && (
                    <span
                      data-testid="workspace-nav-mail-badge"
                      className="absolute right-0.5 top-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full border border-[var(--um-border-strong)] bg-[var(--um-surface)] px-1 text-[10px] font-semibold leading-none text-[var(--um-ink-emphasis)] tabular-nums"
                    >
                      {formatBadgeCount(unreadMailCount)}
                    </span>
                  )}
                  {showTasksBadge && (
                    <span
                      data-testid="workspace-nav-tasks-badge"
                      className={[
                        "absolute right-0.5 top-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full border px-1 text-[10px] font-semibold leading-none tabular-nums",
                        hasOverdueTasks
                          ? "border-[var(--um-warning-border)] bg-[var(--um-warning-fill)] text-[var(--um-warning-text)]"
                          : "border-[var(--um-border)] bg-[var(--um-surface-muted)] text-[var(--um-ink-secondary)]",
                      ].join(" ")}
                    >
                      {formatBadgeCount(openTasksCount)}
                    </span>
                  )}
                </NavLink>
              </TooltipTrigger>
              <TooltipContent side="right">{label}</TooltipContent>
            </Tooltip>
          );
        })}

        {isExpanded ? (
          <NavLink
            to="/workspace/settings"
            {...workspacePrefetchHandlers("/workspace/settings")}
            data-testid="workspace-nav-settings"
            aria-label={t("workspace.nav.settings")}
            className={() =>
              cn(
                vellumNavItem,
                "gap-2.5 py-[7px] ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
                isSettingsActive && vellumNavItemActive,
              )
            }
          >
            <span className="flex min-w-0 flex-1 items-center gap-2.5">
              <Settings className="h-[15px] w-[15px] shrink-0" />
              <span className="truncate">{t("workspace.nav.settings")}</span>
            </span>
          </NavLink>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Link
                to="/workspace/settings"
                {...workspacePrefetchHandlers("/workspace/settings")}
                data-testid="workspace-nav-settings"
                aria-label={t("workspace.nav.settings")}
                className={[
                  "relative flex w-full flex-col items-center justify-center gap-0.5 rounded-[var(--um-radius-md)] px-0.5 py-1.5 text-[10.5px] leading-tight transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
                  isSettingsActive
                    ? vellumNavItemActive
                    : "font-medium text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]",
                ].join(" ")}
              >
                <Settings className="h-4 w-4 shrink-0" />
                <span className="max-w-full truncate text-center">
                  {t("workspace.nav.settings")}
                </span>
              </Link>
            </TooltipTrigger>
            <TooltipContent side="right">
              {t("workspace.nav.settings")}
            </TooltipContent>
          </Tooltip>
        )}

        <PinnedAppsSection
          expanded={isExpanded}
          pathname={pathname}
          visibleApps={visibleApps}
          pinnedApps={pinnedApps}
          onTogglePinApp={onTogglePinApp}
          onMovePinnedApp={onMovePinnedApp}
        />
      </div>

      <div className="mt-3 flex w-full flex-col gap-2">
        {temporaryExpansion && (
          <div
            data-testid="workspace-sidebar-temporary-hint"
            className="flex items-start gap-1.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-2 py-1.5 text-[11.5px] leading-snug text-[var(--um-ink-muted)]"
          >
            <Info className="mt-[2px] h-3 w-3 shrink-0" aria-hidden="true" />
            <span>
              {t("workspace.nav.temporary_expand_hint", {
                defaultValue:
                  "Expanded for this page only — leaving it restores the rail.",
              })}
            </span>
          </div>
        )}

        <div
          data-testid="workspace-sidebar-footer"
          className={[
            "flex w-full flex-col border-t border-[var(--um-border)] pt-3 pb-1",
            isExpanded ? "items-stretch gap-2" : "items-center gap-1 px-0.5",
          ].join(" ")}
        >
          <ShellQuickControls
            variant={isExpanded ? "expanded" : "rail"}
            colorModeLocked={colorModeLocked}
            onThemeMode={onThemeMode}
          />

          {isAdmin && (
            <ShellConsoleLink variant={isExpanded ? "expanded" : "rail"} />
          )}

          <div className={isExpanded ? "w-full" : "flex justify-center"}>
            <DropdownMenu
              open={userMenuOpen}
              onOpenChange={onUserMenuOpenChange}
            >
              {isExpanded ? (
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    data-testid="workspace-user-menu-btn"
                    aria-label={userEmail || t("workspace.nav.account_menu")}
                    title={userEmail || t("workspace.nav.account_menu")}
                    className="flex w-full items-center gap-2 rounded-[var(--um-radius-md)] px-1.5 py-1 text-left transition-colors ws-press hover:bg-[var(--um-row-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                  >
                    <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-[var(--um-ink)] text-xs font-semibold text-[var(--um-ground)]">
                      {userInitials(userEmail, userDisplayName)}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[13px] font-semibold leading-tight text-[var(--um-ink)]">
                        {userDisplayName ||
                          userEmail ||
                          t("workspace.nav.account_menu")}
                      </span>
                      {userDisplayName &&
                        userEmail &&
                        userDisplayName !== userEmail && (
                          <span
                            data-testid="workspace-user-subtitle"
                            className="truncate text-[11.5px] leading-tight text-[var(--um-ink-muted)]"
                          >
                            {userEmail}
                          </span>
                        )}
                    </span>
                    <ChevronsUpDown
                      className="h-3.5 w-3.5 shrink-0 text-[var(--um-ink-muted)]"
                      aria-hidden="true"
                    />
                  </button>
                </DropdownMenuTrigger>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        data-testid="workspace-user-menu-btn"
                        aria-label={
                          userEmail || t("workspace.nav.account_menu")
                        }
                        title={userEmail || t("workspace.nav.account_menu")}
                        className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--um-ink)] text-xs font-semibold text-[var(--um-ground)] transition-opacity ws-press hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                      >
                        {userInitials(userEmail, userDisplayName)}
                      </button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="right">
                    {userDisplayName ||
                      userEmail ||
                      t("workspace.nav.account_menu")}
                  </TooltipContent>
                </Tooltip>
              )}
              <DropdownMenuContent
                side="top"
                align="start"
                sideOffset={6}
                data-testid="workspace-user-menu"
                className={cn(wsPopoverContent, "w-[220px]")}
              >
                <DropdownMenuItem asChild>
                  <Link
                    to="/guides/clients"
                    data-testid="workspace-user-help"
                    className="flex w-full items-center gap-2 text-xs text-[var(--um-ink)]"
                  >
                    <HelpCircle className="h-3.5 w-3.5 text-[var(--um-ink-muted)]" />
                    <span>{t("workspace.nav.help")}</span>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  data-testid="workspace-sign-out"
                  onSelect={() => void onSignOut()}
                  className="flex w-full items-center gap-2 text-xs text-[var(--um-danger-text)] focus:bg-[var(--um-danger-fill-soft)] focus:text-[var(--um-danger-text)]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{t("workspace.nav.sign_out")}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
    </aside>
  );
}
