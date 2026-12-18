import React from "react";
import { useTranslation } from "react-i18next";
import {
  Archive,
  Pin,
  Paperclip,
  ChevronRight,
  ChevronDown,
  Trash2,
  MoreHorizontal,
  MailOpen,
  Mail,
  Check,
  CheckSquare,
  Square,
  AlarmClock,
  Tag,
} from "lucide-react";
import type { MailboxLabel } from "@/features/mailbox/mailbox-api";
import type { WorkspaceRowBadge } from "@/features/workspace/ui-actions";
import type { WebmailItem, DensityMode } from "../types";
import { usableMessageDate } from "@/features/mailbox/message-date";
import { formatFullDate, formatListDate } from "../lib/format-list-date";
import { decodeFolderName } from "../lib/folder-names";
import { isSystemSender } from "../lib/system-sender";
import { avatarInitial } from "../lib/avatar-initial";

interface WebmailMessageRowProps {
  item: WebmailItem;
  showArrival?: boolean;
  /** Hide redundant folder badge when browsing that same single folder. */
  hideFolderBadge?: boolean;
  isSelected: boolean;
  isActive: boolean;
  /** True when at least one row in the list is checked (keeps checkboxes visible). */
  selectionActive?: boolean;
  /** Render a subtle inset bottom hairline divider between unselected rows. */
  showDivider?: boolean;
  /** Optional account accent color class (`um-label-dot-*`) for multi-account views. */
  accountColorClass?: string;
  density: DensityMode;
  isCursor?: boolean;
  labels?: MailboxLabel[];
  /** Badges from `mail.message.row.badge` apps (one batch call per page). */
  badges?: WorkspaceRowBadge[];
  onSelect: (e: React.MouseEvent) => void;
  onToggleCheck: (e: React.MouseEvent) => void;
  onToggleStar?: (e: React.MouseEvent) => void;
  onToggleThread?: (e: React.MouseEvent) => void;
  onArchive?: (e: React.MouseEvent) => void;
  onDelete?: (e: React.MouseEvent) => void;
  onToggleRead?: (e: React.MouseEvent) => void;
  onSnooze?: (e: React.MouseEvent) => void;
  onLabel?: (e: React.MouseEvent) => void;
  /** P1-1: open the row context menu at viewport coordinates. */
  onContextMenu?: (x: number, y: number) => void;
  /** P1-2: begin a drag carrying the dragged (or selected) UIDs. */
  onEndDrag?: () => void;
  onDragStartUids?: (uids: number[]) => number[];
}

function senderAvatarIndex(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 8;
}

const ROW_BADGE_TONE: Record<WorkspaceRowBadge["tone"], string> = {
  neutral: "bg-[var(--um-surface-muted)] text-[var(--um-ink-secondary)]",
  info: "bg-[var(--um-surface-muted)] text-[var(--um-ink)]",
  success: "bg-[var(--um-success-fill)] text-[var(--um-success-text)]",
  warning: "bg-[var(--um-warning-fill)] text-[var(--um-warning-text)]",
  danger: "bg-[var(--um-danger-fill-soft)] text-[var(--um-danger-text)]",
};
const ROW_BADGE_MAX = 2;

/** Per-density metrics (Vellum Editorial Mail: avatars + 2-line preview in
 * comfortable, 2-line compact, single-line list_only). The virtualised wrapper
 * adds 1px top/bottom inset, so list rowHeight = row height + 2. */
const DENSITY = {
  comfortable: {
    row: "h-[92px] px-2.5 py-2",
    line1: "text-[13px] leading-[18px]",
    subject: "text-[13px] leading-[18px]",
    line2: "text-xs leading-[16.5px]",
    senderMax: "max-w-[168px]",
  },
  compact: {
    row: "h-[56px] px-2.5 py-[7px] items-start",
    line1: "text-[13px] leading-5",
    subject: "text-[13px] leading-5",
    line2: "text-xs leading-5",
    senderMax: "max-w-[140px]",
  },
  list_only: {
    row: "h-8 px-2.5 py-0 items-center",
    line1: "text-xs leading-4",
    subject: "text-xs leading-4",
    line2: "text-xs leading-4",
    senderMax: "max-w-[96px]",
  },
} as const satisfies Record<DensityMode, Record<string, string>>;

