import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  ArrowLeft,
  Calendar as CalendarIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  MoreHorizontal,
  PanelLeft,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDismissable } from "@/hooks/use-dismissable";
import {
  WorkspaceSegmentedControl,
  type WorkspaceSegmentedOption,
} from "@/features/workspace/components/segmented-control";
import type { CalendarViewMode, WeekStartDay } from "./calendar-utils";
import {
  calGhostBtn,
  calIconBtn,
  calInputSm,
  calPopoverContent,
  calPrimaryBtn,
  calSecondaryBtn,
} from "./calendar-styles";

const VIEW_MODES: readonly {
  id: CalendarViewMode;
  labelKey: string;
}[] = [
  { id: "month", labelKey: "webmail_next.calendar_view_month" },
  { id: "week", labelKey: "webmail_next.calendar_view_week" },
  { id: "day", labelKey: "webmail_next.calendar_view_day" },
  { id: "agenda", labelKey: "webmail_next.calendar_view_agenda" },
];

export interface CalendarToolbarProps {
  hideBackToMail: boolean;
  onBackToMail: () => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onToday: () => void;
  onPrevious: () => void;
  onNext: () => void;
  heading: string;
  searchValue: string;
  onSearchChange: (value: string) => void;
  weekStartsOn: WeekStartDay;
  onWeekStartsOnChange: (value: WeekStartDay) => void;
  view: CalendarViewMode;
  onViewChange: (view: CalendarViewMode) => void;
  onImport: () => void;
  onExport: () => void;
  onCreateEvent: () => void;
}

/**
 * Presentational calendar toolbar.
 *
 * Uses a two-row responsive grid on narrow viewports (`<md`, 390px safe with
 * zero clipping and >=44px touch targets) and collapses via `md:contents` into
 * a crisp 48px single-line L2 toolbar on desktop.
 */
