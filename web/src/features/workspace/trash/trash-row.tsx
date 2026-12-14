import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  CalendarDays,
  RotateCcw,
  Trash2,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { wsBtnDangerOutline, wsBtnSecondarySm } from "../components/vellum";
import { safeText } from "../sync/sync-labels";
import type { TrashItem } from "../sync/sync-types";

const RETENTION_DAYS = 30;

/** 删除者类别（`trashed_by`）。 */
const TRASHED_BY_KEYS: Record<string, string> = {
  member: "workspace.trash.by_member",
  source: "workspace.trash.by_source",
  device: "workspace.trash.by_device",
  plugin: "workspace.trash.by_plugin",
  bulk: "workspace.trash.by_bulk",
  system: "workspace.trash.by_system",
  legacy: "workspace.trash.by_legacy",
};

const NON_EXTERNAL_SOURCE_LABELS = new Set([
  "legacy",
  "local",
  "member",
  "system",
  "bulk",
  "历史删除",
  "本地删除",
  "由你删除",
  "由系统删除",
  "批量删除",
  "deleted earlier",
  "deleted locally",
]);

function hasExternalSourceName(
  item: TrashItem,
  byLabel: string | undefined,
): boolean {
  const raw = item.source_name?.trim();
  if (!raw) return false;
  if (item.trashed_by === "legacy") return false;
  const lower = raw.toLowerCase();
  if (NON_EXTERNAL_SOURCE_LABELS.has(lower)) return false;
  if (byLabel && lower === byLabel.trim().toLowerCase()) return false;
  return true;
}

export interface RowState {
  /** 409 TRASH_RESTORE_CONFLICT：同 UID / 同键条目已存在，只能「作为副本恢复」。 */
  conflict?: boolean;
  /** 410 TRASH_EXPIRED：超过保留期，不可恢复。 */
  expired?: boolean;
  error?: string;
}

export function TrashRow({
  item,
  state,
  busy,
  onRestore,
  onPurge,
}: {
  item: TrashItem;
  state?: RowState;
  busy: boolean;
  onRestore: (item: TrashItem, asCopy: boolean) => void;
  onPurge: (item: TrashItem) => void;
}) {
  const { t, i18n } = useTranslation();
  const days = Math.max(0, item.days_left);
  const by = item.trashed_by ? TRASHED_BY_KEYS[item.trashed_by] : undefined;
  const byLabel = by ? t(by) : undefined;
  const externalSource = hasExternalSourceName(item, byLabel);
  const expired = state?.expired === true;
  const lowRetention = !expired && days <= 5;
  const retentionPercent = expired
    ? 0
    : Math.max(4, Math.min(100, Math.round((days / RETENTION_DAYS) * 100)));
  const fmt = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  const KindIcon = item.kind === "contact" ? UserRound : CalendarDays;

  return (
    <li
      className="space-y-2.5 px-5 py-4 transition-colors hover:bg-[var(--um-surface-subtle)]"
      data-testid={`trash-row-${item.kind}-${item.id}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--um-radius-md)] bg-[var(--um-surface-muted)] text-[var(--um-ink-secondary)]">
            <KindIcon className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="truncate text-[13.5px] font-semibold text-[var(--um-ink-emphasis)]">
              {/* 标题来自用户 / 来源内容：始终按文本渲染。 */}
              {safeText(item.title, 160) || t("workspace.trash.untitled")}
            </p>
            <p className="text-xs text-[var(--um-ink-muted)] tabular-nums">
              {[
                item.collection_name ? safeText(item.collection_name, 80) : "",
                externalSource && item.source_name
                  ? t("workspace.trash.from_source", {
                      name: safeText(item.source_name, 80),
                    })
                  : "",
                t("workspace.trash.deleted_at", { time: fmt(item.deleted_at) }),
                byLabel ?? "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
              <div
                aria-hidden="true"
                className="h-1.5 w-20 overflow-hidden rounded-full bg-[var(--um-surface-muted)]"
              >
                <div
                  className={cn(
                    "h-full rounded-full transition-[width] duration-300",
                    expired
                      ? "bg-[var(--um-color-danger)]"
                      : lowRetention
                        ? "bg-[var(--um-color-warning)]"
                        : "bg-[var(--um-ink-secondary)]",
                  )}
                  style={{ width: `${retentionPercent}%` }}
                />
              </div>
              <p
                className={cn(
                  "text-xs tabular-nums",
                  expired
                    ? "font-medium text-[var(--um-danger-text)]"
                    : lowRetention
                      ? "font-medium text-[var(--um-warning-text)]"
                      : "text-[var(--um-ink-secondary)]",
                )}
              >
                {expired
                  ? t("workspace.trash.expired")
                  : t("workspace.trash.days_left", { count: days })}
              </p>
            </div>
            {externalSource && item.source_name && !expired && (
              <p className="text-xs text-[var(--um-ink-muted)]">
                {t("workspace.trash.restore_recreates", {
                  name: safeText(item.source_name, 80),
                })}
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={wsBtnSecondarySm}
            disabled={busy || expired}
            onClick={() => onRestore(item, false)}
            data-testid={`trash-restore-${item.kind}-${item.id}`}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            {t("workspace.trash.restore")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={wsBtnDangerOutline}
            disabled={busy}
            onClick={() => onPurge(item)}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t("workspace.trash.purge")}
          </Button>
        </div>
      </div>
      {state?.conflict && (
        <div
          role="alert"
          data-testid={`trash-conflict-${item.kind}-${item.id}`}
          className="ws-view-enter flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--um-radius-md)] border border-[var(--um-warning-border)] bg-[var(--um-warning-fill)] px-3.5 py-2.5 text-xs text-[var(--um-warning-text)]"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle
              className="h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
            <span>{t("workspace.trash.conflict")}</span>
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={wsBtnSecondarySm}
            disabled={busy}
            onClick={() => onRestore(item, true)}
          >
            {t("workspace.trash.restore_as_copy")}
          </Button>
        </div>
      )}
      {expired && (
        <p
          role="alert"
          className="text-xs text-[var(--um-danger-text)]"
          data-testid={`trash-expired-${item.kind}-${item.id}`}
        >
          {t("workspace.trash.expired_help")}
        </p>
      )}
      {state?.error && (
        <p role="alert" className="text-xs text-[var(--um-danger-text)]">
          {state.error}
        </p>
      )}
    </li>
  );
}
