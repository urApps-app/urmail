import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { safeText } from "../sync/sync-labels";
import type { TrashItem } from "../sync/sync-types";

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
  const expired = state?.expired === true;
  const fmt = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  return (
    <li
      className="space-y-2 px-5 py-3.5"
      data-testid={`trash-row-${item.kind}-${item.id}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <p className="truncate text-[13px] font-semibold text-[var(--um-ink)]">
            {/* 标题来自用户 / 来源内容：始终按文本渲染。 */}
            {safeText(item.title, 160) || t("workspace.trash.untitled")}
          </p>
          <p className="text-xs text-[var(--um-ink-muted)]">
            {[
              item.collection_name ? safeText(item.collection_name, 80) : "",
              item.source_name
                ? t("workspace.trash.from_source", {
                    name: safeText(item.source_name, 80),
                  })
                : "",
              t("workspace.trash.deleted_at", { time: fmt(item.deleted_at) }),
              by ? t(by) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p
            className={cn(
              "text-xs",
              days <= 3
                ? "text-[var(--um-warning-text)]"
                : "text-[var(--um-ink-secondary)]",
            )}
          >
            {expired
              ? t("workspace.trash.expired")
              : t("workspace.trash.days_left", { count: days })}
          </p>
          {item.source_name && !expired && (
            <p className="text-xs text-[var(--um-ink-muted)]">
              {t("workspace.trash.restore_recreates", {
                name: safeText(item.source_name, 80),
              })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || expired}
            onClick={() => onRestore(item, false)}
            data-testid={`trash-restore-${item.kind}-${item.id}`}
          >
            {t("workspace.trash.restore")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => onPurge(item)}
          >
            {t("workspace.trash.purge")}
          </Button>
        </div>
      </div>
      {state?.conflict && (
        <div
          role="alert"
          data-testid={`trash-conflict-${item.kind}-${item.id}`}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--um-warning-border)] bg-[var(--um-warning-fill)] px-3 py-2 text-xs text-[var(--um-warning-text)]"
        >
          <span>{t("workspace.trash.conflict")}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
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
