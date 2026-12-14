import { lazy, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PanelLeft,
  Search,
  SlidersHorizontal,
  RefreshCw,
  LayoutList,
  Check,
  MoreHorizontal,
  Sparkles,
  Columns3,
  Rows3,
  X,
} from "lucide-react";
import type { DensityMode } from "../types";
import type { DesktopLayoutMode } from "../use-webmail-preferences";
import { useIsMobileViewport } from "../hooks/use-is-mobile-viewport";
import { useDismissable } from "../hooks/use-dismissable";
import type { AdvancedSearchParams } from "./search/webmail-advanced-search-popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  MailboxFolder,
  MailboxLabel,
} from "@/features/mailbox/mailbox-api";
import { WebmailReminderBell } from "@/features/mailbox/mailbox-reminders";
import {
  wsIconBtn,
  wsPopoverContent,
} from "@/features/workspace/components/vellum";

// Opened on demand (filter button): keep it out of the mail chunk's first eval.
const loadAdvancedSearchPopover = () =>
  import("./search/webmail-advanced-search-popover");
const WebmailAdvancedSearchPopover = lazy(() =>
  loadAdvancedSearchPopover().then((m) => ({
    default: m.WebmailAdvancedSearchPopover,
  })),
);
/** Warm the chunk on intent so the first click opens without a gap. */
const warmAdvancedSearchPopover = () => {
  void loadAdvancedSearchPopover();
};

interface WebmailHeaderProps {
  onToggleRail: () => void;
  onRefresh?: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSubmitSearch?: () => void;
  onOpenAdvancedSearch?: () => void;
  density: DensityMode;
  onSetDensity: (mode: DensityMode) => void;
  isRefreshing?: boolean;
  onOpenCalendar?: () => void;
  onOpenCommands?: () => void;
  isAdvancedSearchOpen?: boolean;
  onCloseAdvancedSearch?: () => void;
  folders?: MailboxFolder[];
  labels?: MailboxLabel[];
  searchParams?: AdvancedSearchParams;
  defaultFilterFolder?: string;
  onApplyAdvancedSearch?: (params: AdvancedSearchParams) => void;
  desktopLayout?: DesktopLayoutMode;
  onToggleDesktopLayout?: () => void;
}

