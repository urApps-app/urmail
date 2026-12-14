import {
  useEffect,
  useRef,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { Link, NavLink } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Blocks,
  HelpCircle,
  LogOut,
  Menu,
  MoreHorizontal,
  Search,
  Settings,
} from "lucide-react";
import { workspacePrefetchHandlers } from "@/app/workspace-route-prefetch";
import type { NormalizedWorkspaceAppItem } from "@/features/workspace/apps/workspace-apps-model";
import type { ThemeMode } from "@/app/theme-provider";
import { vellumNavItemActive } from "../components/vellum";
import { formatBadgeCount, isNavItemActive, type NavItem } from "./nav-items";
import { getAppLabel, PinnedAppIcon, userInitials } from "./pinned-apps";
import { ShellConsoleLink, ShellQuickControls } from "./shell-quick-controls";

export type MobileMenuAnchor = "header" | "more" | null;

export function WorkspaceMobileChrome({
  children,
  brandName,
  logoUrl,
  pathname,
  navItems,
  unreadMailCount,
  openTasksCount,
  hasOverdueTasks,
  onOpenCommandPalette,
  isAdmin,
  pinnedApps,
  userEmail,
  userDisplayName,
  onSignOut,
  notificationBell,
  menuAnchor,
  onMenuAnchorChange,
  colorModeLocked,
  onThemeMode,
}: {
  children: ReactNode;
  brandName: string;
  logoUrl?: string | null;
  pathname: string;
  navItems: NavItem[];
  unreadMailCount: number;
  openTasksCount: number;
  hasOverdueTasks: boolean;
  onOpenCommandPalette: () => void;
  isAdmin: boolean;
  pinnedApps: NormalizedWorkspaceAppItem[];
  userEmail: string;
  userDisplayName: string;
  onSignOut: () => void;
  notificationBell: ReactNode;
  menuAnchor: MobileMenuAnchor;
  onMenuAnchorChange: Dispatch<SetStateAction<MobileMenuAnchor>>;
  colorModeLocked: boolean;
  onThemeMode: (mode: ThemeMode) => void;
}) {
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const mobileMenuBtnRef = useRef<HTMLButtonElement>(null);
  const mobileHeaderMenuBtnRef = useRef<HTMLButtonElement>(null);
  const menuOpen = menuAnchor !== null;
  const isMobileMoreActive =
    pathname.startsWith("/workspace/contacts") ||
    pathname.startsWith("/workspace/directory") ||
    pathname.startsWith("/workspace/apps") ||
    pathname.startsWith("/workspace/mcp-confirmations") ||
    pathname.startsWith("/workspace/trash") ||
    pathname.startsWith("/workspace/notifications") ||
    pathname.startsWith("/workspace/settings");

  useEffect(() => {
    if (!menuAnchor) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !mobileMenuRef.current?.contains(target) &&
        !mobileMenuBtnRef.current?.contains(target) &&
        !mobileHeaderMenuBtnRef.current?.contains(target)
      ) {
        onMenuAnchorChange(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const prevAnchor = menuAnchor;
        onMenuAnchorChange(null);
        if (prevAnchor === "header") {
          mobileHeaderMenuBtnRef.current?.focus();
        } else {
          mobileMenuBtnRef.current?.focus();
        }
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuAnchor, onMenuAnchorChange]);

  return (
    <>
      <MobileHeader
        brandName={brandName}
        logoUrl={logoUrl}
        menuOpen={menuOpen}
        menuButtonRef={mobileHeaderMenuBtnRef}
        onToggleMenu={() =>
          onMenuAnchorChange((prev) => (prev === "header" ? null : "header"))
        }
        notificationBell={notificationBell}
      />
      {children}
      <MobileBottomBar
        navItems={navItems}
        pathname={pathname}
        unreadMailCount={unreadMailCount}
        openTasksCount={openTasksCount}
        hasOverdueTasks={hasOverdueTasks}
        menuOpen={menuOpen}
        moreActive={isMobileMoreActive}
        menuButtonRef={mobileMenuBtnRef}
        onToggleMore={() =>
          onMenuAnchorChange((prev) => (prev === "more" ? null : "more"))
        }
      />
      {menuOpen && (
        <MobileSheet
          menuRef={mobileMenuRef}
          menuAnchor={menuAnchor}
          navItems={navItems}
          isAdmin={isAdmin}
          pinnedApps={pinnedApps}
          userEmail={userEmail}
          userDisplayName={userDisplayName}
          onClose={() => onMenuAnchorChange(null)}
          onOpenCommandPalette={onOpenCommandPalette}
          onSignOut={onSignOut}
          colorModeLocked={colorModeLocked}
          onThemeMode={onThemeMode}
        />
      )}
    </>
  );
}

export function MobileHeader({
  brandName,
  logoUrl,
  menuOpen,
  menuButtonRef,
  onToggleMenu,
  notificationBell,
}: {
  brandName: string;
  logoUrl?: string | null;
  menuOpen: boolean;
  menuButtonRef: RefObject<HTMLButtonElement | null>;
  onToggleMenu: () => void;
  notificationBell: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <header
      data-testid="workspace-mobile-header"
      className="md:hidden flex h-[var(--ws-mobile-header-height)] shrink-0 items-center justify-between gap-2 border-b border-[var(--um-border)] bg-[var(--um-sidebar)] px-1.5 select-none z-40"
    >
      <div className="flex min-w-0 items-center gap-1">
        <button
          ref={menuButtonRef}
          type="button"
          data-testid="workspace-mobile-header-menu-btn"
          onClick={onToggleMenu}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          aria-label={t("workspace.nav.account_menu")}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--um-radius-md)] text-[var(--um-ink-secondary)] transition-colors ws-press hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
        >
          <Menu className="h-5 w-5" aria-hidden="true" />
        </button>
        <div className="flex min-w-0 items-center gap-2">
          {logoUrl ? (
            <img
              src={logoUrl}
              alt={brandName}
              className="h-6 max-w-[104px] shrink-0 object-contain"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--um-radius-md)] bg-[var(--um-ink)] text-[11px] font-bold text-[var(--um-ground)]"
            >
              {brandName.charAt(0).toUpperCase()}
            </span>
          )}
          <span className="truncate text-[15px] font-semibold tracking-[-0.02em] text-[var(--um-ink-emphasis)]">
            {brandName}
          </span>
        </div>
      </div>
      <div
        data-testid="workspace-mobile-notifications"
        className="flex h-11 w-11 shrink-0 items-center justify-center"
      >
        {notificationBell}
      </div>
    </header>
  );
}

