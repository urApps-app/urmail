import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Link2,
  Lock,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import {
  vellumCard,
  vellumNavItem,
  wsBadgeWarning,
  wsBtnSecondarySm,
} from "@/features/workspace/components/vellum";
import type {
  CalendarDraft,
  MailboxCalendar,
} from "@/features/mailbox/mailbox-people-api";
import {
  addMonthsLocal,
  CALENDAR_COLORS,
  COMMON_TIMEZONES,
  formatLocalDateKey,
  getLocalTimezone,
  getMonthGridDays,
  getWeekdayHeaderKeys,
  isSameLocalDay,
  safeFormatDate,
  type WeekStartDay,
} from "./calendar-utils";
import {
  calDangerBtn,
  calDialogContent,
  calDialogFooter,
  calDialogHeader,
  calDialogTitle,
  calInput,
  calInputSm,
  calLabel,
  calPrimaryBtn,
  calSecondaryBtn,
  calSectionTitle,
} from "./calendar-styles";

interface CalendarSidebarProps {
  selectedDate: Date;
  onSelectDate: (date: Date) => void;
  calendars: MailboxCalendar[];
  visibleCalendarIds: Set<number>;
  readOnlyCalendarIds?: Set<number>;
  onToggleCalendar: (id: number) => void;
  onCreateCalendar: (draft: CalendarDraft) => Promise<void>;
  onUpdateCalendar: (id: number, draft: CalendarDraft) => Promise<void>;
  onDeleteCalendar: (id: number) => Promise<void>;
  weekStartsOn?: WeekStartDay;
  eventDateKeys?: Set<string>;
  busy?: boolean;
  onClose?: () => void;
}

