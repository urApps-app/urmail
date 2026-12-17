import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ChevronRight, Menu, Moon, Search, Sun } from "lucide-react";
import type { ConsoleDomainItem } from "@/app/console-context";
import { useI18nLocale } from "@/app/providers";
import { useOptionalThemeMode } from "@/app/theme-provider";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type ConsoleHealthStatus =
  "error" | "degraded" | "healthy" | "unknown" | "restricted" | "mfa";

export interface ConsoleBreadcrumb {
  group: string;
  name: string;
  href: string;
  isDetail: boolean;
}

interface ConsoleTopbarProps {
  breadcrumb: ConsoleBreadcrumb;
  entityLabel: string | null;
  healthStatus: ConsoleHealthStatus;
  onRetryHealth?: () => void;
  domainScope: "all" | "selected";
  allowedDomainCount: number;
  domains: ConsoleDomainItem[];
  selectedDomainId: number | null;
  onDomainChange: (id: number | null) => void;
  onOpenCommand: () => void;
  onOpenMobileNav: () => void;
}

export function ConsoleTopbar({
  breadcrumb,
  entityLabel,
  healthStatus,
  onRetryHealth,
  domainScope,
  allowedDomainCount,
  domains,
  selectedDomainId,
  onDomainChange,
  onOpenCommand,
  onOpenMobileNav,
}: ConsoleTopbarProps) {
  const { t } = useTranslation();
  const { locale, setLocale } = useI18nLocale();
  const themeCtx = useOptionalThemeMode();
  const isDark = (themeCtx?.resolvedTheme ?? "light") === "dark";

  const handleToggleTheme = () => {
    themeCtx?.setMode(isDark ? "light" : "dark");
  };

  const handleToggleLocale = () => {
    setLocale(locale === "en" ? "zh-CN" : "en");
  };

  const themeToggleLabel = `${t("appearance.theme")}: ${
    isDark ? t("appearance.dark") : t("appearance.light")
  }`;
  const localeToggleLabel = `${t("appearance.language")}: ${
    locale === "en" ? "English" : "简体中文"
  }`;
  const commandLabel = t("console.command.trigger", {
    defaultValue: "快捷跳转",
  }).replace(/(\.{3}|…)$/, "");

  const healthConfig = useMemo(() => {
    if (
      healthStatus === "unknown" ||
      healthStatus === "restricted" ||
      healthStatus === "mfa"
    ) {
      return {
        dotClass: "bg-muted-foreground",
        label: t(
          healthStatus === "unknown"
            ? "console.health.unknown"
            : healthStatus === "mfa"
              ? "console.health.mfa"
              : "console.health.restricted",
        ),
        href: "/console/system?tab=diagnostics",
      };
    }
    if (healthStatus === "error") {
      return {
        dotClass: "bg-[var(--console-status-danger)]",
        label: t("console.health.error", { defaultValue: "系统异常" }),
        href: "/console/system?tab=diagnostics",
      };
    }
    if (healthStatus === "degraded") {
      return {
        dotClass: "bg-[var(--console-status-warn)]",
        label: t("console.health.degraded", { defaultValue: "需关注" }),
        href: "/console/system?tab=diagnostics",
      };
    }
    return {
      dotClass: "bg-[var(--console-status-ok)]",
      label: t("console.health.healthy", { defaultValue: "运行正常" }),
      href: "/console",
    };
  }, [healthStatus, t]);

  return (
    <header className="h-12 border-b border-[var(--console-border,var(--border))] bg-[var(--console-topbar-bg,var(--background))] backdrop-blur-md flex items-center justify-between gap-2 sm:gap-3 px-3 sm:px-5 shrink-0 sticky top-0 z-20">
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("layout.open_menu")}
          className="md:hidden h-9 w-9 touch-target shrink-0 console-press"
          onClick={onOpenMobileNav}
        >
          <Menu className="h-4 w-4" />
        </Button>

        <nav
          aria-label={t("console.breadcrumb.aria")}
          className="flex items-center gap-1.5 text-sm min-w-0"
        >
          {breadcrumb.group && (
            <>
              <span className="hidden lg:inline text-[var(--console-ink-muted,var(--muted-foreground))] whitespace-nowrap shrink-0">
                {breadcrumb.group}
              </span>
              <ChevronRight className="hidden lg:inline h-3.5 w-3.5 text-[var(--console-ink-muted,var(--muted-foreground))]/60 shrink-0" />
            </>
          )}
          {breadcrumb.isDetail ? (
            <>
              <Link
                to={breadcrumb.href}
                className="text-[var(--console-ink-secondary,var(--muted-foreground))] hover:text-foreground whitespace-nowrap shrink-0 transition-colors"
              >
                {breadcrumb.name}
              </Link>
              <ChevronRight className="h-3.5 w-3.5 text-[var(--console-ink-muted,var(--muted-foreground))]/60 shrink-0" />
              <span className="font-medium text-foreground truncate">
                {entityLabel ||
                  t("console.breadcrumb.detail", {
                    defaultValue: "详情",
                  })}
              </span>
            </>
          ) : (
            <span className="font-medium text-foreground truncate">
              {breadcrumb.name}
            </span>
          )}
        </nav>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {healthStatus === "unknown" && onRetryHealth ? (
          <button
            type="button"
            onClick={onRetryHealth}
            className="inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs text-muted-foreground"
            aria-label={healthConfig.label + " · " + t("action.retry")}
          >
            <span aria-hidden="true">?</span>
            <span className="hidden sm:inline">
              {healthConfig.label} · {t("action.retry")}
            </span>
          </button>
        ) : (
          <Link
            to={healthConfig.href}
            aria-label={healthConfig.label}
            title={healthConfig.label}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] px-2.5 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] hover:border-[var(--console-border-strong)] hover:text-foreground console-press whitespace-nowrap"
          >
            <span
              aria-hidden="true"
              className={cn(
                "h-2 w-2 rounded-full shrink-0",
                healthConfig.dotClass,
              )}
            />
            <span className="hidden xl:inline">{healthConfig.label}</span>
          </Link>
        )}

        {domainScope === "selected" && (
          <Badge
            variant="outline"
            className="inline-flex h-7 sm:h-8 items-center rounded-full border-[var(--console-status-warn-border)] bg-[var(--console-status-warn-fill)] px-2 text-[11px] sm:text-xs font-medium text-[var(--console-status-warn-text)] tabular-nums whitespace-nowrap shrink-0"
          >
            {t("admins.domain_scope_limited", {
              count: allowedDomainCount,
              defaultValue: `限 ${allowedDomainCount} 个域名`,
            })}
          </Badge>
        )}

        {domains.length > 0 && (
          <Select
            value={selectedDomainId != null ? String(selectedDomainId) : "all"}
            onValueChange={(value) =>
              onDomainChange(value === "all" ? null : Number(value))
            }
          >
            <SelectTrigger
              aria-label={t("console.domain_context.label", {
                defaultValue: "域名上下文",
              })}
              className="h-8 w-[108px] sm:w-[168px] text-xs bg-[var(--console-surface,var(--card))] border-[var(--console-border-strong,var(--input))]"
            >
              <SelectValue
                placeholder={t("console.domain_context.all", {
                  defaultValue: "全部域名",
                })}
              />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">
                {t("console.domain_context.all", {
                  defaultValue: "全部域名",
                })}
              </SelectItem>
              {domains.map((domain) => (
                <SelectItem key={domain.id} value={String(domain.id)}>
                  {domain.fqdn}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <div
          className="inline-flex h-8 items-center gap-0.5 rounded-[var(--console-radius-md,6px)] border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-0.5 shrink-0"
          data-testid="console-topbar-quick-controls"
        >
          {themeCtx && (
            <button
              type="button"
              data-testid="console-topbar-theme-toggle"
              onClick={handleToggleTheme}
              aria-label={themeToggleLabel}
              title={themeToggleLabel}
              className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[4px] text-[var(--console-ink-secondary,var(--muted-foreground))] hover:bg-[var(--console-surface,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring console-press cursor-pointer"
            >
              {isDark ? (
                <Sun className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Moon className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            data-testid="console-topbar-locale-toggle"
            onClick={handleToggleLocale}
            aria-label={localeToggleLabel}
            title={localeToggleLabel}
            className="inline-flex h-[26px] min-w-[26px] items-center justify-center rounded-[4px] px-1.5 text-[11px] font-semibold text-[var(--console-ink-secondary,var(--muted-foreground))] hover:bg-[var(--console-surface,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring console-press cursor-pointer"
          >
            {locale === "en" ? "EN" : "中"}
          </button>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={(event) => {
            // Pointer clicks do not consistently focus buttons in WebKit.
            event.currentTarget.focus({ preventScroll: true });
            onOpenCommand();
          }}
          aria-label={commandLabel}
          aria-keyshortcuts="Control+k Meta+k"
          className="h-8 gap-2 px-2.5 text-xs text-[var(--console-ink-secondary,var(--muted-foreground))] hover:text-foreground border-[var(--console-border-strong,var(--input))] bg-[var(--console-surface,var(--card))] shrink-0 whitespace-nowrap console-press"
        >
          <Search className="h-3.5 w-3.5 shrink-0" />
          <span className="hidden md:inline whitespace-nowrap">
            {commandLabel}
          </span>
          <kbd className="hidden lg:inline-flex items-center rounded border border-[var(--console-border-strong,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-1.5 py-0.5 text-[10px] font-mono leading-none text-[var(--console-ink-secondary,var(--muted-foreground))]">
            ⌘K
          </kbd>
        </Button>
      </div>
    </header>
  );
}
