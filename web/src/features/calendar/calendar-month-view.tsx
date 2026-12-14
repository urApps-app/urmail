import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { MapPin, Plus, Repeat, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  vellumCard,
  wsBadgeNeutral,
  wsBtnPrimarySm,
} from "@/features/workspace/components/vellum";
import {
  addDaysLocal,
  type CalendarOccurrence,
  diffCalendarDays,
  formatLocalDateKey,
  getMonthGridDays,
  getWeekdayHeaderKeys,
  isSameLocalDay,
  safeFormatDate,
  shiftDateByLocalDays,
  startOfDayLocal,
  type WeekStartDay,
} from "./calendar-utils";
import { calPopoverContent, eventSoftBackground } from "./calendar-styles";

interface CalendarMonthViewProps {
  anchorDate: Date;
  occurrences: CalendarOccurrence[];
  weekStartsOn?: WeekStartDay;
  onCreateAtDate: (date: Date) => void;
  onSelectOccurrence: (occ: CalendarOccurrence) => void;
  onDoubleClickOccurrence?: (occ: CalendarOccurrence) => void;
  onRescheduleOccurrence: (
    occ: CalendarOccurrence,
    newStartMs: number,
    newEndMs: number,
  ) => void;
  /** Key of the occurrence currently previewed (rendered as a paper card). */
  selectedKey?: string | null;
}

const MAX_VISIBLE_PER_DAY = 3;
const COMPACT_MEDIA_QUERY = "(max-width: 767px)";

function readIsCompactViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(COMPACT_MEDIA_QUERY).matches;
  }
  return window.innerWidth < 768;
}

function useIsCompactViewport(): boolean {
  const [isCompact, setIsCompact] = useState(readIsCompactViewport);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia(COMPACT_MEDIA_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      setIsCompact(event.matches);
    };
    setIsCompact(mq.matches);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return isCompact;
}

interface SpanBar {
  occ: CalendarOccurrence;
  startCol: number;
  endCol: number;
  continuesLeft: boolean;
  continuesRight: boolean;
  lane: number;
}

function isMultiDayOrAllDay(occ: CalendarOccurrence): boolean {
  if (occ.allDay) return true;
  const start = new Date(occ.startMs);
  const endInclusive = new Date(Math.max(occ.startMs, occ.endMs - 1));
  return !isSameLocalDay(start, endInclusive);
}