export function CalendarToolbar({
  hideBackToMail,
  onBackToMail,
  sidebarOpen,
  onToggleSidebar,
  onToday,
  onPrevious,
  onNext,
  heading,
  searchValue,
  onSearchChange,
  weekStartsOn,
  onWeekStartsOnChange,
  view,
  onViewChange,
  onImport,
  onExport,
  onCreateEvent,
}: CalendarToolbarProps) {
  const { t } = useTranslation();
  const [searchOpen, setSearchOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);

  // F10: outside click / Escape closes the More menu and returns focus.
  useDismissable(moreOpen, moreRef, () => setMoreOpen(false), moreButtonRef);

  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  const viewOptions = useMemo<
    readonly WorkspaceSegmentedOption<CalendarViewMode>[]
  >(
    () =>
      VIEW_MODES.map((item) => ({
        value: item.id,
        label: t(item.labelKey),
        testId: `calendar-view-tab-${item.id}`,
      })),
    [t],
  );

  return (
    <header className="flex min-w-0 shrink-0 flex-col gap-1.5 border-b border-[var(--um-border)] bg-[var(--um-ground)] px-2.5 py-1.5 md:h-12 md:flex-row md:items-center md:gap-2 md:bg-[var(--um-surface)] md:px-4 md:py-0">
      {/* Mobile Row 1: Sidebar + Heading + Search/More/+ New | Desktop: unwrapped */}
      <div className="flex min-w-0 items-center justify-between gap-1.5 md:contents">
        <div className="flex min-w-0 flex-1 items-center gap-1 md:contents">
          <div className="flex shrink-0 items-center gap-1 md:order-1">
            {!hideBackToMail && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="btn-calendar-back-to-mail"
                onClick={onBackToMail}
                className={`${calGhostBtn} gap-1.5 px-2`}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">
                  {t("people.back_to_mail")}
                </span>
              </Button>
            )}

            <Button
              type="button"
              size="icon"
              variant="ghost"
              data-testid="btn-calendar-toggle-sidebar"
              aria-label={t("webmail_next.calendar_my_calendars")}
              aria-expanded={sidebarOpen}
              onClick={onToggleSidebar}
              className={calIconBtn}
            >
              <PanelLeft className="h-4 w-4" />
            </Button>

            <div className="hidden items-center gap-1.5 px-1 text-[var(--um-ink-emphasis)] xl:flex">
              <CalendarIcon className="h-4 w-4 text-[var(--um-ink-muted)]" />
              <h1 className="text-[15px] font-semibold tracking-[-0.02em]">
                {t("webmail_next.calendar_title")}
              </h1>
            </div>
          </div>

          <h2
            data-testid="calendar-heading"
            className="min-w-0 truncate px-1 text-[15px] font-semibold leading-tight tabular-nums tracking-[-0.02em] text-[var(--um-ink-emphasis)] md:order-3 md:mr-auto md:text-[16px]"
          >
            {heading}
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-1 md:order-5 md:gap-1.5">
          {searchOpen ? (
            <div className="relative w-32 sm:w-44">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--um-ink-muted)]" />
              <Input
                ref={searchRef}
                type="search"
                value={searchValue}
                onChange={(e) => onSearchChange(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setSearchOpen(false);
                  }
                }}
                placeholder={t("webmail_next.calendar_search")}
                aria-label={t("webmail_next.calendar_search")}
                data-testid="calendar-search-input"
                className={`${calInputSm} w-full pl-8 pr-7 text-xs`}
              />
              <button
                type="button"
                data-testid="btn-calendar-search-clear"
                aria-label={t("action.clear")}
                onClick={() => {
                  if (searchValue) {
                    onSearchChange("");
                  } else {
                    setSearchOpen(false);
                  }
                }}
                className="touch-target absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-[var(--um-ink-muted)] hover:text-[var(--um-ink)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              data-testid="btn-calendar-search"
              aria-label={t("webmail_next.calendar_search")}
              aria-expanded={false}
              onClick={() => setSearchOpen(true)}
              className={calIconBtn}
            >
              <Search className="h-4 w-4" />
            </Button>
          )}

          <div className="relative" ref={moreRef}>
            {/* Native trigger keeps a DOM ref for the dismiss/focus-return contract. */}
            <Button
              asChild
              size="icon"
              variant="outline"
              className={`${calSecondaryBtn} touch-target w-8 px-0`}
            >
              <button
                ref={moreButtonRef}
                type="button"
                data-testid="btn-calendar-more"
                aria-label={t("workspace.nav.more")}
                aria-expanded={moreOpen}
                aria-haspopup="menu"
                onClick={() => setMoreOpen((open) => !open)}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </Button>
            {moreOpen && (
              <div
                role="menu"
                data-testid="calendar-more-menu"
                className={`absolute right-0 z-30 mt-1.5 min-w-48 p-1 ${calPopoverContent}`}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 rounded-[var(--um-radius-sm)] px-2.5 py-2 text-left text-[13px] text-[var(--um-ink)] transition-colors hover:bg-[var(--um-row-hover)]"
                  onClick={() => {
                    setMoreOpen(false);
                    onImport();
                  }}
                >
                  <Upload className="h-3.5 w-3.5 text-[var(--um-ink-secondary)]" />
                  {t("webmail_next.calendar_import_btn")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 rounded-[var(--um-radius-sm)] px-2.5 py-2 text-left text-[13px] text-[var(--um-ink)] transition-colors hover:bg-[var(--um-row-hover)]"
                  onClick={() => {
                    setMoreOpen(false);
                    onExport();
                  }}
                >
                  <Download className="h-3.5 w-3.5 text-[var(--um-ink-secondary)]" />
                  {t("webmail_next.calendar_export_ics")}
                </button>
                <div className="my-1 border-t border-[var(--um-border)]" />
                {(["monday", "sunday"] as const).map((opt) => {
                  const selected = weekStartsOn === opt;
                  return (
                    <button
                      key={opt}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      data-testid={`btn-week-start-${opt}`}
                      className="flex w-full items-center justify-between gap-2 rounded-[var(--um-radius-sm)] px-2.5 py-2 text-left text-[13px] text-[var(--um-ink)] transition-colors hover:bg-[var(--um-row-hover)]"
                      onClick={() => onWeekStartsOnChange(opt)}
                    >
                      <span>
                        {t(
                          opt === "monday"
                            ? "webmail_next.calendar_week_mon"
                            : "webmail_next.calendar_week_sun",
                        )}
                      </span>
                      {selected && (
                        <Check className="h-3.5 w-3.5 text-[var(--um-ink-emphasis)]" />
                      )}
                    </button>
                  );
                })}
                <div className="my-1 border-t border-[var(--um-border)]" />
                <Link
                  to="/workspace/trash?kind=event"
                  role="menuitem"
                  data-testid="calendar-trash-link"
                  className="flex items-center gap-2 rounded-[var(--um-radius-sm)] px-2.5 py-2 text-[13px] text-[var(--um-ink)] transition-colors hover:bg-[var(--um-row-hover)]"
                  onClick={() => setMoreOpen(false)}
                >
                  <Trash2 className="h-3.5 w-3.5 text-[var(--um-ink-secondary)]" />
                  {t("workspace.trash.title")}
                </Link>
              </div>
            )}
          </div>

          <Button
            type="button"
            size="sm"
            data-testid="btn-calendar-new-event"
            aria-label={t("webmail_next.calendar_new_event")}
            onClick={onCreateEvent}
            className={`${calPrimaryBtn} touch-target gap-1 px-2.5 sm:gap-1.5 sm:px-3`}
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            <span className={searchOpen ? "hidden sm:inline" : "inline"}>
              {t("webmail_next.calendar_new_event")}
            </span>
          </Button>
        </div>
      </div>

      {/* Mobile Row 2: Today + Prev/Next + Segmented View Switcher | Desktop: unwrapped */}
      <div className="flex min-w-0 items-center justify-between gap-2 md:contents">
        <div className="flex shrink-0 items-center gap-1 md:order-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onToday}
            className={`${calSecondaryBtn} touch-target px-2.5`}
          >
            {t("webmail_next.calendar_today")}
          </Button>
          <div className="inline-flex items-center gap-0.5">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              data-testid="btn-calendar-prev"
              aria-label={
                {
                  day: t("workspace.calendar.main_prev_day"),
                  week: t("workspace.calendar.main_prev_week"),
                  month: t("workspace.calendar.main_prev_month"),
                  agenda: t("workspace.calendar.main_prev_agenda"),
                }[view]
              }
              onClick={onPrevious}
              className={calIconBtn}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              data-testid="btn-calendar-next"
              aria-label={
                {
                  day: t("workspace.calendar.main_next_day"),
                  week: t("workspace.calendar.main_next_week"),
                  month: t("workspace.calendar.main_next_month"),
                  agenda: t("workspace.calendar.main_next_agenda"),
                }[view]
              }
              onClick={onNext}
              className={calIconBtn}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="min-w-0 shrink-0 md:order-4">
          <WorkspaceSegmentedControl
            value={view}
            onValueChange={onViewChange}
            options={viewOptions}
            size="sm"
            role="tablist"
            ariaLabel={t("webmail_next.calendar_title")}
          />
        </div>
      </div>
    </header>
  );
}
