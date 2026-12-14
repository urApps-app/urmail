import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatH23DateTime } from "@/lib/format-h23";
import { cn } from "@/lib/utils";
import { wsBadgeNeutral, wsIconBtn } from "./components/vellum";

export interface NotificationFeedItem {
  id: number;
  source_app?: string;
  type_id: string;
  title_key: string;
  body_key?: string;
  params: Record<string, unknown>;
  link?: string;
  created_unix: number;
  read_unix?: number;
}

const CORE_SOURCE_KEYS: Record<string, string> = {
  "core:mail": "workspace.notifications.source.mail",
  "core:calendar": "workspace.notifications.source.calendar",
  "core:tasks": "workspace.notifications.source.tasks",
  "core:notes": "workspace.notifications.source.notes",
  "core:security": "workspace.notifications.source.security",
};

function humanizeSource(source: string): string {
  const raw = source
    .replace(/^(plugin:|local\.)/, "")
    .replace(/[-_.]+/g, " ")
    .trim();
  if (!raw) return source;
  return raw.replace(/\b\p{L}/gu, (char) => char.toLocaleUpperCase());
}

export function NotificationRow({
  item,
  onMark,
}: {
  item: NotificationFeedItem;
  onMark: (id: number) => void;
}) {
  const { t } = useTranslation();
  const sourceKey = item.source_app
    ? CORE_SOURCE_KEYS[item.source_app]
    : undefined;
  const sourceName = item.source_app
    ? sourceKey
      ? t(sourceKey)
      : humanizeSource(item.source_app)
    : "";

  return (
    <li
      className={cn(
        "group flex items-start justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-[var(--um-row-hover)]",
        !item.read_unix && "bg-[var(--um-surface-subtle)]",
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span
          aria-hidden="true"
          data-testid={
            item.read_unix ? undefined : `notification-unread-dot-${item.id}`
          }
          className={cn(
            "mt-[7px] h-2 w-2 shrink-0 rounded-full",
            item.read_unix ? "bg-transparent" : "bg-[var(--brand-primary)]",
          )}
        />
        <div className="min-w-0 space-y-1">
          <div
            className={
              item.read_unix
                ? "text-[13.5px] leading-snug text-[var(--um-ink-secondary)]"
                : "text-[13.5px] font-semibold leading-snug text-[var(--um-ink-emphasis)]"
            }
          >
            {item.link ? (
              <Link
                to={item.link}
                className="underline-offset-4 hover:underline"
                onClick={() => {
                  if (!item.read_unix) onMark(item.id);
                }}
              >
                {t(item.title_key, {
                  replace: item.params,
                  defaultValue: item.type_id,
                })}
              </Link>
            ) : (
              t(item.title_key, {
                replace: item.params,
                defaultValue: item.type_id,
              })
            )}
          </div>
          {item.body_key && (
            <p className="text-[13px] leading-relaxed text-[var(--um-ink-secondary)]">
              {t(item.body_key, { replace: item.params })}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {item.source_app && (
              <span
                data-testid={`notification-source-${item.id}`}
                className={wsBadgeNeutral}
              >
                {t("workspace.notifications.source_from", {
                  source: sourceName,
                })}
              </span>
            )}
            <time
              dateTime={new Date(item.created_unix * 1000).toISOString()}
              className="text-xs tabular-nums text-[var(--um-ink-muted)]"
            >
              {formatH23DateTime(item.created_unix)}
            </time>
          </div>
        </div>
      </div>
      {!item.read_unix && (
        <Button
          variant="ghost"
          size="sm"
          className={cn(wsIconBtn, "h-9 w-9 p-0")}
          aria-label={t("workspace.notifications.mark")}
          title={t("workspace.notifications.mark")}
          onClick={() => onMark(item.id)}
        >
          <Check className="h-4 w-4" />
        </Button>
      )}
    </li>
  );
}