export function CalendarMonthView({
  anchorDate,
  occurrences,
  weekStartsOn = "monday",
  onCreateAtDate,
  onSelectOccurrence,
  onDoubleClickOccurrence,
  onRescheduleOccurrence,
  selectedKey = null,
}: CalendarMonthViewProps) {
  const { t, i18n } = useTranslation();
  const isCompact = useIsCompactViewport();
  const [draggedOcc, setDraggedOcc] = useState<CalendarOccurrence | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [morePopoverDayKey, setMorePopoverDayKey] = useState<string | null>(
    null,
  );
  const [selectedMobileDay, setSelectedMobileDay] = useState<Date>(anchorDate);

  useEffect(() => {
    setSelectedMobileDay(anchorDate);
  }, [anchorDate]);

  const days = getMonthGridDays(anchorDate, weekStartsOn);
  const weekdayHeaderKeys = getWeekdayHeaderKeys(weekStartsOn);
  const today = new Date();
  const weekRows = useMemo(() => {
    const rows: Date[][] = [];
    for (let i = 0; i < days.length; i += 7) {
      rows.push(days.slice(i, i + 7));
    }
    return rows;
  }, [days]);

  const formatTimeShort = (ms: number) =>
    safeFormatDate(ms, i18n.language, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

  const eventsForDay = (day: Date) => {
    const dayStart = startOfDayLocal(day).getTime();
    const dayEnd = addDaysLocal(startOfDayLocal(day), 1).getTime();
    return occurrences.filter(
      (occ) => occ.startMs < dayEnd && occ.endMs > dayStart,
    );
  };

  const singleDayTimedForDay = (day: Date) => {
    const dayStart = startOfDayLocal(day).getTime();
    const dayEnd = addDaysLocal(startOfDayLocal(day), 1).getTime();
    return occurrences.filter(
      (occ) =>
        !isMultiDayOrAllDay(occ) &&
        occ.startMs < dayEnd &&
        occ.endMs > dayStart,
    );
  };

  const computeWeekSpans = (weekDays: Date[]): SpanBar[] => {
    const weekStartMs = startOfDayLocal(weekDays[0]).getTime();
    const weekEndMs = addDaysLocal(startOfDayLocal(weekDays[6]), 1).getTime();
    const matching = occurrences.filter(
      (occ) =>
        isMultiDayOrAllDay(occ) &&
        occ.startMs < weekEndMs &&
        occ.endMs > weekStartMs,
    );

    const laneEnds: number[] = [];
    const bars: SpanBar[] = [];

    for (const occ of matching) {
      let startCol = 0;
      for (let c = 0; c < 7; c++) {
        const cEnd = addDaysLocal(startOfDayLocal(weekDays[c]), 1).getTime();
        if (occ.startMs < cEnd) {
          startCol = c;
          break;
        }
      }
      let endCol = 6;
      for (let c = 6; c >= 0; c--) {
        const cStart = startOfDayLocal(weekDays[c]).getTime();
        if (occ.endMs > cStart) {
          endCol = c;
          break;
        }
      }
      if (endCol < startCol) continue;

      let lane = laneEnds.findIndex((end) => end < startCol);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(endCol);
      } else {
        laneEnds[lane] = endCol;
      }

      bars.push({
        occ,
        startCol,
        endCol,
        continuesLeft: occ.startMs < weekStartMs,
        continuesRight: occ.endMs > weekEndMs,
        lane,
      });
    }
    return bars;
  };

  const handleDropOnDay = (targetDay: Date) => {
    setDragOverKey(null);
    if (!draggedOcc) return;
    const origStartDate = startOfDayLocal(new Date(draggedOcc.startMs));
    const targetStartDate = startOfDayLocal(targetDay);
    const dayDeltaDays = diffCalendarDays(origStartDate, targetStartDate);
    setDraggedOcc(null);
    if (dayDeltaDays === 0) return;

    if (draggedOcc.allDay) {
      const deltaMs = dayDeltaDays * 86400000;
      onRescheduleOccurrence(
        draggedOcc,
        draggedOcc.startMs + deltaMs,
        draggedOcc.endMs + deltaMs,
      );
      return;
    }

    const newStart = shiftDateByLocalDays(
      new Date(draggedOcc.startMs),
      dayDeltaDays,
    );
    const newEnd = shiftDateByLocalDays(
      new Date(draggedOcc.endMs),
      dayDeltaDays,
    );
    onRescheduleOccurrence(draggedOcc, newStart.getTime(), newEnd.getTime());
  };

  // Mobile (<768px): compact dot-indicator month grid + readable selected-day agenda below
  if (isCompact) {
    const selectedDayKey = formatLocalDateKey(selectedMobileDay);
    const selectedDayEvents = eventsForDay(selectedMobileDay);
    const selectedDayHeading = safeFormatDate(
      selectedMobileDay,
      i18n.language,
      {
        month: "long",
        day: "numeric",
        weekday: "short",
      },
    );

    return (
      <div
        data-testid="calendar-month-view"
        className="flex flex-1 flex-col overflow-hidden bg-[var(--um-surface)]"
      >
        {/* Weekday headers */}
        <div className="grid shrink-0 grid-cols-7 border-b border-[var(--um-border)] bg-[var(--um-surface-subtle)]">
          {weekdayHeaderKeys.map((key) => (
            <div
              key={key}
              className="py-1.5 text-center text-[11px] font-medium text-[var(--um-ink-muted)]"
            >
              {t(key)}
            </div>
          ))}
        </div>

        {/* Compact dot-indicator month grid */}
        <div className="shrink-0 border-b border-[var(--um-border)] bg-[var(--um-surface)] px-1 py-1">
          {weekRows.map((weekDays, weekIdx) => (
            <div
              key={formatLocalDateKey(weekDays[0]) || weekIdx}
              className="grid grid-cols-7"
            >
              {weekDays.map((day) => {
                const key = formatLocalDateKey(day);
                const inMonth = day.getMonth() === anchorDate.getMonth();
                const isToday = isSameLocalDay(day, today);
                const isSelected = key === selectedDayKey;
                const dayEvents = eventsForDay(day);
                const dots = dayEvents.slice(0, 3);
                const extraCount = dayEvents.length - dots.length;

                return (
                  <button
                    key={key}
                    type="button"
                    data-testid={`month-day-${key}`}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedMobileDay(day)}
                    className={`ws-press relative flex h-11 flex-col items-center justify-start rounded-[var(--um-radius-md)] pt-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] ${
                      isSelected && !isToday
                        ? "bg-[var(--um-nav-active)]"
                        : "hover:bg-[var(--um-row-hover)]"
                    }`}
                  >
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs leading-none tabular-nums ${
                        isToday
                          ? "bg-[var(--um-cta)] font-semibold text-[var(--um-cta-foreground)]"
                          : isSelected
                            ? "font-semibold text-[var(--um-ink-emphasis)]"
                            : inMonth
                              ? "font-normal text-[var(--um-ink)]"
                              : "font-normal text-[var(--um-ink-muted)]"
                      }`}
                    >
                      {day.getDate()}
                    </span>
                    <span className="mt-1 flex h-2 items-center justify-center gap-0.5">
                      {dots.map((occ) => (
                        <span
                          key={occ.key}
                          aria-hidden="true"
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: occ.color }}
                        />
                      ))}
                      {extraCount > 0 && (
                        <span className="text-[9px] font-medium leading-none tabular-nums text-[var(--um-ink-muted)]">
                          +{extraCount}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        {/* Selected-day readable agenda */}
        <div
          data-testid="calendar-mobile-day-agenda"
          className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--um-ground)] px-3 py-3"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="truncate text-[13.5px] font-semibold text-[var(--um-ink-emphasis)]">
                {selectedDayHeading}
              </h3>
              <span className={wsBadgeNeutral}>{selectedDayEvents.length}</span>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => onCreateAtDate(selectedMobileDay)}
              className={`${wsBtnPrimarySm} h-7 gap-1 px-2.5 text-xs shadow-none`}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t("webmail_next.calendar_new_event")}</span>
            </Button>
          </div>

          {selectedDayEvents.length === 0 ? (
            <div
              className={`${vellumCard} flex flex-1 flex-col items-center justify-center px-4 py-8 text-center text-xs text-[var(--um-ink-muted)]`}
            >
              {t("people.events_empty")}
            </div>
          ) : (
            <ul
              className={`${vellumCard} divide-y divide-[var(--um-border)] overflow-hidden`}
            >
              {selectedDayEvents.map((occ) => {
                const attendeeCount = occ.event.attendees?.length ?? 0;
                const timeText = occ.allDay
                  ? t("people.all_day")
                  : `${formatTimeShort(occ.startMs)} – ${formatTimeShort(occ.endMs)}`;
                return (
                  <li key={occ.key}>
                    <button
                      type="button"
                      data-testid={`month-event-${occ.event.id}`}
                      onClick={() => onSelectOccurrence(occ)}
                      className={`ws-press flex w-full items-start gap-3 px-3.5 py-3 text-left transition-colors ${
                        selectedKey === occ.key
                          ? "bg-[var(--um-surface-subtle)]"
                          : "hover:bg-[var(--um-row-hover)]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="mt-0.5 h-9 w-[3px] shrink-0 rounded-full"
                        style={{ backgroundColor: occ.color }}
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5 text-[11.5px] tabular-nums text-[var(--um-ink-muted)]">
                          <span>{timeText}</span>
                          {occ.isRecurring && (
                            <Repeat className="h-3 w-3 shrink-0" />
                          )}
                          {attendeeCount > 0 && (
                            <span className="inline-flex items-center gap-0.5">
                              <Users className="h-3 w-3 shrink-0" />
                              <span>{attendeeCount}</span>
                            </span>
                          )}
                        </div>
                        <p className="break-words text-[13.5px] font-medium leading-snug text-[var(--um-ink)]">
                          {occ.summary}
                        </p>
                        {occ.location && (
                          <p className="flex items-center gap-1 truncate text-xs text-[var(--um-ink-muted)]">
                            <MapPin className="h-3 w-3 shrink-0" />
                            <span className="truncate">{occ.location}</span>
                          </p>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    );
  }

  // Desktop (>=768px): full 7-column spanning grid
  return (
    <div
      data-testid="calendar-month-view"
      className="flex flex-1 flex-col overflow-hidden bg-[var(--um-surface)]"
    >
      {/* Weekday headers */}
      <div className="grid grid-cols-7 border-b border-[var(--um-border)] bg-[var(--um-surface-subtle)]">
        {weekdayHeaderKeys.map((key) => (
          <div
            key={key}
            className="border-r border-[var(--um-border)] px-2 py-2 text-center text-[11.5px] font-medium tracking-[0.03em] text-[var(--um-ink-muted)] last:border-r-0"
          >
            {t(key)}
          </div>
        ))}
      </div>

      {/* Month grid */}
      <div className="flex flex-1 flex-col overflow-y-auto">
        {weekRows.map((weekDays, weekIdx) => {
          const spanBars = computeWeekSpans(weekDays);
          const visibleSpans = spanBars.filter((b) => b.lane < 2);
          const maxSpanLanes =
            visibleSpans.length > 0
              ? Math.max(...visibleSpans.map((b) => b.lane)) + 1
              : 0;

          return (
            <div
              key={formatLocalDateKey(weekDays[0]) || weekIdx}
              className="relative grid min-h-[112px] flex-1 grid-cols-7"
            >
              {/* Multi-day & all-day spanning bars overlay */}
              {maxSpanLanes > 0 && (
                <div
                  className="pointer-events-none absolute left-0 right-0 top-8 z-10 grid grid-cols-7 gap-y-0.5 px-0.5"
                  style={{ gridAutoRows: "20px" }}
                >
                  {visibleSpans.map((bar) => (
                    <Button
                      key={`${bar.occ.key}-w${weekIdx}`}
                      type="button"
                      variant="ghost"
                      draggable
                      data-testid={`month-event-${bar.occ.event.id}`}
                      onDragStart={(e) => {
                        e.stopPropagation();
                        setDraggedOcc(bar.occ);
                        e.dataTransfer?.setData("text/plain", bar.occ.key);
                      }}
                      onDragEnd={() => {
                        setDraggedOcc(null);
                        setDragOverKey(null);
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectOccurrence(bar.occ);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        onDoubleClickOccurrence?.(bar.occ);
                      }}
                      className={`ws-press pointer-events-auto mx-0.5 flex h-5 items-center justify-start gap-1 truncate px-1.5 py-0 text-left text-[11.5px] font-medium text-[var(--um-ink)] transition-shadow hover:text-[var(--um-ink)] ${
                        bar.continuesLeft
                          ? "rounded-l-none"
                          : "rounded-l-[var(--um-radius-sm)] border-l-2"
                      } ${bar.continuesRight ? "rounded-r-none" : "rounded-r-[var(--um-radius-sm)]"} ${
                        selectedKey === bar.occ.key
                          ? "shadow-[var(--um-shadow-card)] ring-1 ring-[var(--um-border-strong)]"
                          : ""
                      }`}
                      style={{
                        gridColumn: `${bar.startCol + 1} / span ${bar.endCol - bar.startCol + 1}`,
                        gridRow: bar.lane + 1,
                        backgroundColor:
                          selectedKey === bar.occ.key
                            ? "var(--um-surface)"
                            : eventSoftBackground(bar.occ.color),
                        borderLeftColor: bar.occ.color,
                      }}
                    >
                      {!bar.occ.allDay && !bar.continuesLeft && (
                        <span className="hidden shrink-0 text-[10px] tabular-nums text-[var(--um-ink-secondary)] md:inline">
                          {formatTimeShort(bar.occ.startMs)}
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate">
                        {bar.occ.summary}
                      </span>
                      {bar.occ.isRecurring && (
                        <Repeat className="h-2.5 w-2.5 shrink-0 text-[var(--um-ink-muted)]" />
                      )}
                    </Button>
                  ))}
                </div>
              )}

              {weekDays.map((day, colIdx) => {
                const key = formatLocalDateKey(day);
                const inMonth = day.getMonth() === anchorDate.getMonth();
                const isToday = isSameLocalDay(day, today);
                const allDayEvents = eventsForDay(day);
                const timedSingleEvents = singleDayTimedForDay(day);
                const spansInCol = visibleSpans.filter(
                  (b) => colIdx >= b.startCol && colIdx <= b.endCol,
                ).length;
                const maxTimedVisible = Math.max(
                  0,
                  MAX_VISIBLE_PER_DAY - spansInCol,
                );
                const visible = timedSingleEvents.slice(0, maxTimedVisible);
                const hiddenSpans = spanBars.filter(
                  (b) =>
                    b.lane >= 2 && colIdx >= b.startCol && colIdx <= b.endCol,
                ).length;
                const hiddenCount =
                  timedSingleEvents.length - visible.length + hiddenSpans;
                const isDragOver = dragOverKey === key;

                return (
                  <div
                    key={key}
                    data-testid={`month-day-${key}`}
                    onClick={() => {
                      setMorePopoverDayKey(null);
                      onCreateAtDate(day);
                    }}
                    onDragOver={(e) => {
                      if (!draggedOcc) return;
                      e.preventDefault();
                      if (dragOverKey !== key) setDragOverKey(key);
                    }}
                    onDragLeave={() => {
                      if (dragOverKey === key) setDragOverKey(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropOnDay(day);
                    }}
                    className={`relative flex cursor-pointer flex-col border-b border-r border-[var(--um-border)] p-1.5 transition-colors last:border-r-0 ${
                      isDragOver
                        ? "bg-[var(--um-surface-muted)]"
                        : inMonth
                          ? "bg-[var(--um-surface)] hover:bg-[var(--um-row-hover)]"
                          : "bg-[var(--um-surface-subtle)] hover:bg-[var(--um-row-hover)]"
                    }`}
                  >
                    <div className="mb-1 flex items-center justify-between">
                      <span
                        className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-medium tabular-nums ${
                          isToday
                            ? "bg-[var(--um-cta)] font-semibold text-[var(--um-cta-foreground)]"
                            : inMonth
                              ? "text-[var(--um-ink)]"
                              : "text-[var(--um-ink-muted)]"
                        }`}
                      >
                        {day.getDate()}
                      </span>
                    </div>

                    {maxSpanLanes > 0 && (
                      <div
                        aria-hidden="true"
                        style={{ height: `${maxSpanLanes * 22}px` }}
                        className="shrink-0"
                      />
                    )}

                    <div className="flex flex-1 flex-col gap-1 overflow-hidden">
                      {visible.map((occ) => (
                        <Button
                          key={occ.key}
                          type="button"
                          variant="ghost"
                          draggable
                          data-testid={`month-event-${occ.event.id}`}
                          onDragStart={(e) => {
                            e.stopPropagation();
                            setDraggedOcc(occ);
                            e.dataTransfer?.setData("text/plain", occ.key);
                          }}
                          onDragEnd={() => {
                            setDraggedOcc(null);
                            setDragOverKey(null);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectOccurrence(occ);
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            onDoubleClickOccurrence?.(occ);
                          }}
                          className={`ws-press group flex h-auto w-full items-center justify-start gap-1 rounded-[var(--um-radius-sm)] border-l-2 px-1.5 py-0.5 text-left text-[11.5px] font-normal leading-tight text-[var(--um-ink)] transition-shadow hover:text-[var(--um-ink)] hover:shadow-[var(--um-shadow-card)] ${
                            selectedKey === occ.key
                              ? "shadow-[var(--um-shadow-card)] ring-1 ring-[var(--um-border-strong)]"
                              : ""
                          }`}
                          style={{
                            backgroundColor:
                              selectedKey === occ.key
                                ? "var(--um-surface)"
                                : eventSoftBackground(occ.color),
                            borderLeftColor: occ.color,
                          }}
                        >
                          <span className="hidden shrink-0 text-[10px] tabular-nums text-[var(--um-ink-secondary)] md:inline">
                            {formatTimeShort(occ.startMs)}
                          </span>
                          <span className="min-w-0 flex-1 truncate font-medium">
                            {occ.summary}
                          </span>
                          {occ.isRecurring && (
                            <Repeat className="h-2.5 w-2.5 shrink-0 opacity-75" />
                          )}
                        </Button>
                      ))}

                      {hiddenCount > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          data-testid={`month-more-${key}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMorePopoverDayKey((prev) =>
                              prev === key ? null : key,
                            );
                          }}
                          className="h-auto w-full justify-start rounded px-1.5 py-0.5 text-left text-[11px] font-medium text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]"
                        >
                          {t("webmail_next.calendar_more_events", {
                            count: hiddenCount,
                          })}
                        </Button>
                      )}
                    </div>

                    {/* +N more popover */}
                    {morePopoverDayKey === key && (
                      <div
                        data-testid={`month-more-popover-${key}`}
                        onClick={(e) => e.stopPropagation()}
                        className={`absolute left-1 right-1 top-8 z-30 p-2 ${calPopoverContent}`}
                      >
                        <div className="mb-1.5 flex items-center justify-between border-b border-[var(--um-border)] pb-1">
                          <span className="text-xs font-semibold text-[var(--um-ink)]">
                            {safeFormatDate(day, i18n.language, {
                              month: "short",
                              day: "numeric",
                            })}
                          </span>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label={t("action.close")}
                            onClick={() => setMorePopoverDayKey(null)}
                            className="h-5 w-5 rounded p-0.5 text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)]"
                          >
                            <X className="h-3 w-3" />
                          </Button>
                        </div>
                        <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                          {allDayEvents.map((occ) => (
                            <Button
                              key={occ.key}
                              type="button"
                              variant="ghost"
                              onClick={() => {
                                setMorePopoverDayKey(null);
                                onSelectOccurrence(occ);
                              }}
                              onDoubleClick={() => {
                                setMorePopoverDayKey(null);
                                onDoubleClickOccurrence?.(occ);
                              }}
                              className="flex h-auto w-full items-center justify-start gap-1 rounded-md border-l-2 px-1.5 py-1 text-left text-[11px] font-normal text-[var(--um-ink)] hover:text-[var(--um-ink)] hover:shadow-[var(--um-shadow-card)]"
                              style={{
                                backgroundColor: eventSoftBackground(occ.color),
                                borderLeftColor: occ.color,
                              }}
                            >
                              {!occ.allDay && (
                                <span className="hidden shrink-0 text-[10px] tabular-nums text-[var(--um-ink-secondary)] md:inline">
                                  {formatTimeShort(occ.startMs)}
                                </span>
                              )}
                              <span className="min-w-0 flex-1 truncate font-medium">
                                {occ.summary}
                              </span>
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
