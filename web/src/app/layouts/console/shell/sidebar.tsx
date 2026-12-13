import type { Location } from "react-router-dom";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import { prefetchWorkspaceShell } from "@/app/surface-prefetch";
import { SidebarBrandHeader } from "@/components/sidebar-brand-header";
import { cn } from "@/lib/utils";
import { AccountMenu } from "@/components/account-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type {
  ConsoleExternalLink,
  ConsoleNavGroup,
  ConsoleNavItem,
} from "./nav-items";

export interface ConsoleSidebarBrand {
  name: string;
  logoUrl: string | null;
  /** First letter shown when no logo is set. */
  mark: string;
}

interface ConsoleSidebarProps {
  groups: ConsoleNavGroup[];
  externalLinks: ConsoleExternalLink[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
  location: Pick<Location, "pathname">;
  brand: ConsoleSidebarBrand;
  mobileOpen: boolean;
  onMobileOpenChange: (open: boolean) => void;
}

export function ConsoleSidebar({
  groups,
  externalLinks,
  collapsed,
  onToggleCollapsed,
  location,
  brand,
  mobileOpen,
  onMobileOpenChange,
}: ConsoleSidebarProps) {
  return (
    <>
      <Sheet open={mobileOpen} onOpenChange={onMobileOpenChange}>
        <SheetContent
          side="left"
          className="p-0 flex flex-col w-64 bg-[var(--console-sidebar,var(--card))]"
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{brand.name}</SheetTitle>
          </SheetHeader>
          <div className="flex flex-col min-h-0 flex-1">
            <ConsoleSidebarBody
              groups={groups}
              externalLinks={externalLinks}
              collapsed={false}
              onToggleCollapsed={onToggleCollapsed}
              location={location}
              brand={brand}
              showCollapseButton={false}
              onNavigate={() => onMobileOpenChange(false)}
            />
          </div>
        </SheetContent>
      </Sheet>

      <aside
        className={cn(
          "hidden md:flex flex-col shrink-0 h-screen sticky top-0 border-r border-[var(--console-sidebar-border,var(--border))] bg-[var(--console-sidebar,var(--card))] transition-[width] duration-150",
          collapsed ? "w-14" : "w-56",
        )}
      >
        <ConsoleSidebarBody
          groups={groups}
          externalLinks={externalLinks}
          collapsed={collapsed}
          onToggleCollapsed={onToggleCollapsed}
          location={location}
          brand={brand}
          showCollapseButton
        />
      </aside>
    </>
  );
}

function ConsoleSidebarBody({
  groups,
  externalLinks,
  collapsed,
  onToggleCollapsed,
  location,
  brand,
  showCollapseButton,
  onNavigate,
}: {
  groups: ConsoleNavGroup[];
  externalLinks: ConsoleExternalLink[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
  location: Pick<Location, "pathname">;
  brand: ConsoleSidebarBrand;
  showCollapseButton: boolean;
  onNavigate?: () => void;
}) {
  const { t } = useTranslation();

  const isNavActive = (item: ConsoleNavItem) => {
    if (item.activePrefixes && item.activePrefixes.length > 0) {
      return item.activePrefixes.some(
        (prefix) =>
          location.pathname === prefix ||
          location.pathname.startsWith(`${prefix}/`),
      );
    }
    return item.matchPrefix
      ? location.pathname === item.href ||
          location.pathname.startsWith(`${item.href}/`)
      : location.pathname === item.href;
  };

  return (
    <>
      <div className="border-b border-[var(--console-sidebar-border,var(--border))] shrink-0">
        <SidebarBrandHeader
          variant="vellum"
          to="/console"
          brandName={brand.name}
          subtitle={t("layout.admin_console", { defaultValue: "管理控制台" })}
          logoUrl={brand.logoUrl}
          brandBadgeContent={brand.mark}
          brandBadgeClassName="h-6 w-6"
          brandBadgeStyle={{
            backgroundColor: "var(--console-brand-accent, var(--primary))",
            color:
              "var(--console-brand-accent-foreground, var(--primary-foreground))",
          }}
          collapsed={collapsed}
          showCollapseButton={showCollapseButton}
          onToggleCollapse={onToggleCollapsed}
          collapseLabel={t("console.sidebar.collapse", {
            defaultValue: "收起侧栏",
          })}
          expandLabel={t("console.sidebar.expand", {
            defaultValue: "展开侧栏",
          })}
          toggleTestId="console-sidebar-toggle"
          onNavigate={onNavigate}
        />
      </div>

      <nav
        className="flex-1 min-h-0 overflow-y-auto px-2 py-3 space-y-3.5"
        aria-label={t("layout.admin_console", { defaultValue: "管理控制台" })}
      >
        {groups.map((group, idx) => (
          <div key={group.title || `group-${idx}`} className="space-y-0.5">
            {!collapsed && group.title && (
              <div className="px-2.5 py-1 text-xs font-medium tracking-normal text-muted-foreground/80">
                {group.title}
              </div>
            )}
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = isNavActive(item);

              const linkNode = (
                <Link
                  key={item.href}
                  to={item.href}
                  onClick={onNavigate}
                  className={cn(
                    "relative flex h-8 items-center gap-2.5 rounded-md text-sm transition-colors",
                    collapsed ? "justify-center px-2" : "px-2.5",
                    active
                      ? "bg-[var(--console-nav-active)] text-foreground font-medium"
                      : "font-normal text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                  )}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full"
                      style={{
                        backgroundColor:
                          "var(--console-brand-accent, var(--primary))",
                      }}
                    />
                  )}
                  <Icon className="h-4 w-4 shrink-0" />
                  {collapsed &&
                    typeof item.badgeCount === "number" &&
                    item.badgeCount > 0 && (
                      <span
                        aria-hidden="true"
                        className="absolute top-1 right-1 h-2 w-2 rounded-full bg-[var(--console-status-warn)]"
                      />
                    )}
                  {!collapsed && (
                    <span className="truncate flex-1">{item.name}</span>
                  )}
                  {!collapsed &&
                    typeof item.badgeCount === "number" &&
                    item.badgeCount > 0 && (
                      <span
                        className="inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-[var(--console-status-warn-fill)] px-1.5 text-[11px] font-semibold tabular-nums text-[var(--console-status-warn-text)]"
                        aria-label={t("console.plugins.attention_count", {
                          count: item.badgeCount,
                          defaultValue: `${item.badgeCount} 项插件待处理`,
                        })}
                      >
                        {item.badgeCount}
                      </span>
                    )}
                </Link>
              );

              if (collapsed) {
                return (
                  <Tooltip key={item.href}>
                    <TooltipTrigger asChild>{linkNode}</TooltipTrigger>
                    <TooltipContent side="right">
                      {item.name}
                      {typeof item.badgeCount === "number" &&
                      item.badgeCount > 0
                        ? ` (${item.badgeCount})`
                        : ""}
                    </TooltipContent>
                  </Tooltip>
                );
              }
              return linkNode;
            })}
          </div>
        ))}