function WebmailMessageRowView({
  item,
  showArrival = false,
  hideFolderBadge = false,
  isSelected,
  isActive,
  selectionActive = false,
  showDivider = false,
  accountColorClass,
  density,
  isCursor = false,
  labels = [],
  badges,
  onSelect,
  onToggleCheck,
  onToggleStar,
  onToggleThread,
  onArchive,
  onDelete,
  onToggleRead,
  onSnooze,
  onLabel,
  onContextMenu,
  onEndDrag,
  onDragStartUids,
}: WebmailMessageRowProps) {
  const { t, i18n } = useTranslation();
  const metrics = DENSITY[density] ?? DENSITY.comfortable;
  const isChild = Boolean(item.isThreadChild);
  const isComfortable = density === "comfortable";
  // Q1 (interview 2026-11-26): automated system senders inside a true-chain
  // thread keep their group with weakened reply prefix styling.
  const isChildSystemSender =
    isChild && isSystemSender(item.senderEmail, item.sender);
  const childLine1 =
    density === "list_only" ? metrics.line1 : "text-xs leading-4";
  const pinLabel = item.isStarred
    ? t("webmail_next.starred")
    : t("webmail_next.not_starred");
  const readLabel = item.isUnread
    ? t("webmail_next.mark_read")
    : t("webmail_next.mark_unread");
  const archiveLabel = t("webmail_next.archive", "Archive");
  const deleteLabel = t("webmail_next.delete");
  const hasQuickActions = Boolean(
    onLabel || onSnooze || onToggleRead || onArchive || onDelete,
  );
  // Avoid repeating "(N)" inside the sender text when the thread pill already renders N.
  const threadCountSuffix =
    (item.threadCount ?? 0) > 1 ? ` (${item.threadCount})` : "";
  const displaySender =
    threadCountSuffix && item.sender.endsWith(threadCountSuffix)
      ? item.sender.slice(0, -threadCountSuffix.length)
      : item.sender;
  // Relative date gradient: today -> HH:mm, yesterday -> label, older -> date.
  const locale = i18n?.language;
  const listedDate = showArrival ? item.internalDate : item.date;
  const formatted = formatListDate(listedDate, locale, {
    yesterday: t("webmail_next.date_yesterday"),
  });
  const missingSentDate = !usableMessageDate(item.date);
  const dateLabel =
    formatted === "—" && !showArrival
      ? t("webmail_next.date_missing")
      : formatted;
  const dateTitle =
    showArrival && listedDate
      ? t("webmail_next.date_arrival_at", {
          value: formatFullDate(listedDate, locale),
        })
      : missingSentDate
        ? t("webmail_next.date_missing")
        : formatFullDate(listedDate, locale);

  const weakThreadLabel = t("webmail_next.thread_related_count", {
    count: item.threadCount ?? 0,
  });
  const threadTitle =
    (item.weakAggregation ?? false)
      ? weakThreadLabel
      : t("webmail_next.thread_messages_count", {
          count: item.threadCount ?? 0,
        });

  const stacked = density !== "list_only";
  const senderColor = item.isUnread
    ? "font-semibold text-[var(--um-ink-emphasis)]"
    : "font-medium text-[var(--um-ink-secondary)]";
  const subjectColor = item.isUnread
    ? "font-semibold text-[var(--um-ink)]"
    : "font-normal text-[var(--um-ink)]";

  const avatarIdx = senderAvatarIndex(
    (item.senderEmail || item.sender || String(item.uid)).toLowerCase(),
  );
  const initialChar = avatarInitial(displaySender, item.senderEmail);
  const showCheckboxForce = isSelected || selectionActive;

  const subjectEl = (
    <span
      className={`truncate min-w-0 ${
        !stacked
          ? "flex-1"
          : density === "compact"
            ? "shrink-0 max-w-[65%]"
            : "flex-1"
      } ${isChild ? childLine1 : metrics.subject} ${subjectColor}`}
    >
      {item.subject}
    </span>
  );
  const snippetText = item.snippet
    ? item.snippet
    : item.hasAttachments
      ? t("search.chip_has_attachment", "Has attachment")
      : " ";
  const snippetEl = (
    <p
      data-testid={`mail-snippet-${item.uid}`}
      className={`font-normal text-[var(--um-ink-muted)] ${
        isComfortable
          ? "line-clamp-2 break-words"
          : density === "compact"
            ? "truncate flex-1 min-w-0"
            : "truncate"
      } ${!item.snippet && item.hasAttachments ? "italic opacity-80" : ""} ${stacked ? "" : "hidden"} ${metrics.line2}`}
    >
      {snippetText}
    </p>
  );
  const quickActionClass =
    "p-0.5 rounded-[var(--um-radius-sm)] text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] hover:bg-[var(--ws-mail-row-hover)] transition-colors ws-press";

  const metaIndicators = (
    <>
      {labels.length > 0 && item.flags && item.flags.length > 0 && (
        <span className="flex items-center gap-1 shrink-0">
          {labels
            .filter((lbl) => item.flags?.includes(lbl.keyword))
            .slice(0, 3)
            .map((lbl) => (
              <span
                key={lbl.id}
                title={lbl.name}
                className={`w-2 h-2 rounded-full um-label-dot-${lbl.color_idx % 8}`}
              />
            ))}
        </span>
      )}
      {badges?.slice(0, ROW_BADGE_MAX).map((badge) => (
        <span
          key={`${badge.plugin_id}/${badge.action_id}`}
          data-testid={`mail-row-badge-${item.uid}`}
          title={badge.label}
          className={`h-4 max-w-[96px] px-1.5 inline-flex items-center rounded-full text-[11px] leading-none font-medium truncate shrink-0 ${ROW_BADGE_TONE[badge.tone]}`}
        >
          {badge.label}
        </span>
      ))}
      {!hideFolderBadge && item.folder ? (
        <span
          data-testid={`mail-folder-${item.uid}`}
          className="shrink-0 rounded-[var(--um-radius-sm)] bg-[var(--um-surface-muted)] px-1.5 py-0.5 text-[11px] leading-none text-[var(--um-ink-secondary)]"
        >
          {decodeFolderName(item.folder)}
        </span>
      ) : null}
      {item.hasAttachments && (
        <Paperclip className="w-3.5 h-3.5 text-[var(--um-ink-muted)] shrink-0" />
      )}
      {onToggleStar ? (
        <button
          type="button"
          data-testid={`mail-pin-${item.uid}`}
          onClick={onToggleStar}
          className={`touch-target shrink-0 p-0.5 rounded transition-opacity ${
            item.isStarred
              ? "ws-mail-pin-active"
              : "text-[var(--um-ink-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 hover:text-[var(--um-ink)]"
          }`}
          aria-label={pinLabel}
          title={pinLabel}
        >
          <Pin
            className={`w-3.5 h-3.5 ${item.isStarred ? "fill-current" : ""}`}
          />
        </button>
      ) : item.isStarred ? (
        <span className="shrink-0 p-0.5 ws-mail-pin-active" aria-hidden="true">
          <Pin className="w-3.5 h-3.5 fill-current" />
        </span>
      ) : null}
    </>
  );

  const isTwoZoneComfortable = isComfortable && !isChild;

  // Keep the thread button and its hit area stationary. On narrow rows
  // the persistent overflow menu replaces the floating action strip.
  const threadMenu = Boolean(threadCountSuffix && onContextMenu);
  const line1El = (
    <div
      className={`relative flex items-center gap-1.5 min-w-0 ${threadMenu ? "@container/thread" : ""}`}
    >
      {isChild && (
        <span
          className={`shrink-0 mr-1 ${
            isChildSystemSender
              ? "text-[11px] text-[var(--um-ink-muted)]"
              : "text-xs text-[var(--um-ink-secondary)]"
          }`}
        >
          {t("webmail_next.reply")}
        </span>
      )}
      <span
        className={`truncate min-w-0 ${stacked ? "" : `${threadMenu ? "" : "shrink-0"} ${metrics.senderMax}`} ${
          isChild ? childLine1 : metrics.line1
        } ${senderColor}`}
      >
        {displaySender}
      </span>

      {/* Thread unread count badge pill */}
      {item.unreadCount != null && item.unreadCount > 1 && (
        <span
          title={t("webmail_next.conversation_unread", {
            count: item.unreadCount,
          })}
          aria-label={t("webmail_next.conversation_unread", {
            count: item.unreadCount,
          })}
          className="h-4 px-1.5 inline-flex items-center rounded-full text-[11px] leading-none font-semibold tabular-nums bg-[var(--um-surface-muted)] text-[var(--um-ink-secondary)] shrink-0"
        >
          {item.unreadCount}
        </span>
      )}
      {(item.threadCount ?? 0) > 1 && (
        <button
          data-testid={`thread-toggle-${item.threadId || item.uid}`}
          type="button"
          onClick={onToggleThread}
          aria-expanded={
            item.conversationId ? undefined : Boolean(item.isThreadExpanded)
          }
          className="h-4 px-1.5 rounded-full text-[11px] font-semibold tabular-nums bg-[var(--um-surface-muted)] text-[var(--um-ink-secondary)] hover:bg-[var(--um-border-strong)]/40 inline-flex items-center gap-0.5 shrink-0 transition-colors"
          title={threadTitle}
        >
          <span>
            {item.weakAggregation ? weakThreadLabel : item.threadCount}
          </span>
          {item.isThreadExpanded ? (
            <ChevronDown className="w-2.5 h-2.5" />
          ) : (
            <ChevronRight className="w-2.5 h-2.5" />
          )}
        </button>
      )}

      {!stacked && subjectEl}
      {stacked && <span className="flex-1" />}

      {!isComfortable && metaIndicators}

      {/* Timestamp (fades on desktop pointer hover when quick actions reveal) + overflow trigger. */}
      <span
        className={`shrink-0 text-[11.5px] text-[var(--um-ink-muted)] tabular-nums flex items-center gap-1 ${threadMenu && hasQuickActions ? "justify-end @min-[17rem]/thread:[@media(hover:hover)]:min-w-[132px]" : ""}`}
      >
        <span
          data-testid={`mail-row-date-${item.uid}`}
          title={dateTitle}
          className={
            hasQuickActions
              ? threadMenu
                ? "transition-opacity duration-[120ms] @min-[17rem]/thread:[@media(hover:hover)]:group-hover:opacity-0 group-has-[[data-quick-actions]:focus-within]:opacity-0"
                : "transition-opacity duration-[120ms] group-hover:opacity-0 group-has-[[data-quick-actions]:focus-within]:opacity-0 [@media(hover:none)]:opacity-100"
              : undefined
          }
        >
          {dateLabel}
          {showArrival && missingSentDate
            ? ` · ${t("webmail_next.date_missing")}`
            : ""}
        </span>
        {onContextMenu && (
          <button
            type="button"
            aria-haspopup="menu"
            aria-label={t("webmail_next.context_menu")}
            className={`touch-target rounded overflow-hidden relative z-20 ${threadMenu ? "w-5" : "w-0 opacity-0 transition-opacity group-hover:w-5 group-hover:opacity-100 focus-visible:w-5 focus-visible:opacity-100 [@media(hover:none)]:w-5 [@media(hover:none)]:opacity-100"}`}
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              onContextMenu(rect.left, rect.bottom);
            }}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        )}
      </span>

      {/* Hover quick actions pill */}
      {hasQuickActions && (
        <span
          data-quick-actions=""
          data-testid={`mail-row-quick-actions-${item.uid}`}
          className={`ws-mail-glass absolute top-1/2 -translate-y-1/2 z-10 ${threadMenu ? "hidden @min-[17rem]/thread:[@media(hover:hover)]:flex" : "flex"} h-6 [@media(hover:none)]:hidden items-center gap-0.5 rounded-[var(--um-radius-sm)] border border-[var(--um-border)] px-1 opacity-0 pointer-events-none translate-x-1 transition-all duration-[140ms] ease-[var(--ws-ease-out)] group-hover:opacity-100 group-hover:pointer-events-auto group-hover:translate-x-0 focus-within:opacity-100 focus-within:pointer-events-auto focus-within:translate-x-0 ${
            onContextMenu ? "right-6" : "right-0"
          }`}
        >
          {onLabel && (
            <button
              type="button"
              data-testid={`row-label-${item.uid}`}
              onClick={onLabel}
              className={quickActionClass}
              aria-label={t("webmail_next.labels_title", "Labels")}
              title={t("webmail_next.labels_title", "Labels")}
            >
              <Tag className="w-3.5 h-3.5" />
            </button>
          )}
          {onSnooze && (
            <button
              type="button"
              data-testid={`row-snooze-${item.uid}`}
              onClick={onSnooze}
              className={quickActionClass}
              aria-label={t("webmail_next.snooze", "Snooze")}
              title={t("webmail_next.snooze", "Snooze")}
            >
              <AlarmClock className="w-3.5 h-3.5" />
            </button>
          )}
          {onToggleRead && (
            <button
              type="button"
              onClick={onToggleRead}
              className={quickActionClass}
              aria-label={readLabel}
              title={readLabel}
            >
              {item.isUnread ? (
                <MailOpen className="w-3.5 h-3.5" />
              ) : (
                <Mail className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          {onArchive && (
            <button
              type="button"
              data-testid={`row-archive-${item.uid}`}
              onClick={onArchive}
              className={quickActionClass}
              aria-label={archiveLabel}
              title={archiveLabel}
            >
              <Archive className="w-3.5 h-3.5" />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              className="p-0.5 rounded-[var(--um-radius-sm)] text-[var(--um-ink-secondary)] hover:text-[var(--um-danger-strong)] hover:bg-[var(--um-danger-fill-soft)] transition-colors ws-press"
              aria-label={deleteLabel}
              title={deleteLabel}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </span>
      )}
    </div>
  );

  return (
    <div
      data-testid={`mail-row-${item.uid}`}
      data-folder-enc={item.folderEnc}
      data-conversation-id={item.conversationId}
      role="group"
      aria-label={[
        item.isUnread ? t("webmail_next.row_unread") : "",
        displaySender,
        item.subject,
      ]
        .filter(Boolean)
        .join(", ")}
      data-density={density}
      data-thread-child={isChild ? "true" : "false"}
      data-selected={isSelected ? "true" : "false"}
      data-active={isActive ? "true" : "false"}
      data-cursor={isCursor ? "true" : "false"}
      aria-current={isCursor ? "true" : undefined}
      tabIndex={0}
      onClick={onSelect}
      onContextMenu={(event) => {
        if (!onContextMenu) return;
        event.preventDefault();
        onContextMenu?.(event.clientX, event.clientY);
      }}
      draggable={Boolean(onDragStartUids)}
      onDragEnd={onEndDrag}
      onDragStart={
        onDragStartUids
          ? (event) => {
              const uids = onDragStartUids([item.uid]);
              if (!uids.length) {
                event.preventDefault();
                return;
              }
              event.dataTransfer.setData(
                "application/x-urmail-mailbox-uids",
                JSON.stringify(uids),
              );
              event.dataTransfer.effectAllowed = "move";
            }
          : undefined
      }
      data-um-mail-row=""
      className={`mail-row-item group relative flex ${
        isTwoZoneComfortable ? "flex-col justify-start gap-1" : "items-start"
      } max-h-full overflow-hidden rounded-[var(--um-radius-md)] cursor-pointer select-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-primary)] focus-visible:-outline-offset-2 ${
        metrics.row
      } ${
        isActive
          ? "ws-mail-row-focus-selected"
          : isSelected
            ? "ws-mail-row-blur-selected"
            : isChild
              ? "bg-[var(--um-surface-subtle)] hover:bg-[var(--ws-mail-row-hover)]"
              : "bg-transparent hover:bg-[var(--ws-mail-row-hover)]"
      } transition-[background-color,box-shadow] duration-[140ms] ease-[var(--ws-ease-out)]`}
    >
      {/* Active row indicator: 3px brand accent bar */}
      {isActive && (
        <div className="absolute left-0 top-2 bottom-2 w-[3px] rounded-full bg-[var(--brand-primary)]" />
      )}

      {/* Subtle inset bottom hairline divider between unselected rows */}
      {showDivider && !isActive && !isSelected && (
        <span
          aria-hidden="true"
          data-testid={`mail-row-divider-${item.uid}`}
          className={`pointer-events-none absolute bottom-0 right-3 h-px bg-[var(--um-border-subtle)] ${
            isTwoZoneComfortable ? "left-6" : "left-3"
          }`}
        />
      )}

      {/* Thread connector (VISUAL §4) */}
      {isChild && (
        <>
          <span
            aria-hidden
            className={`pointer-events-none absolute left-[19px] w-px bg-[var(--um-border-strong)] ${
              item.isLastThreadChild ? "top-0 h-1/2" : "-top-2 bottom-0"
            }`}
          />
          <span
            aria-hidden
            className="pointer-events-none absolute left-[19px] top-1/2 h-px w-2 -translate-y-1/2 bg-[var(--um-border-strong)]"
          />
        </>
      )}

      {isTwoZoneComfortable ? (
        <>
          {/* Top zone: Unread dot gutter + 32px Avatar/Checkbox + optional inner Account Bar + Sender/Date & Subject */}
          <div className="flex items-center gap-1.5 min-w-0 w-full">
            <div className="w-2 shrink-0 flex items-center justify-center">
              {item.isUnread && (
                <span
                  data-testid={`unread-dot-${item.uid}`}
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full bg-[var(--brand-primary)] transition-opacity duration-[120ms] group-has-[[data-mail-check]:focus]:opacity-0 ${showCheckboxForce ? "opacity-0" : ""}`}
                />
              )}
            </div>
            <div className="group/selection relative h-8 w-8 shrink-0 mr-1 flex items-center justify-center">
              <div
                aria-hidden="true"
                data-testid={`mail-avatar-${item.uid}`}
                className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold transition-opacity duration-[120ms] ease-[var(--ws-ease-out)] ws-mail-avatar-${avatarIdx} ${
                  showCheckboxForce
                    ? "opacity-0"
                    : "group-hover:opacity-0 group-focus-within/selection:opacity-0 [@media(hover:none)]:opacity-0"
                }`}
              >
                {initialChar}
              </div>
              <button
                type="button"
                data-mail-check=""
                data-testid={`mail-check-${item.uid}`}
                aria-pressed={isSelected}
                aria-label={t("webmail_next.row_check")}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleCheck(event);
                }}
                className={`absolute inset-0 flex items-center justify-center rounded-full border transition-all duration-[120ms] ease-[var(--ws-ease-out)] group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 ${
                  isSelected
                    ? "border-[var(--um-ink)] bg-[var(--um-ink)] text-[var(--um-cta-foreground)]"
                    : "border-[var(--um-border-strong)] bg-[var(--um-surface)] text-[var(--um-ink-secondary)] hover:border-[var(--um-ink)]"
                } ${showCheckboxForce ? "opacity-100" : "opacity-0"}`}
              >
                {isSelected ? (
                  <Check className="w-4 h-4" strokeWidth={2.5} />
                ) : (
                  <span
                    aria-hidden="true"
                    className="w-3.5 h-3.5 rounded-full border border-current opacity-60"
                  />
                )}
              </button>
            </div>
            {accountColorClass && (
              <span
                aria-hidden="true"
                data-testid={`mail-account-bar-${item.uid}`}
                className={`w-[2.5px] h-7 rounded-full shrink-0 opacity-85 ${accountColorClass}`}
              />
            )}
            <div className="relative flex-1 min-w-0 flex flex-col gap-0.5 overflow-x-clip">
              {line1El}
              <div className="flex items-center gap-1.5 min-w-0">
                {subjectEl}
                {metaIndicators}
              </div>
            </div>
          </div>

          {/* Bottom zone: Full-width 2-line preview aligned flush with the avatar left edge */}
          <div className="pl-[14px] pr-0.5 w-full min-w-0">{snippetEl}</div>
        </>
      ) : (
        <>
          <div className="group/selection relative h-5 w-[18px] shrink-0 mr-1.5 flex items-center justify-center [@media(hover:none)]:w-[40px]">
            {item.isUnread ? (
              <div
                data-testid={`unread-dot-${item.uid}`}
                className={`w-1.5 h-1.5 rounded-full bg-[var(--brand-primary)] shrink-0 transition-opacity duration-[120ms] ease-[var(--ws-ease-out)] group-hover:opacity-0 group-focus-within/selection:opacity-0 [@media(hover:none)]:absolute [@media(hover:none)]:left-1 ${
                  showCheckboxForce ? "opacity-0" : ""
                }`}
                aria-hidden="true"
              />
            ) : (
              <div className="h-2 w-2 shrink-0" />
            )}
            <button
              type="button"
              data-testid={`mail-check-${item.uid}`}
              aria-pressed={isSelected}
              aria-label={t("webmail_next.row_check")}
              onClick={(event) => {
                event.stopPropagation();
                onToggleCheck(event);
              }}
              className={`absolute inset-0 flex items-center justify-center rounded text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] transition-opacity duration-[120ms] ease-[var(--ws-ease-out)] group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 [@media(hover:none)]:left-auto [@media(hover:none)]:w-[18px] [@media(hover:none)]:after:content-[''] [@media(hover:none)]:after:absolute [@media(hover:none)]:after:left-1/2 [@media(hover:none)]:after:top-1/2 [@media(hover:none)]:after:h-11 [@media(hover:none)]:after:w-11 [@media(hover:none)]:after:-translate-x-1/2 [@media(hover:none)]:after:-translate-y-1/2 ${
                showCheckboxForce ? "opacity-100" : "opacity-0"
              }`}
            >
              {isSelected ? (
                <CheckSquare className="w-3.5 h-3.5 text-[var(--um-ink)]" />
              ) : (
                <Square className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
          {accountColorClass && (
            <span
              aria-hidden="true"
              data-testid={`mail-account-bar-${item.uid}`}
              className={`w-[2.5px] h-4 rounded-full shrink-0 mr-1.5 self-center opacity-85 ${accountColorClass}`}
            />
          )}

          {/* Row Center */}
          <div
            className={`relative flex-1 min-w-0 flex flex-col gap-0.5 overflow-x-clip ${
              isChild ? "pl-5" : ""
            } ${stacked ? "" : "justify-center"}`}
          >
            {line1El}

            {/* Line 2: Subject + snippet (compact) / Subject + meta + snippet (comfortable child) */}
            {stacked && density === "compact" ? (
              <div className="flex items-baseline gap-2 min-w-0">
                {subjectEl}
                {snippetEl}
              </div>
            ) : (
              <>
                {stacked && (
                  <div className="flex items-center gap-1.5 min-w-0">
                    {subjectEl}
                    {metaIndicators}
                  </div>
                )}
                {snippetEl}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function sameStringArray(a?: string[], b?: string[]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function webmailMessageRowPropsAreEqual(
  prev: WebmailMessageRowProps,
  next: WebmailMessageRowProps,
): boolean {
  const a = prev.item;
  const b = next.item;
  return (
    a.uid === b.uid &&
    a.subject === b.subject &&
    a.sender === b.sender &&
    a.date === b.date &&
    a.internalDate === b.internalDate &&
    prev.showArrival === next.showArrival &&
    prev.hideFolderBadge === next.hideFolderBadge &&
    a.snippet === b.snippet &&
    a.isUnread === b.isUnread &&
    a.isStarred === b.isStarred &&
    sameStringArray(a.flags, b.flags) &&
    a.hasAttachments === b.hasAttachments &&
    a.threadId === b.threadId &&
    a.threadCount === b.threadCount &&
    a.conversationId === b.conversationId &&
    a.unreadCount === b.unreadCount &&
    a.isThreadExpanded === b.isThreadExpanded &&
    a.isThreadChild === b.isThreadChild &&
    a.isLastThreadChild === b.isLastThreadChild &&
    a.weakAggregation === b.weakAggregation &&
    a.senderEmail === b.senderEmail &&
    a.folder === b.folder &&
    a.folderEnc === b.folderEnc &&
    prev.labels === next.labels &&
    prev.badges === next.badges &&
    prev.isSelected === next.isSelected &&
    prev.isActive === next.isActive &&
    Boolean(prev.selectionActive) === Boolean(next.selectionActive) &&
    Boolean(prev.showDivider) === Boolean(next.showDivider) &&
    prev.accountColorClass === next.accountColorClass &&
    Boolean(prev.isCursor) === Boolean(next.isCursor) &&
    prev.density === next.density &&
    Boolean(prev.onToggleStar) === Boolean(next.onToggleStar) &&
    Boolean(prev.onArchive) === Boolean(next.onArchive) &&
    Boolean(prev.onDelete) === Boolean(next.onDelete) &&
    Boolean(prev.onToggleRead) === Boolean(next.onToggleRead) &&
    Boolean(prev.onSnooze) === Boolean(next.onSnooze) &&
    Boolean(prev.onLabel) === Boolean(next.onLabel) &&
    Boolean(prev.onContextMenu) === Boolean(next.onContextMenu) &&
    Boolean(prev.onDragStartUids) === Boolean(next.onDragStartUids)
  );
}

export const WebmailMessageRow = React.memo(
  WebmailMessageRowView,
  webmailMessageRowPropsAreEqual,
);