export function MobileBottomBar({
  navItems,
  pathname,
  unreadMailCount,
  openTasksCount,
  hasOverdueTasks,
  menuOpen,
  moreActive,
  menuButtonRef,
  onToggleMore,
}: {
  navItems: NavItem[];
  pathname: string;
  unreadMailCount: number;
  openTasksCount: number;
  hasOverdueTasks: boolean;
  menuOpen: boolean;
  moreActive: boolean;
  menuButtonRef: RefObject<HTMLButtonElement | null>;
  onToggleMore: () => void;
}) {
  const { t } = useTranslation();
  return (
    <nav
      data-testid="workspace-mobile-bar"
      aria-label={t("workspace.nav.mobile_nav", "Workspace navigation")}
      className="md:hidden relative shrink-0 border-t border-[var(--um-border)] bg-[var(--um-sidebar)] flex items-center justify-around px-1 pt-1 min-h-[var(--ws-mobile-bottom-height)] pb-[env(safe-area-inset-bottom)] select-none z-40"
    >
      {navItems.slice(0, 5).map((item) => {
        const Icon = item.icon;
        const label = t(item.labelKey);
        const isItemActive = isNavItemActive(item, pathname);
        const showMailBadge = item.id === "mail" && unreadMailCount > 0;
        const showTasksBadge = item.id === "tasks" && openTasksCount > 0;
        return (
          <NavLink
            key={item.id}
            to={item.to}
            {...workspacePrefetchHandlers(item.to)}
            data-testid={`workspace-mobile-nav-${item.id}`}
            aria-label={label}
            className={() =>
              [
                "relative flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[var(--um-radius-md)] px-1 py-1 text-[10.5px] leading-tight transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
                isItemActive
                  ? vellumNavItemActive
                  : "font-medium text-[var(--um-ink-muted)] hover:text-[var(--um-ink)]",
              ].join(" ")
            }
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span className="truncate max-w-full">{label}</span>
            {showMailBadge && (
              <span
                data-testid="workspace-mobile-nav-mail-badge"
                className="absolute right-1.5 top-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--um-ink)] px-1 text-[10px] font-semibold leading-none text-[var(--um-ground)] tabular-nums"
              >
                {formatBadgeCount(unreadMailCount)}
              </span>
            )}
            {showTasksBadge && (
              <span
                data-testid="workspace-mobile-nav-tasks-badge"
                className={[
                  "absolute right-1.5 top-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums",
                  hasOverdueTasks
                    ? "bg-[var(--um-warning-fill)] text-[var(--um-warning-text)]"
                    : "bg-[var(--um-surface-muted)] text-[var(--um-ink-secondary)]",
                ].join(" ")}
              >
                {formatBadgeCount(openTasksCount)}
              </span>
            )}
          </NavLink>
        );
      })}

      <div className="flex flex-1 justify-center">
        <button
          ref={menuButtonRef}
          type="button"
          data-testid="workspace-mobile-more-btn"
          onClick={onToggleMore}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          aria-label={t("workspace.nav.account_menu")}
          className={[
            "flex min-h-11 w-full flex-col items-center justify-center gap-0.5 rounded-[var(--um-radius-md)] px-2 py-1 text-[10.5px] leading-tight transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
            moreActive
              ? vellumNavItemActive
              : "font-medium text-[var(--um-ink-muted)] hover:text-[var(--um-ink)]",
          ].join(" ")}
        >
          <MoreHorizontal className="h-4 w-4 shrink-0" />
          <span className="truncate">{t("workspace.nav.more", "More")}</span>
        </button>
      </div>
    </nav>
  );
}

