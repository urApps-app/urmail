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
  mail: "workspace.notifications.source.mail",
  calendar: "workspace.notifications.source.calendar",
  tasks: "workspace.notifications.source.tasks",
  notes: "workspace.notifications.source.notes",
  security: "workspace.notifications.source.security",
  contacts: "workspace.nav.contacts",
};

const CORE_NOTIFICATION_TYPE_KEYS: Record<string, string> = {
  "mail.received": "workspace.notifications.mail.received",
  "calendar.invitation": "workspace.notifications.calendar.invitation",
  "task.assigned": "workspace.notifications.task.assigned",
  "task.due": "workspace.notifications.task.due",
  "note.comment": "workspace.notifications.note.comment",
  "security.alert": "workspace.notifications.security.alert",
};

const RAW_KEY_PATTERN = /^[a-z0-9_]+(\.[a-z0-9_-]+)+$/i;

function resolveCoreSourceKey(source: string): string | undefined {
  const normalized = source
    .trim()
    .toLowerCase()
    .replace(/^core:/, "");
  return CORE_SOURCE_KEYS[normalized];
}

function humanizeSource(source: string): string {
  const raw = source
    .replace(/^(plugin:|core:|local\.)/, "")
    .replace(/[-_.]+/g, " ")
    .trim();
  if (!raw) return source;
  return raw.replace(/\b\p{L}/gu, (char) => char.toLocaleUpperCase());
}

function extractParamDetail(
  params: Record<string, unknown> | undefined,
): string {
  if (!params) return "";
  for (const key of ["title", "subject", "summary", "name", "message"]) {
    const val = params[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return "";
}

export function NotificationRow({
  item,
  onMark,
}: {
  item: NotificationFeedItem;
  onMark: (id: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const hasExists = typeof i18n?.exists === "function";
  const keyExists = (key: string) => (hasExists ? i18n.exists(key) : false);

  const sourceKey = item.source_app
    ? resolveCoreSourceKey(item.source_app)
    : undefined;
  const sourceName = item.source_app
    ? sourceKey
      ? t(sourceKey)
      : humanizeSource(item.source_app)
    : "";

  const detail = extractParamDetail(item.params);

  const titleText = (() => {
    const titleKey = item.title_key?.trim() ?? "";
    const typeKey = CORE_NOTIFICATION_TYPE_KEYS[item.type_id];
    const prefixedTitleKey = titleKey
      ? `workspace.notifications.${titleKey}`
      : "";
    const prefixedTypeKey = item.type_id
      ? `workspace.notifications.${item.type_id}`
      : "";

    if (hasExists) {
      if (titleKey && keyExists(titleKey)) {
        return t(titleKey, { replace: item.params });
      }
      if (prefixedTitleKey && keyExists(prefixedTitleKey)) {
        const label = t(prefixedTitleKey, { replace: item.params });
        return detail && !label.includes(detail)
          ? `${label} · ${detail}`
          : label;
      }
      if (typeKey && keyExists(typeKey)) {
        const label = t(typeKey, { replace: item.params });
        return detail && !label.includes(detail)
          ? `${label} · ${detail}`
          : label;
      }
      if (prefixedTypeKey && keyExists(prefixedTypeKey)) {
        const label = t(prefixedTypeKey, { replace: item.params });
        return detail && !label.includes(detail)
          ? `${label} · ${detail}`
          : label;
      }
      if (detail) {
        return detail;
      }
      return t(titleKey || item.type_id, {
        replace: item.params,
        defaultValue: item.type_id,
      });
    }

    if ((!titleKey || titleKey === item.type_id) && typeKey) {
      return t(typeKey, { replace: item.params });
    }
    if (titleKey in CORE_NOTIFICATION_TYPE_KEYS) {
      return t(CORE_NOTIFICATION_TYPE_KEYS[titleKey], { replace: item.params });
    }
    return t(titleKey || item.type_id, {
      replace: item.params,
      defaultValue: item.type_id,
    });
  })();

  const bodyText = (() => {
    const bodyKey = item.body_key?.trim() ?? "";
    if (!bodyKey) return "";
    if (hasExists) {
      if (keyExists(bodyKey)) {
        return t(bodyKey, { replace: item.params });
      }
      const prefixed = `workspace.notifications.${bodyKey}`;
      if (keyExists(prefixed)) {
        return t(prefixed, { replace: item.params });
      }
      if (RAW_KEY_PATTERN.test(bodyKey)) {
        const fallback =
          (typeof item.params?.body === "string" && item.params.body.trim()) ||
          (typeof item.params?.preview === "string" &&
            item.params.preview.trim()) ||
          "";
        return fallback;
      }
    }
    return t(bodyKey, { replace: item.params });
  })();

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
                {titleText}
              </Link>
            ) : (
              titleText
            )}
          </div>
          {bodyText && (
            <p className="text-[13px] leading-relaxed text-[var(--um-ink-secondary)]">
              {bodyText}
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