export function WebmailHeader({
  onToggleRail,
  onRefresh,
  searchQuery,
  onSearchChange,
  onSubmitSearch,
  onOpenAdvancedSearch,
  density,
  onSetDensity,
  isRefreshing = false,
  onOpenCalendar,
  onOpenCommands,
  isAdvancedSearchOpen = false,
  onCloseAdvancedSearch,
  folders = [],
  labels = [],
  searchParams,
  defaultFilterFolder,
  onApplyAdvancedSearch,
  desktopLayout = "split",
  onToggleDesktopLayout,
}: WebmailHeaderProps) {
  const { t } = useTranslation();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const densityRef = useRef<HTMLDivElement>(null);
  const densityButtonRef = useRef<HTMLButtonElement>(null);
  const [densityOpen, setDensityOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const advSearchButtonRef = useRef<HTMLButtonElement>(null);
  // B2-3：<md 视口密度按钮 icon-only（顶栏高度有限，防「舒适」折行）。
  const mobileViewport = useIsMobileViewport();
  const densityLabel: Record<DensityMode, string> = {
    comfortable: t("webmail_next.density_comfortable"),
    compact: t("webmail_next.density_compact"),
    list_only: t("webmail_next.density_list_only"),
  };

  useDismissable(
    densityOpen,
    densityRef,
    () => setDensityOpen(false),
    densityButtonRef,
  );

  useDismissable(moreOpen, moreRef, () => setMoreOpen(false), moreButtonRef);

  return (
    <header
      data-testid="webmail-header"
      data-um-topbar=""
      className="um-topbar h-[var(--ws-header-height)] max-md:h-11 border-b border-[var(--um-border)] bg-[var(--um-surface)] px-3 max-md:px-2 flex items-center justify-between gap-2 max-md:gap-1 select-none z-30 shrink-0"
    >
      <div className="flex items-center gap-2 shrink-0">
        <Button
          data-testid="rail-toggle-button"
          type="button"
          variant="ghost"
          size="icon"
          onClick={onToggleRail}
          className={`${wsIconBtn} max-md:h-11 max-md:w-11`}
          aria-label={t("webmail_next.toggle_navigation")}
          title={t("webmail_next.toggle_navigation")}
        >
          <PanelLeft className="w-[18px] h-[18px]" />
        </Button>
      </div>

      <div className="flex-1 min-w-0 max-w-xl mx-3 max-md:mx-1 relative">
        <div className="relative flex w-full min-w-0 items-center">
          <Search className="w-3.5 h-3.5 text-[var(--um-ink-muted)] absolute left-3 max-md:left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            ref={searchInputRef}
            data-testid="webmail-search-input"
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onSubmitSearch?.();
              }
            }}
            placeholder={
              mobileViewport
                ? t("action.search")
                : t("webmail.header.search_placeholder")
            }
            className={`w-full min-w-0 h-8 pl-8.5 max-md:pl-8 bg-[var(--um-surface-muted)] rounded-full text-[13px] text-[var(--um-ink)] placeholder:text-[var(--um-ink-muted)] border border-transparent shadow-none focus:bg-[var(--um-surface)] focus:border-[var(--brand-primary)] focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]/20 transition-colors ${
              searchQuery.length > 0 && onOpenAdvancedSearch
                ? "pr-16"
                : onOpenAdvancedSearch || searchQuery.length > 0
                  ? "pr-9"
                  : "pr-3"
            }`}
          />
          {searchQuery.length > 0 && (
            <Button
              data-testid="webmail-search-clear-btn"
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => {
                onSearchChange("");
                searchInputRef.current?.focus();
              }}
              className={`absolute top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full text-[var(--um-ink-secondary)] hover:bg-[var(--um-surface)] hover:text-[var(--um-ink)] ws-press ${
                onOpenAdvancedSearch ? "right-8" : "right-1"
              }`}
              aria-label={t("webmail_next.clear_search", "Clear search")}
              title={t("webmail_next.clear_search", "Clear search")}
            >
              <X className="w-3.5 h-3.5" />
            </Button>
          )}
          {onOpenAdvancedSearch && (
            <button
              ref={advSearchButtonRef}
              data-testid="btn-open-advanced-search"
              type="button"
              onClick={onOpenAdvancedSearch}
              onPointerEnter={warmAdvancedSearchPopover}
              onFocus={warmAdvancedSearchPopover}
              className="absolute right-1 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] before:content-[''] before:absolute before:-inset-2"
              aria-label={t("webmail_next.advanced_filter")}
              title={t("webmail_next.advanced_filter")}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Advanced Search Popover */}
          {isAdvancedSearchOpen &&
            onCloseAdvancedSearch &&
            onApplyAdvancedSearch && (
              <Suspense fallback={null}>
                <WebmailAdvancedSearchPopover
                  isOpen={isAdvancedSearchOpen}
                  onClose={onCloseAdvancedSearch}
                  triggerRef={advSearchButtonRef}
                  folders={folders}
                  labels={labels}
                  initialParams={searchParams}
                  defaultFolder={defaultFilterFolder}
                  onApplySearch={onApplyAdvancedSearch}
                />
              </Suspense>
            )}
        </div>
      </div>

      <div className="flex items-center gap-1 max-md:gap-0.5 shrink-0">
        {onRefresh && (
          <Button
            data-testid="webmail-refresh-btn"
            type="button"
            variant="ghost"
            size="icon"
            onClick={onRefresh}
            disabled={isRefreshing}
            className={`${wsIconBtn} max-md:h-11 max-md:w-11`}
            aria-label={t("webmail_next.refresh")}
            title={t("webmail_next.refresh")}
          >
            <RefreshCw
              className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`}
            />
          </Button>
        )}
        <div className="relative" ref={densityRef}>
          <button
            ref={densityButtonRef}
            data-testid="webmail-density-toggle"
            type="button"
            aria-haspopup="menu"
            aria-expanded={densityOpen}
            onClick={() => setDensityOpen((open) => !open)}
            title={mobileViewport ? densityLabel[density] : undefined}
            className={`flex items-center text-xs rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] ${
              mobileViewport
                ? "h-11 w-11 justify-center border-transparent bg-transparent"
                : "h-8 gap-1.5 px-2.5"
            }`}
            aria-label={t("webmail_next.density_menu")}
          >
            <LayoutList className="w-3.5 h-3.5" />
            {!mobileViewport && <span>{densityLabel[density]}</span>}
          </button>
          {densityOpen && (
            <div
              role="menu"
              data-testid="webmail-density-menu"
              className={`absolute right-0 top-9 z-40 min-w-36 py-1 ws-popover-in ${wsPopoverContent}`}
            >
              {(Object.keys(densityLabel) as DensityMode[]).map((mode) => (
                <Button
                  key={mode}
                  type="button"
                  variant="ghost"
                  role="menuitemradio"
                  aria-checked={density === mode}
                  data-testid={`webmail-density-${mode}`}
                  className="w-full h-8 rounded-none font-normal flex items-center justify-between gap-3 px-3 text-xs text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
                  onClick={() => {
                    onSetDensity(mode);
                    setDensityOpen(false);
                  }}
                >
                  <span>{densityLabel[mode]}</span>
                  {density === mode && <Check className="w-3.5 h-3.5" />}
                </Button>
              ))}
            </div>
          )}
        </div>
        {onToggleDesktopLayout && (
          <Button
            data-testid="webmail-layout-toggle-btn"
            type="button"
            variant="ghost"
            size="icon"
            onClick={onToggleDesktopLayout}
            className={`max-md:hidden ${wsIconBtn}`}
            aria-label={t("webmail_next.toggle_layout", "Switch Layout")}
            title={t("webmail_next.toggle_layout", "Switch Layout")}
          >
            {desktopLayout === "split" ? (
              <Rows3 className="w-4 h-4" />
            ) : (
              <Columns3 className="w-4 h-4" />
            )}
          </Button>
        )}
        {onOpenCalendar && (
          <div className="max-md:hidden">
            <WebmailReminderBell onOpenCalendar={onOpenCalendar} />
          </div>
        )}
        {onOpenCommands && (
          <div className="relative md:hidden" ref={moreRef}>
            <button
              ref={moreButtonRef}
              data-testid="webmail-more-btn"
              type="button"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((open) => !open)}
              className={`${wsIconBtn} h-11 w-11`}
              aria-label={t("webmail_next.more_actions")}
              title={t("webmail_next.more_actions")}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
            {moreOpen && (
              <div
                role="menu"
                data-testid="webmail-more-menu"
                className={`absolute right-0 top-11 z-40 min-w-44 py-1 ws-popover-in ${wsPopoverContent}`}
              >
                <Button
                  type="button"
                  variant="ghost"
                  role="menuitem"
                  data-testid="webmail-more-commands"
                  className="w-full rounded-none justify-start font-normal flex items-center gap-2 px-3 h-11 text-xs text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenCommands();
                  }}
                >
                  <Sparkles className="w-4 h-4" />
                  <span>{t("page.webmail.ai_copilot")}</span>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
