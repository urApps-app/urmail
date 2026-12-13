import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  ArrowLeft,
  Calendar as CalendarIcon,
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
import type { CalendarViewMode, WeekStartDay } from "./calendar-utils";
import {
  calGhostBtn,
  calInput,
  calPrimaryBtn,
  calSecondaryBtn,
  calSegGroup,
  calSegItem,
  calSegItemActive,
  calSegItemIdle,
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

/** Presentational calendar toolbar. Search query, week start, and menus stay owned by the workspace. */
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

  return (
    <header className="flex h-11 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-2 overflow-x-auto border-b border-[var(--um-border)] bg-[var(--um-ground)] px-3 md:px-4">
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        {!hideBackToMail && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="btn-calendar-back-to-mail"
            onClick={onBackToMail}
            className={`${calGhostBtn} gap-1.5`}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t("people.back_to_mail")}</span>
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
          className={`${calGhostBtn} w-8 px-0`}
        >
          <PanelLeft className="h-4 w-4" />
        </Button>

        <div className="hidden sm:flex items-center gap-1.5 px-1 text-[var(--um-ink)]">
          <CalendarIcon className="h-4 w-4 text-[var(--um-ink-muted)]" />
          <h1 className="text-base font-semibold tracking-[-0.02em]">
            {t("webmail_next.calendar_title")}
          </h1>
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onToday}
            className={calSecondaryBtn}
          >
            {t("webmail_next.calendar_today")}
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            data-testid="btn-calendar-prev"
            aria-label={t("page.webmail.prev_page")}
            onClick={onPrevious}
            className={`${calGhostBtn} w-8 px-0`}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            data-testid="btn-calendar-next"
            aria-label={t("page.webmail.next_page")}
            onClick={onNext}
            className={`${calGhostBtn} w-8 px-0`}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        <h2
          data-testid="calendar-heading"
          className="px-1 text-[17px] font-semibold tabular-nums tracking-[-0.02em] text-[var(--um-ink)]"
        >
          {heading}
        </h2>
      </div>

      <div className="flex flex-nowrap items-center gap-1.5 sm:gap-2 min-w-0">
        {searchOpen ? (
          <div className="relative w-36 sm:w-44">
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
              className={`${calInput} h-8 pl-8 pr-8 text-xs`}
            />
            {searchValue && (
              <button
                type="button"
                data-testid="btn-calendar-search-clear"
                aria-label={t("action.clear")}
                onClick={() => onSearchChange("")}
                className="absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-[var(--um-ink-muted)] hover:text-[var(--um-ink)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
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
            className={`${calGhostBtn} w-8 px-0`}
          >
            <Search className="h-4 w-4" />
          </Button>
        )}

        <div
          role="tablist"
          aria-label={t("webmail_next.calendar_title")}
          className={calSegGroup}
        >
          {VIEW_MODES.map((item) => {
            const active = view === item.id;
            return (
              <Button
                key={item.id}
                type="button"
                size="sm"
                variant="ghost"
                role="tab"
                aria-selected={active}
                data-testid={`calendar-view-tab-${item.id}`}
                onClick={() => onViewChange(item.id)}
                className={`${calSegItem} px-2.5 sm:px-3 ${active ? calSegItemActive : calSegItemIdle}`}
              >
                {t(item.labelKey)}
              </Button>
            );
          })}
        </div>

        <div className="relative" ref={moreRef}>
          {/* Native trigger keeps a DOM ref for the dismiss/focus-return contract. */}
          <Button
            asChild
            size="icon"
            variant="outline"
            className={`${calSecondaryBtn} w-8 px-0`}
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
              className="absolute right-0 z-30 mt-1 min-w-44 rounded-lg border border-[var(--um-border)] bg-[var(--um-surface)] p-1 text-[var(--um-ink)] shadow-[var(--um-shadow-card)]"
            >
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] hover:bg-[var(--um-row-hover)]"
                onClick={() => {
                  setMoreOpen(false);
                  onImport();
                }}
              >
                <Upload className="h-3.5 w-3.5" />
                {t("webmail_next.calendar_import_btn")}
              </button>
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] hover:bg-[var(--um-row-hover)]"
                onClick={() => {
                  setMoreOpen(false);
                  onExport();
                }}
              >
                <Download className="h-3.5 w-3.5" />
                {t("webmail_next.calendar_export_ics")}
              </button>
              <div className="my-1 border-t border-[var(--um-border)]" />
              {(["monday", "sunday"] as const).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  role="menuitemradio"
                  aria-checked={weekStartsOn === opt}
                  data-testid={`btn-week-start-${opt}`}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] hover:bg-[var(--um-row-hover)]"
                  onClick={() => onWeekStartsOnChange(opt)}
                >
                  {t(
                    opt === "monday"
                      ? "webmail_next.calendar_week_mon"
                      : "webmail_next.calendar_week_sun",
                  )}
                </button>
              ))}
              <Link
                to="/workspace/trash?kind=event"
                role="menuitem"
                data-testid="calendar-trash-link"
                className="flex items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
                onClick={() => setMoreOpen(false)}
              >
                <Trash2 className="h-3.5 w-3.5" />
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
          className={`${calPrimaryBtn} px-2.5 sm:px-3`}
        >
          <Plus className="h-3.5 w-3.5 sm:mr-1.5" />
          <span className="hidden sm:inline">
            {t("webmail_next.calendar_new_event")}
          </span>
        </Button>
      </div>
    </header>
  );
}