export function MobileSheet({
  menuRef,
  menuAnchor,
  navItems,
  isAdmin,
  pinnedApps,
  userEmail,
  userDisplayName,
  onClose,
  onOpenCommandPalette,
  onSignOut,
  colorModeLocked,
  onThemeMode,
}: {
  menuRef: RefObject<HTMLDivElement | null>;
  menuAnchor: MobileMenuAnchor;
  navItems: NavItem[];
  isAdmin: boolean;
  pinnedApps: NormalizedWorkspaceAppItem[];
  userEmail: string;
  userDisplayName: string;
  onClose: () => void;
  onOpenCommandPalette: () => void;
  onSignOut: () => void;
  colorModeLocked: boolean;
  onThemeMode: (mode: ThemeMode) => void;
}) {
  const { t, i18n } = useTranslation();
  const overflowItems = navItems.slice(5);
  return (
    <>
      <div
        data-testid="workspace-mobile-sheet-backdrop"
        aria-hidden="true"
        onClick={onClose}
        className="md:hidden fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] animate-in fade-in duration-200 motion-reduce:animate-none"
      />
      <div
        ref={menuRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("workspace.nav.account_menu")}
        data-testid="workspace-mobile-menu"
        data-anchor={menuAnchor}
        className="md:hidden fixed inset-x-0 bottom-0 z-50 rounded-t-2xl border-t border-[var(--um-border)] bg-[var(--um-surface)] shadow-[var(--ws-elev-modal)] max-h-[82dvh] overflow-y-auto pb-[max(1rem,env(safe-area-inset-bottom))] ws-sheet-up"
      >
        <div
          className="mx-auto mt-2.5 mb-1.5 h-1 w-9 rounded-full bg-[var(--um-border-strong)]"
          aria-hidden="true"
        />

        <div className="space-y-3 px-4 pt-1 pb-2">
          <div className="flex items-center justify-between gap-3 rounded-[var(--um-radius-lg)] border border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--um-ink)] text-xs font-semibold text-[var(--um-ground)]">
                {userInitials(userEmail, userDisplayName)}
              </span>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold leading-tight text-[var(--um-ink-emphasis)]">
                  {userDisplayName ||
                    userEmail ||
                    t("workspace.nav.account_menu")}
                </div>
                {userDisplayName &&
                  userEmail &&
                  userDisplayName !== userEmail && (
                    <div className="truncate text-xs leading-tight text-[var(--um-ink-muted)]">
                      {userEmail}
                    </div>
                  )}
              </div>
            </div>
            <button
              type="button"
              data-testid="workspace-mobile-sign-out"
              onClick={() => {
                onClose();
                void onSignOut();
              }}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-[var(--um-radius-md)] px-2.5 text-xs font-medium text-[var(--um-danger-text)] hover:bg-[var(--um-danger-fill-soft)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("workspace.nav.sign_out")}</span>
            </button>
          </div>

          <button
            type="button"
            data-testid="workspace-mobile-command-trigger"
            onClick={() => {
              onClose();
              onOpenCommandPalette();
            }}
            className="flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-3 text-[13px] text-[var(--um-ink-muted)] hover:border-[var(--um-border-strong)] hover:text-[var(--um-ink-secondary)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
          >
            <span className="flex items-center gap-2">
              <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {t("workspace.command.open", {
                  defaultValue: "Quick search",
                })}
              </span>
            </span>
            <kbd className="font-sans text-[11px] tabular-nums text-[var(--um-ink-muted)]">
              ⌘K
            </kbd>
          </button>

          <div
            data-testid="workspace-mobile-nav-grid"
            className="grid grid-cols-2 gap-2"
          >
            {overflowItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.id}
                  to={item.to}
                  {...workspacePrefetchHandlers(item.to)}
                  onClick={onClose}
                  className="flex min-h-11 items-center gap-2.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-3 py-2 text-xs font-medium text-[var(--um-ink)] hover:bg-[var(--um-row-hover)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                >
                  <Icon
                    className="h-4 w-4 shrink-0 text-[var(--um-ink-muted)]"
                    aria-hidden="true"
                  />
                  <span className="truncate">{t(item.labelKey)}</span>
                </Link>
              );
            })}
            {navItems.some((item) => item.id === "apps") &&
              !overflowItems.some((item) => item.id === "apps") && (
                <Link
                  to="/workspace/apps"
                  {...workspacePrefetchHandlers("/workspace/apps")}
                  onClick={onClose}
                  className="flex min-h-11 items-center gap-2.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-3 py-2 text-xs font-medium text-[var(--um-ink)] hover:bg-[var(--um-row-hover)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                >
                  <Blocks
                    className="h-4 w-4 shrink-0 text-[var(--um-ink-muted)]"
                    aria-hidden="true"
                  />
                  <span className="truncate">{t("workspace.nav.apps")}</span>
                </Link>
              )}
            <Link
              to="/workspace/settings"
              {...workspacePrefetchHandlers("/workspace/settings")}
              onClick={onClose}
              className="flex min-h-11 items-center gap-2.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-3 py-2 text-xs font-medium text-[var(--um-ink)] hover:bg-[var(--um-row-hover)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
            >
              <Settings
                className="h-4 w-4 shrink-0 text-[var(--um-ink-muted)]"
                aria-hidden="true"
              />
              <span className="truncate">{t("workspace.nav.settings")}</span>
            </Link>
            {isAdmin && (
              <ShellConsoleLink variant="sheet" onBeforeNavigate={onClose} />
            )}
            <Link
              to="/guides/clients"
              data-testid="workspace-mobile-help"
              onClick={onClose}
              className="flex min-h-11 items-center gap-2.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-3 py-2 text-xs font-medium text-[var(--um-ink)] hover:bg-[var(--um-row-hover)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
            >
              <HelpCircle
                className="h-4 w-4 shrink-0 text-[var(--um-ink-muted)]"
                aria-hidden="true"
              />
              <span className="truncate">{t("workspace.nav.help")}</span>
            </Link>
          </div>

          {pinnedApps.length > 0 && (
            <div
              data-testid="workspace-mobile-apps-section"
              className="space-y-2 pt-2 border-t border-[var(--um-border)]"
            >
              <div className="px-0.5 text-[11.5px] font-medium tracking-[0.02em] text-[var(--um-ink-muted)]">
                {t("workspace.nav.pinned_apps", {
                  defaultValue: "Pinned Apps",
                })}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {pinnedApps.map((app) => (
                  <Link
                    key={app.plugin_id}
                    data-testid={`workspace-mobile-pinned-app-${app.plugin_id}`}
                    to={`/workspace/apps/${encodeURIComponent(app.plugin_id)}`}
                    onClick={onClose}
                    className="flex min-h-11 items-center gap-2.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-3 py-2 text-xs font-medium text-[var(--um-ink)] hover:bg-[var(--um-row-hover)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                  >
                    <PinnedAppIcon
                      app={app}
                      className="h-4 w-4 shrink-0 text-[var(--um-ink-muted)]"
                    />
                    <span className="truncate">
                      {getAppLabel(app, t, i18n)}
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          )}

          <ShellQuickControls
            variant="mobile"
            colorModeLocked={colorModeLocked}
            onThemeMode={onThemeMode}
          />
        </div>
      </div>
    </>
  );
}
