import { lazy, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PanelLeft,
  Search,
  SlidersHorizontal,
  MoreHorizontal,
  Command,
  SquarePen,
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
import { wsIconBtn } from "@/features/workspace/components/vellum";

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

export interface WebmailHeaderProps {
  onToggleRail?: () => void;
  /** Show the drawer toggle inside the list header (compact / mobile viewports). */
  showRailToggle?: boolean;
  onCompose?: () => void;
  onRefresh?: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSubmitSearch?: () => void;
  onOpenAdvancedSearch?: () => void;
  density?: DensityMode;
  onSetDensity?: (mode: DensityMode) => void;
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
  showRailToggle = false,
  onCompose,
  searchQuery,
  onSearchChange,
  onSubmitSearch,
  onOpenAdvancedSearch,
  onOpenCommands,
  isAdvancedSearchOpen = false,
  onCloseAdvancedSearch,
  folders = [],
  labels = [],
  searchParams,
  defaultFilterFolder,
  onApplyAdvancedSearch,
}: WebmailHeaderProps) {
  const { t } = useTranslation();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const advSearchButtonRef = useRef<HTMLButtonElement>(null);
  const mobileViewport = useIsMobileViewport();

  useDismissable(moreOpen, moreRef, () => setMoreOpen(false), moreButtonRef);

  return (
    <header
      data-testid="webmail-header"
      data-um-topbar=""
      className="um-topbar h-11 bg-[var(--ws-mail-list-bg)] px-2.5 pt-1.5 pb-1 flex items-center gap-2 select-none z-30 shrink-0"
    >
      {showRailToggle && onToggleRail && (
        <Button
          data-testid="rail-toggle-button"
          type="button"
          variant="ghost"
          size="icon"
          onClick={onToggleRail}
          className={`${wsIconBtn} lg:hidden shrink-0 max-md:h-9 max-md:w-9`}
          aria-label={t("webmail_next.toggle_navigation")}
          title={t("webmail_next.toggle_navigation")}
        >
          <PanelLeft className="w-[18px] h-[18px]" />
        </Button>
      )}

      <div className="flex-1 min-w-0 relative">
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
                ? "pr-[4.5rem]"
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
                onOpenAdvancedSearch ? "right-9" : "right-1"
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
              className="absolute right-1 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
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

      <div className="flex items-center gap-1 shrink-0">
        {onCompose && (
          <Button
            data-testid="webmail-compose-button"
            type="button"
            size="icon"
            onClick={(event) => {
              // WebKit pointer activation may leave the previous field focused.
              event.currentTarget.focus({ preventScroll: true });
              onCompose();
            }}
            className="h-9 w-9 md:h-8 md:w-8 rounded-full bg-[var(--um-cta)] hover:bg-[var(--um-cta-hover)] text-[var(--um-cta-foreground)] shadow-[var(--um-shadow-card)] ws-press transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--ws-mail-list-bg)] shrink-0"
            aria-label={t("webmail_next.compose")}
            title={t("webmail_next.compose")}
          >
            <SquarePen className="w-3.5 h-3.5" />
          </Button>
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
              className={`${wsIconBtn} h-9 w-9`}
              aria-label={t("webmail_next.more_actions")}
              title={t("webmail_next.more_actions")}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
            {moreOpen && (
              <div
                role="menu"
                data-testid="webmail-more-menu"
                className="ws-mail-glass rounded-xl absolute right-0 top-10 z-40 min-w-44 py-1 ws-popover-in"
              >
                <Button
                  type="button"
                  variant="ghost"
                  role="menuitem"
                  data-testid="webmail-more-commands"
                  className="w-full rounded-none justify-start font-normal flex items-center gap-2 px-3 h-10 text-xs text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenCommands();
                  }}
                >
                  <Command className="w-4 h-4" />
                  <span>{t("webmail_next.command_palette")}</span>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