        <div className="pt-2.5 border-t border-[var(--console-sidebar-border,var(--border))] space-y-0.5">
          {!collapsed && (
            <div className="px-2.5 py-1 text-xs font-medium tracking-normal text-muted-foreground/80">
              {t("nav.group_external", { defaultValue: "工作区与监控" })}
            </div>
          )}
          {externalLinks.map((item) => {
            const Icon = item.icon;
            const linkClassName = cn(
              "flex h-8 items-center justify-between gap-2 rounded-md text-sm font-normal text-muted-foreground hover:bg-accent/60 hover:text-foreground transition-colors",
              collapsed ? "justify-center px-2" : "px-2.5",
            );
            const linkNode = item.internal ? (
              <Link
                key={item.href}
                to={item.href}
                onClick={onNavigate}
                onMouseEnter={prefetchWorkspaceShell}
                onFocus={prefetchWorkspaceShell}
                className={linkClassName}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="h-4 w-4 shrink-0" />
                  {!collapsed && <span className="truncate">{item.name}</span>}
                </span>
              </Link>
            ) : (
              <a
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                className={linkClassName}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="h-4 w-4 shrink-0" />
                  {!collapsed && <span className="truncate">{item.name}</span>}
                </span>
                {!collapsed && (
                  <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                )}
              </a>
            );

            if (collapsed) {
              return (
                <Tooltip key={item.href}>
                  <TooltipTrigger asChild>{linkNode}</TooltipTrigger>
                  <TooltipContent side="right">{item.name}</TooltipContent>
                </Tooltip>
              );
            }
            return linkNode;
          })}
        </div>
      </nav>

      <div className="p-2 border-t border-[var(--console-sidebar-border,var(--border))] space-y-1 shrink-0">
        <AccountMenu
          compact={collapsed}
          currentSurface="console"
          className={cn(
            "w-full",
            collapsed ? "justify-center" : "justify-between",
          )}
        />
      </div>
    </>
  );
}
