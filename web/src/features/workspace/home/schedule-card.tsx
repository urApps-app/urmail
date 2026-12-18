import { Link } from "react-router-dom";
import { Calendar, Plus } from "lucide-react";
import type { MailboxEvent } from "@/features/mailbox/mailbox-api";
import type { CoreHomeWidgetDefinition } from "@/features/workspace/home/workspace-home-widgets";
import { formatH23Date, formatH23TimeShort } from "@/lib/format-h23";
import { cn } from "@/lib/utils";
import {
  btnSecondary,
  ListSkeleton,
  PaperCard,
  rowLinkClass,
  SectionError,
  WidgetEmptyState,
  type HomeTFn,
} from "./home-widget-chrome";

export function makeScheduleWidget(input: {
  events: MailboxEvent[];
  incomplete?: boolean;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  startOfToday: Date;
  startOfTomorrow: Date;
  t: HomeTFn;
}): CoreHomeWidgetDefinition {
  const { events, loading, error, onRetry, startOfToday, startOfTomorrow, t } =
    input;

  const formatEventDayLabel = (startsAt: string) => {
    const start = new Date(startsAt);
    if (Number.isNaN(start.getTime())) return "—";
    const startDay = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate(),
    ).getTime();
    if (startDay === startOfToday.getTime()) {
      return t("workspace.home.today_label");
    }
    if (startDay === startOfTomorrow.getTime()) {
      return t("workspace.home.tomorrow_label");
    }
    const full = formatH23Date(start);
    if (start.getFullYear() === startOfToday.getFullYear()) {
      return full.slice(5);
    }
    return full;
  };

  return {
    id: "core:upcoming-events",
    titleKey: "workspace.home.section_schedule",
    icon: <Calendar className="h-3.5 w-3.5" />,
    defaultSize: "1x1",
    defaultEnabled: true,
    defaultConfig: { limit: 6, days_ahead: 3 },
    configSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          title_key: "workspace.home.widget_opt_limit",
          minimum: 1,
          maximum: 20,
          default: 6,
        },
        days_ahead: {
          type: "number",
          title_key: "workspace.home.widget_opt_days_ahead",
          minimum: 1,
          maximum: 14,
          default: 3,
        },
      },
    },
    render: ({ config }) => {
      const limit =
        typeof config.limit === "number" && config.limit > 0
          ? Math.min(20, config.limit)
          : 6;
      const daysAhead =
        typeof config.days_ahead === "number" && config.days_ahead > 0
          ? config.days_ahead
          : 3;
      const cutoffMs =
        startOfToday.getTime() + (daysAhead + 1) * 24 * 60 * 60 * 1000;
      const items = events
        .filter((ev) => {
          const ms = new Date(ev.starts_at).getTime();
          return Number.isNaN(ms) || ms < cutoffMs;
        })
        .slice(0, limit);

      return (
        <PaperCard
          testId="section-schedule"
          title={t("workspace.home.section_schedule")}
          linkTo="/workspace/calendar"
          linkLabel={t("workspace.home.view_all")}
        >
          {input.incomplete && (
            <p role="alert" className="text-xs text-[var(--um-danger-text)]">
              {t("workspace.calendar.incomplete")}
            </p>
          )}
          {loading ? (
            <ListSkeleton rows={3} />
          ) : error ? (
            <SectionError testId="schedule-error" onRetry={onRetry} />
          ) : items.length === 0 && !input.incomplete ? (
            <WidgetEmptyState
              icon={<Calendar className="h-5 w-5" />}
              title={t("workspace.home.empty_schedule")}
              action={
                <Link
                  to="/workspace/calendar?new=1"
                  data-testid="empty-schedule-new-event-btn"
                  className={btnSecondary}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t("workspace.home.quick_new_event")}
                </Link>
              }
            />
          ) : (
            <ul>
              {items.map((ev) => {
                const startMs = new Date(ev.starts_at).getTime();
                const isToday =
                  !Number.isNaN(startMs) &&
                  startMs >= startOfToday.getTime() &&
                  startMs < startOfTomorrow.getTime();
                return (
                  <li
                    key={`${ev.id}:${ev.starts_at}`}
                    className="border-b border-[var(--um-border)] last:border-b-0"
                  >
                    <Link
                      to={`/workspace/calendar?event=${ev.id}&date=${ev.starts_at.slice(0, 10)}`}
                      data-testid={`schedule-event-item-${ev.id}`}
                      className={cn(rowLinkClass, "items-baseline gap-3")}
                    >
                      <span
                        className={cn(
                          "flex min-w-[64px] shrink-0 items-center gap-1.5 whitespace-nowrap text-xs tabular-nums",
                          isToday
                            ? "font-medium text-[var(--um-ink)]"
                            : "text-[var(--um-ink-muted)]",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "h-1.5 w-1.5 shrink-0 rounded-full",
                            isToday
                              ? "bg-[var(--um-ink)]"
                              : "bg-[var(--um-border-strong)]",
                          )}
                        />
                        <span>{formatEventDayLabel(ev.starts_at)}</span>
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium text-[var(--um-ink)]">
                          {ev.summary}
                        </p>
                        <p className="mt-0.5 text-xs tabular-nums text-[var(--um-ink-muted)]">
                          {formatH23TimeShort(ev.starts_at)} –{" "}
                          {formatH23TimeShort(ev.ends_at)}
                        </p>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </PaperCard>
      );
    },
  };
}