export function CalendarSidebar({
  selectedDate,
  onSelectDate,
  calendars,
  visibleCalendarIds,
  readOnlyCalendarIds,
  onToggleCalendar,
  onCreateCalendar,
  onUpdateCalendar,
  onDeleteCalendar,
  weekStartsOn = "monday",
  eventDateKeys,
  busy = false,
  onClose,
}: CalendarSidebarProps) {
  const { t, i18n } = useTranslation();
  const apiError = useApiErrorMessage();
  const [miniMonth, setMiniMonth] = useState(
    () => new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1),
  );
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCal, setEditingCal] = useState<MailboxCalendar | null>(null);
  const [calName, setCalName] = useState("");
  const [calTimezone, setCalTimezone] = useState(getLocalTimezone);
  const [calColor, setCalColor] = useState<string>(CALENDAR_COLORS[0]);
  const [calSaving, setCalSaving] = useState(false);
  const [calError, setCalError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<MailboxCalendar | null>(
    null,
  );
  const [copiedCaldav, setCopiedCaldav] = useState(false);

  const caldavUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/caldav/`
      : "/caldav/";

  const handleCopyCaldav = async () => {
    try {
      await navigator.clipboard?.writeText(caldavUrl);
      setCopiedCaldav(true);
      window.setTimeout(() => setCopiedCaldav(false), 1800);
    } catch {
      // Clipboard unavailable in restricted/test contexts
    }
  };

  useEffect(() => {
    setMiniMonth(
      new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1),
    );
  }, [selectedDate]);

  const today = new Date();
  const miniDays = getMonthGridDays(miniMonth, weekStartsOn);
  const weekdayHeaderKeys = getWeekdayHeaderKeys(weekStartsOn);
  const miniTitle = safeFormatDate(miniMonth, i18n.language, {
    year: "numeric",
    month: "long",
  });

  const openCreateModal = () => {
    setEditingCal(null);
    setCalName("");
    setCalTimezone(getLocalTimezone());
    setCalColor(CALENDAR_COLORS[calendars.length % CALENDAR_COLORS.length]);
    setCalError("");
    setEditorOpen(true);
  };

  const openEditModal = (cal: MailboxCalendar) => {
    setEditingCal(cal);
    setCalName(cal.name);
    setCalTimezone(cal.timezone || getLocalTimezone());
    setCalColor(cal.color || CALENDAR_COLORS[0]);
    setCalError("");
    setEditorOpen(true);
  };

  const submitCalendar = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = calName.trim();
    if (!trimmed || calSaving) return;
    setCalSaving(true);
    setCalError("");
    try {
      const normalizedColor = /^#[0-9a-fA-F]{6}$/.test(calColor.trim())
        ? calColor.trim()
        : CALENDAR_COLORS[0];
      const draft: CalendarDraft = {
        name: trimmed,
        timezone: calTimezone.trim() || getLocalTimezone(),
        color: normalizedColor,
      };
      if (editingCal) {
        await onUpdateCalendar(editingCal.id, draft);
      } else {
        await onCreateCalendar(draft);
      }
      setEditorOpen(false);
    } catch (err) {
      setCalError(apiError(err));
    } finally {
      setCalSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || calSaving) return;
    setCalSaving(true);
    setCalError("");
    try {
      await onDeleteCalendar(deleteTarget.id);
      setDeleteTarget(null);
    } catch (err) {
      setCalError(apiError(err));
    } finally {
      setCalSaving(false);
    }
  };

  return (
    <>
      {onClose && (
        <div
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <aside
        data-testid="calendar-sidebar"
        className="fixed inset-y-0 left-0 z-50 flex w-72 shrink-0 flex-col gap-5 overflow-y-auto border-r border-[var(--um-border)] bg-[var(--um-sidebar)] p-3.5 shadow-[var(--ws-elev-drawer)] md:static md:w-[240px] md:shadow-none"
      >
        {/* Mini Calendar — fixed 28×28 square cells with absolute-positioned event dots */}
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[13px] font-semibold tracking-[-0.01em] text-[var(--um-ink-emphasis)] tabular-nums">
              {miniTitle}
            </span>
            <div className="flex items-center gap-0.5">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("workspace.calendar.mini_prev")}
                onClick={() => setMiniMonth((m) => addMonthsLocal(m, -1))}
                className="ws-press h-6 w-6 rounded-[var(--um-radius-sm)] text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("workspace.calendar.mini_next")}
                onClick={() => setMiniMonth((m) => addMonthsLocal(m, 1))}
                className="ws-press h-6 w-6 rounded-[var(--um-radius-sm)] text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-x-0.5 gap-y-1 text-center">
            {weekdayHeaderKeys.map((key) => (
              <div
                key={key}
                className="flex h-6 items-center justify-center text-[11px] font-medium text-[var(--um-ink-muted)]"
              >
                {t(key)}
              </div>
            ))}
            {miniDays.map((day) => {
              const inMonth = day.getMonth() === miniMonth.getMonth();
              const isToday = isSameLocalDay(day, today);
              const isSelected = isSameLocalDay(day, selectedDate);
              const key = formatLocalDateKey(day);
              const hasEvents = Boolean(eventDateKeys?.has(key));
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`mini-day-${key}`}
                  onClick={() => onSelectDate(day)}
                  className="ws-press group relative mx-auto flex h-8 w-7 flex-col items-center justify-start rounded-[var(--um-radius-md)] p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                >
                  <span
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-xs leading-none tabular-nums transition-colors ${
                      isToday
                        ? "bg-[var(--um-cta)] font-semibold text-[var(--um-cta-foreground)] group-hover:bg-[var(--um-cta-hover)]"
                        : isSelected
                          ? "bg-[var(--um-nav-active)] font-semibold text-[var(--um-ink-emphasis)]"
                          : inMonth
                            ? "font-normal text-[var(--um-ink)] group-hover:bg-[var(--um-row-hover)]"
                            : "font-normal text-[var(--um-ink-muted)] group-hover:bg-[var(--um-row-hover)]"
                    }`}
                  >
                    {day.getDate()}
                  </span>
                  {hasEvents && (
                    <span
                      aria-hidden="true"
                      data-testid={`mini-dot-${key}`}
                      className={`pointer-events-none absolute bottom-[1px] left-1/2 h-1 w-1 -translate-x-1/2 rounded-full ${
                        isToday
                          ? "bg-[var(--um-ink)]"
                          : inMonth
                            ? "bg-[var(--um-ink-secondary)]"
                            : "bg-[var(--um-ink-muted)]"
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* My Calendars */}
        <div className="space-y-2 border-t border-[var(--um-border)] pt-4">
          <div className="flex items-center justify-between px-1">
            <h3 className={calSectionTitle}>
              {t("webmail_next.calendar_my_calendars")}
            </h3>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              data-testid="btn-create-calendar"
              aria-label={t("webmail_next.calendar_create")}
              disabled={busy}
              onClick={openCreateModal}
              className="ws-press h-6 w-6 rounded-[var(--um-radius-sm)] text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]"
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
          </div>

          <ul className="space-y-0.5">
            {calendars.map((cal) => {
              const visible = visibleCalendarIds.has(cal.id);
              const isReadOnly = Boolean(readOnlyCalendarIds?.has(cal.id));
              const canDelete = calendars.length > 1 && !isReadOnly;
              const indicatorColor = cal.color || CALENDAR_COLORS[0];
              return (
                <li
                  key={cal.id}
                  data-testid={`sidebar-calendar-${cal.id}`}
                  className="group flex items-center justify-between gap-1.5 rounded-[var(--um-radius-md)] px-2 py-1.5 text-[13px] transition-colors hover:bg-[var(--um-row-hover)]"
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <Checkbox
                      checked={visible}
                      onCheckedChange={() => onToggleCalendar(cal.id)}
                      aria-label={cal.name}
                      className="sr-only"
                    />
                    <span
                      aria-hidden="true"
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors"
                      style={{
                        backgroundColor: visible
                          ? indicatorColor
                          : "transparent",
                        borderColor: indicatorColor,
                      }}
                    >
                      {visible && (
                        <Check className="h-3 w-3 text-[var(--um-cta-foreground)]" />
                      )}
                    </span>
                    <span className="truncate text-[var(--um-ink-secondary)] group-hover:text-[var(--um-ink)]">
                      {cal.name}
                    </span>
                    {isReadOnly && (
                      <span
                        title={t("workspace.dav.read_only")}
                        aria-label={t("workspace.dav.read_only")}
                        className={`${wsBadgeWarning} ml-auto shrink-0 px-1 py-0`}
                      >
                        <Lock className="h-2.5 w-2.5" />
                      </span>
                    )}
                  </label>

                  {!isReadOnly && (
                    <div className="flex items-center gap-0.5 opacity-100 transition-opacity focus-within:opacity-100 md:opacity-0 md:group-hover:opacity-100">
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={t("webmail_next.calendar_edit")}
                        onClick={() => openEditModal(cal)}
                        className="h-5 w-5 rounded-[var(--um-radius-sm)] p-1 text-[var(--um-ink-secondary)] hover:bg-[var(--um-surface-inset)] hover:text-[var(--um-ink)]"
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={t("webmail_next.calendar_delete")}
                        disabled={!canDelete || busy}
                        onClick={() => {
                          setCalError("");
                          setDeleteTarget(cal);
                        }}
                        className="h-5 w-5 rounded-[var(--um-radius-sm)] p-1 text-[var(--um-ink-secondary)] hover:bg-[var(--um-danger-fill-soft)] hover:text-[var(--um-danger-text)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        {/* Footer: Trash shortcut + CalDAV Sync URL Card */}
        <div className="mt-auto space-y-2.5 border-t border-[var(--um-border)] pt-3">
          <Link
            to="/workspace/trash?kind=event"
            data-testid="calendar-sidebar-trash-link"
            onClick={onClose}
            className={vellumNavItem}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Trash2 className="h-3.5 w-3.5 shrink-0 text-[var(--um-ink-muted)]" />
              <span className="truncate">{t("workspace.trash.title")}</span>
            </span>
          </Link>

          <div
            data-testid="calendar-caldav-card"
            className={`${vellumCard} space-y-2 p-3 text-xs`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-[var(--um-ink)]">
                <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--um-ink-muted)]" />
                <span className="truncate">
                  {t("webmail_next.calendar_caldav_title")}
                </span>
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="btn-copy-caldav-url"
                aria-label={t("webmail_next.calendar_copy_url")}
                onClick={() => void handleCopyCaldav()}
                className={`${wsBtnSecondarySm} h-6 shrink-0 gap-1 rounded-[var(--um-radius-sm)] px-2 text-[11px] shadow-none`}
              >
                {copiedCaldav ? (
                  <>
                    <Check className="h-3 w-3 text-[var(--um-success-text)]" />
                    <span>{t("webmail_next.calendar_copied")}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>{t("webmail_next.calendar_copy_url")}</span>
                  </>
                )}
              </Button>
            </div>
            <p className="truncate rounded-[var(--um-radius-sm)] bg-[var(--um-surface-subtle)] px-2 py-1 font-mono text-[11px] text-[var(--um-ink-muted)] select-all">
              {caldavUrl}
            </p>
          </div>
        </div>

        {/* Create / Edit Calendar Modal */}
        <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
          <DialogContent className={`sm:max-w-md ${calDialogContent}`}>
            <DialogHeader className={calDialogHeader}>
              <DialogTitle className={calDialogTitle}>
                {editingCal
                  ? t("webmail_next.calendar_edit")
                  : t("webmail_next.calendar_create")}
              </DialogTitle>
            </DialogHeader>
            <form onSubmit={submitCalendar} className="space-y-4 pt-4">
              <div className="space-y-4 px-5">
                <label className={`grid gap-1.5 ${calLabel}`}>
                  {t("webmail_next.calendar_name")}
                  <Input
                    value={calName}
                    onChange={(e) => setCalName(e.target.value)}
                    required
                    maxLength={120}
                    className={calInput}
                  />
                </label>

                <label className={`grid gap-1.5 ${calLabel}`}>
                  {t("people.timezone")}
                  <Input
                    value={calTimezone}
                    list="calendar-sidebar-timezones"
                    onChange={(e) => setCalTimezone(e.target.value)}
                    required
                    maxLength={100}
                    className={calInput}
                  />
                  <datalist id="calendar-sidebar-timezones">
                    {COMMON_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz} />
                    ))}
                  </datalist>
                </label>

                <div className="space-y-2">
                  <span className={`block ${calLabel}`}>
                    {t("webmail_next.calendar_color")}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {CALENDAR_COLORS.map((swatch) => (
                      <Button
                        key={swatch}
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={swatch}
                        onClick={() => setCalColor(swatch)}
                        className={`ws-press h-6 w-6 rounded-full border-2 p-0 transition-transform hover:bg-transparent ${
                          calColor.toLowerCase() === swatch.toLowerCase()
                            ? "scale-110 border-[var(--um-ink)]"
                            : "border-transparent"
                        }`}
                        style={{ backgroundColor: swatch }}
                      />
                    ))}
                    <Input
                      aria-label={t("webmail_next.calendar_color")}
                      value={calColor}
                      onChange={(e) => setCalColor(e.target.value)}
                      maxLength={7}
                      className={`${calInputSm} w-24 font-mono text-xs`}
                    />
                  </div>
                </div>

                {calError && (
                  <p
                    role="alert"
                    className="rounded-[var(--um-radius-md)] border border-[var(--um-danger-border)] bg-[var(--um-danger-fill-soft)] px-3 py-2 text-xs text-[var(--um-danger-text)]"
                  >
                    {calError}
                  </p>
                )}
              </div>

              <DialogFooter className={calDialogFooter}>
                <Button
                  type="button"
                  variant="outline"
                  disabled={calSaving}
                  onClick={() => setEditorOpen(false)}
                  className={calSecondaryBtn}
                >
                  {t("action.cancel")}
                </Button>
                <Button
                  type="submit"
                  disabled={calSaving || !calName.trim()}
                  className={calPrimaryBtn}
                >
                  {t("action.save")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* Delete Calendar Confirm Modal */}
        <Dialog
          open={Boolean(deleteTarget)}
          onOpenChange={(open) => {
            if (!open) {
              setCalError("");
              setDeleteTarget(null);
            }
          }}
        >
          <DialogContent className={`sm:max-w-md ${calDialogContent}`}>
            <DialogHeader className={calDialogHeader}>
              <DialogTitle className={calDialogTitle}>
                {t("webmail_next.calendar_delete")}
              </DialogTitle>
              <DialogDescription className="pt-1 text-[13px] text-[var(--um-ink-secondary)]">
                {deleteTarget
                  ? t("webmail_next.calendar_delete_confirm", {
                      name: deleteTarget.name,
                    })
                  : ""}
              </DialogDescription>
            </DialogHeader>
            {calError && (
              <p
                role="alert"
                className="mx-5 mt-3 rounded-[var(--um-radius-md)] border border-[var(--um-danger-border)] bg-[var(--um-danger-fill-soft)] px-3 py-2 text-xs text-[var(--um-danger-text)]"
              >
                {calError}
              </p>
            )}
            <DialogFooter className={`mt-4 ${calDialogFooter}`}>
              <Button
                type="button"
                variant="outline"
                disabled={calSaving}
                onClick={() => {
                  setCalError("");
                  setDeleteTarget(null);
                }}
                className={calSecondaryBtn}
              >
                {t("action.cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={calSaving}
                onClick={() => void confirmDelete()}
                className={calDangerBtn}
              >
                {t("action.delete")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </aside>
    </>
  );
}
