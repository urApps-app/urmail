import { type MouseEvent as ReactMouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  Building2,
  Globe,
  Monitor,
  Moon,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { prefetchConsoleShell } from "@/app/surface-prefetch";
import { useI18nLocale } from "@/app/providers";
import { useOptionalThemeMode, type ThemeMode } from "@/app/theme-provider";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

const THEME_CYCLE: readonly ThemeMode[] = ["light", "dark", "system"];
const THEME_OPTIONS: ReadonlyArray<{
  mode: ThemeMode;
  iconName: "sun" | "moon" | "monitor";
  Icon: LucideIcon;
  defaultLabel: string;
}> = [
  { mode: "light", iconName: "sun", Icon: Sun, defaultLabel: "Light" },
  { mode: "dark", iconName: "moon", Icon: Moon, defaultLabel: "Dark" },
  {
    mode: "system",
    iconName: "monitor",
    Icon: Monitor,
    defaultLabel: "System",
  },
];

export function ShellQuickControls({
  variant,
  colorModeLocked,
  onThemeMode,
}: {
  variant: "expanded" | "rail" | "mobile";
  colorModeLocked: boolean;
  onThemeMode: (mode: ThemeMode) => void;
}) {
  const { t } = useTranslation();
  const { locale, setLocale } = useI18nLocale();
  const themeCtx = useOptionalThemeMode();
  const resolvedTheme = themeCtx?.resolvedTheme ?? "light";
  const themeMode = themeCtx?.mode ?? "system";
  const ThemeModeIcon =
    themeMode === "system" ? Monitor : resolvedTheme === "dark" ? Moon : Sun;
  const themeIconName =
    themeMode === "system"
      ? "monitor"
      : resolvedTheme === "dark"
        ? "moon"
        : "sun";
  const nextThemeMode =
    THEME_CYCLE[(THEME_CYCLE.indexOf(themeMode) + 1) % THEME_CYCLE.length];
  const currentThemeShortLabel = t(
    `appearance.customizer.color_mode_${themeMode}`,
    {
      defaultValue:
        themeMode === "light"
          ? "Light"
          : themeMode === "dark"
            ? "Dark"
            : "System",
    },
  );
  const nextThemeShortLabel = t(
    `appearance.customizer.color_mode_${nextThemeMode}`,
    {
      defaultValue:
        nextThemeMode === "light"
          ? "Light"
          : nextThemeMode === "dark"
            ? "Dark"
            : "System",
    },
  );
  const themeToggleAriaLabel = t("appearance.quick_theme_switch", {
    current: currentThemeShortLabel,
    next: nextThemeShortLabel,
    defaultValue: `Theme: ${currentThemeShortLabel} (switch to ${nextThemeShortLabel})`,
  });
  const nextLocale = locale === "en" ? "zh-CN" : "en";
  const nextLocaleLabel = nextLocale === "en" ? "English" : "简体中文";
  const localeToggleAriaLabel = t("appearance.quick_language_switch", {
    next: nextLocaleLabel,
    defaultValue: `Switch language to ${nextLocaleLabel}`,
  });

  if (variant === "expanded") {
    return (
      <div
        data-testid="workspace-footer-quick-controls"
        className="flex w-full items-center justify-between gap-1.5"
      >
        {!colorModeLocked && (
          <div
            role="radiogroup"
            aria-label={t("appearance.theme", {
              defaultValue: "Appearance",
            })}
            data-testid="workspace-theme-segmented"
            className="inline-flex h-8 items-center gap-0.5 rounded-[var(--um-radius-md)] border border-[var(--um-border-subtle)] bg-[var(--ws-seg-track)] p-0.5"
          >
            {THEME_OPTIONS.map((opt) => {
              const ModeIcon = opt.Icon;
              const active = themeMode === opt.mode;
              const modeLabel = t(
                `appearance.customizer.color_mode_${opt.mode}`,
                { defaultValue: opt.defaultLabel },
              );
              return (
                <button
                  key={opt.mode}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`workspace-theme-${opt.mode}`}
                  onClick={() => onThemeMode(opt.mode)}
                  aria-label={modeLabel}
                  title={modeLabel}
                  className={[
                    "inline-flex h-7 w-7 items-center justify-center rounded-[calc(var(--um-radius-md)-2px)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
                    active
                      ? "border border-[var(--ws-seg-thumb-border)] bg-[var(--ws-seg-thumb)] text-[var(--um-ink-emphasis)] shadow-[var(--um-shadow-card)]"
                      : "text-[var(--um-ink-muted)] hover:text-[var(--um-ink)]",
                  ].join(" ")}
                >
                  <ModeIcon
                    className="h-3.5 w-3.5 shrink-0"
                    data-icon={opt.iconName}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
        )}
        <button
          type="button"
          data-testid="workspace-locale-toggle"
          onClick={() => setLocale(nextLocale)}
          aria-label={localeToggleAriaLabel}
          title={localeToggleAriaLabel}
          className={[
            "inline-flex h-8 items-center whitespace-nowrap rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-2.5 text-[11.5px] font-medium text-[var(--um-ink-secondary)] transition-colors ws-press hover:border-[var(--um-border-strong)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
            colorModeLocked ? "ml-auto" : "",
          ].join(" ")}
        >
          <span>{locale === "en" ? "EN" : "中文"}</span>
        </button>
      </div>
    );
  }

  if (variant === "rail") {
    return (
      <div
        data-testid="workspace-footer-quick-controls"
        className="flex flex-col items-center gap-1"
      >
        {!colorModeLocked && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-testid="workspace-theme-toggle"
                onClick={() => onThemeMode(nextThemeMode)}
                aria-label={themeToggleAriaLabel}
                className="flex h-8 w-8 items-center justify-center rounded-[var(--um-radius-md)] text-[var(--um-ink-secondary)] transition-colors ws-press hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
              >
                <ThemeModeIcon
                  className="h-4 w-4 shrink-0"
                  data-icon={themeIconName}
                  aria-hidden="true"
                />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{themeToggleAriaLabel}</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-testid="workspace-locale-toggle"
              onClick={() => setLocale(nextLocale)}
              aria-label={localeToggleAriaLabel}
              className="flex h-8 w-8 items-center justify-center rounded-[var(--um-radius-md)] text-[11.5px] font-semibold text-[var(--um-ink-secondary)] transition-colors ws-press hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
            >
              {locale === "en" ? "EN" : "中文"}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">{localeToggleAriaLabel}</TooltipContent>
        </Tooltip>
      </div>
    );
  }

  return (
    <div
      data-testid="workspace-mobile-quick-controls"
      className="flex items-center justify-between gap-2 pt-2.5 border-t border-[var(--um-border)]"
    >
      {!colorModeLocked && (
        <div
          role="radiogroup"
          aria-label={t("appearance.theme", {
            defaultValue: "Appearance",
          })}
          data-testid="workspace-mobile-theme-segmented"
          className="inline-flex items-center gap-0.5 rounded-[var(--um-radius-md)] border border-[var(--um-border-subtle)] bg-[var(--ws-seg-track)] p-0.5"
        >
          {THEME_OPTIONS.map((opt) => {
            const ModeIcon = opt.Icon;
            const active = themeMode === opt.mode;
            const modeLabel = t(
              `appearance.customizer.color_mode_${opt.mode}`,
              { defaultValue: opt.defaultLabel },
            );
            return (
              <button
                key={opt.mode}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`workspace-mobile-theme-${opt.mode}`}
                onClick={() => onThemeMode(opt.mode)}
                aria-label={modeLabel}
                title={modeLabel}
                className={[
                  "inline-flex h-10 w-11 items-center justify-center rounded-[calc(var(--um-radius-md)-2px)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
                  active
                    ? "border border-[var(--ws-seg-thumb-border)] bg-[var(--ws-seg-thumb)] text-[var(--um-ink-emphasis)] shadow-[var(--um-shadow-card)]"
                    : "text-[var(--um-ink-muted)] hover:text-[var(--um-ink)]",
                ].join(" ")}
              >
                <ModeIcon
                  className="h-4 w-4 shrink-0"
                  data-icon={opt.iconName}
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </div>
      )}
      <button
        type="button"
        data-testid="workspace-mobile-locale-toggle"
        onClick={() => setLocale(nextLocale)}
        aria-label={localeToggleAriaLabel}
        title={localeToggleAriaLabel}
        className={[
          "h-11 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] hover:border-[var(--um-border-strong)] px-3.5 text-xs font-medium text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] inline-flex items-center gap-1.5 transition-colors ws-press whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
          colorModeLocked ? "ml-auto" : "",
        ].join(" ")}
      >
        <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{locale === "en" ? "EN" : "中文"}</span>
      </button>
    </div>
  );
}

export function ShellConsoleLink({
  variant,
  onBeforeNavigate,
}: {
  variant: "expanded" | "rail" | "sheet";
  onBeforeNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const onClick = (e: ReactMouseEvent<HTMLAnchorElement>) => {
    onBeforeNavigate?.();
    if (
      e.defaultPrevented ||
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey
    ) {
      return;
    }
    e.preventDefault();
    navigate("/console");
  };

  if (variant === "expanded") {
    return (
      <Link
        to="/console"
        onClick={onClick}
        data-testid="workspace-nav-console"
        aria-label={t("workspace.nav.console")}
        onMouseEnter={prefetchConsoleShell}
        onFocus={prefetchConsoleShell}
        className="flex h-8 w-full items-center justify-between rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-2.5 text-[12.5px] font-medium text-[var(--um-ink-secondary)] transition-colors ws-press hover:border-[var(--um-border-strong)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
      >
        <span className="truncate">{t("workspace.nav.console")}</span>
        <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      </Link>
    );
  }

  if (variant === "rail") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to="/console"
            onClick={onClick}
            data-testid="workspace-nav-console"
            aria-label={t("workspace.nav.console")}
            onMouseEnter={prefetchConsoleShell}
            onFocus={prefetchConsoleShell}
            className="flex h-8 w-8 items-center justify-center rounded-[var(--um-radius-md)] text-[var(--um-ink-secondary)] transition-colors ws-press hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
          >
            <Building2 className="h-4 w-4 shrink-0" />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">
          {t("workspace.nav.console")}
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <Link
      to="/console"
      onClick={onClick}
      onMouseEnter={prefetchConsoleShell}
      onFocus={prefetchConsoleShell}
      className="flex min-h-11 items-center gap-2.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-3 py-2 text-xs font-medium text-[var(--um-ink)] ws-press hover:bg-[var(--um-row-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
    >
      <Building2
        className="h-4 w-4 shrink-0 text-[var(--um-ink-muted)]"
        aria-hidden="true"
      />
      <span className="flex-1 truncate">{t("workspace.nav.console")}</span>
      <ArrowUpRight
        className="h-3.5 w-3.5 shrink-0 opacity-45"
        aria-hidden="true"
      />
    </Link>
  );
}
