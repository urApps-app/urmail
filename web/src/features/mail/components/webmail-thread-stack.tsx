import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Forward,
  MailOpen,
  Pin,
  Reply,
  ReplyAll,
  Trash2,
} from "lucide-react";
import type {
  MailboxAddress,
  MessageDetail,
  MessageSummary,
} from "@/features/mailbox/mailbox-api";
import { formatFullDate, formatListDate } from "../lib/format-list-date";
import { avatarInitial } from "../lib/avatar-initial";
import { threadMemberKey } from "../lib/thread-members-api";

export interface ThreadStackProps {
  members: MessageSummary[];
  /** Contract total (cross-box, all pages); falls back to member data. */
  totalOverride?: number;
  /** Unread count across origin-folder members (0 → badge hidden). */
  unreadCount?: number;
  /** The message currently expanded (body shown). */
  expandedUid: number;
  /** Composite identity (folder_enc:uid) of the expanded member when it
   * is unambiguous (same-thread same-uid across folders); falls back to
   * expandedUid when null. */
  expandedKey?: string | null;
  /** Full detail for the expanded message (null while loading). */
  expandedDetail: MessageDetail | null;
  isDetailLoading?: boolean;
  /** Rendered body for the expanded card (iframe / plain text). */
  bodySlot: React.ReactNode;
  onExpand: (uid: number, folderEnc?: string) => void;
  onReply: (msg: MessageDetail) => void;
  onReplyAll: (msg: MessageDetail) => void;
  onForward: (msg: MessageDetail) => void;
  /** §11-5 single-message actions (expanded card header). */
  onToggleStar?: (uid: number, folderEnc?: string) => void;
  onDelete?: (uid: number, folderEnc?: string) => void;
  /** §11-5 expansion relay: focus the card header with this composite
   * key (folder_enc:uid) when set. */
  focusKey?: string | null;
  /** Increments per relay; same-key repeats still move the focus. */
  focusNonce?: number;
  /** Name of the Sent folder (\Sent flag) for the §11-4 cross-box badge. */
  sentFolderName?: string;
  folderLabel?: (folder: string) => string;
  serverOrdered?: boolean;
  onMarkThreadRead: () => void;
  onArchiveThread: () => void;
  onDeleteThread: () => void;
  /** Optional Vellum Editorial reading slots supplied by WebmailReadingPane. */
  folderName?: string;
  labelChips?: React.ReactNode;
  topLeadingSlot?: React.ReactNode;
  topTrailingSlot?: React.ReactNode;
  securitySlot?: React.ReactNode;
  autoExpandSecurity?: boolean;
  contactActionSlot?: React.ReactNode;
  beforeStackSlot?: React.ReactNode;
  afterStackSlot?: React.ReactNode;
}

function senderName(m: MessageSummary): string {
  const from = m.from?.[0];
  return from?.name || from?.email?.split("@")[0] || "?";
}

function senderInitial(m: MessageSummary): string {
  const from = m.from?.[0];
  // F4: encoded-word junk in the display name must not render as tofu.
  return avatarInitial(senderName(m), from?.email?.split("@")[0]);
}

function avatarToneClass(seed: string): string {
  const normalized = (seed || "?").trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `ws-mail-avatar-${(hash >>> 0) % 8}`;
}

function formatAddressList(list?: MailboxAddress[]): string {
  if (!list || list.length === 0) return "";
  return list
    .map((addr) => {
      const name = (addr.name || "").trim();
      const email = (addr.email || "").trim();
      if (name && email && name !== email) return `${name} <${email}>`;
      return email || name;
    })
    .filter(Boolean)
    .join(", ");
}

/**
 * Thread reading stack (Vellum Editorial Mail).
 * Oldest cards on top, newest at the bottom. Exactly one card expanded.
 */
export function WebmailThreadStack({
  members,
  totalOverride,
  unreadCount,
  expandedUid,
  expandedKey,
  expandedDetail,
  isDetailLoading,
  bodySlot,
  onExpand,
  onReply,
  onReplyAll,
  onForward,
  onToggleStar,
  onDelete,
  focusKey,
  focusNonce,
  sentFolderName,
  folderLabel,
  serverOrdered,
  onMarkThreadRead,
  onArchiveThread,
  onDeleteThread,
  folderName,
  labelChips,
  topLeadingSlot,
  topTrailingSlot,
  securitySlot,
  autoExpandSecurity = false,
  contactActionSlot,
  beforeStackSlot,
  afterStackSlot,
}: ThreadStackProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n?.language;
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const headerRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [headerDetailsOpen, setHeaderDetailsOpen] =
    useState(autoExpandSecurity);

  useEffect(() => {
    setHeaderDetailsOpen(autoExpandSecurity);
  }, [expandedUid, expandedKey, autoExpandSecurity]);

  // Spec: oldest → newest in the stack.
  const ordered = useMemo(
    () =>
      serverOrdered
        ? members
        : [...members].sort(
            (a, b) =>
              new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime(),
          ),
    [members, serverOrdered],
  );

  const ambiguousUids = useMemo(() => {
    const seen = new Map<number, number>();
    for (const m of ordered) {
      seen.set(m.uid, (seen.get(m.uid) ?? 0) + 1);
    }
    return new Set(
      [...seen.entries()].filter(([, n]) => n > 1).map(([uid]) => uid),
    );
  }, [ordered]);
  const isExpandedMember = useCallback(
    (m: MessageSummary): boolean => {
      if (expandedKey != null) return threadMemberKey(m) === expandedKey;
      // Bare-uid fallback is only safe when the uid identifies ONE card —
      // otherwise two same-uid members would both render expanded (QA).
      return m.uid === expandedUid && !ambiguousUids.has(m.uid);
    },
    [expandedKey, expandedUid, ambiguousUids],
  );
  const expandedIndex = ordered.findIndex(isExpandedMember);

  useEffect(() => {
    const target = ordered.find(isExpandedMember);
    const el = target
      ? cardRefs.current.get(threadMemberKey(target))
      : undefined;
    // jsdom test doubles have no scrollIntoView.
    el?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    // Deliberately not keyed on `ordered`: "load earlier" prepends must not
    // trigger a smooth scroll that fights the DEF-5 anchoring compensation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedUid, expandedKey]);

  // §11-5 focus management: the expansion relay (delete → expand neighbor)
  // moves keyboard focus onto the newly expanded card's header.
  useEffect(() => {
    if (focusKey == null) return;
    headerRefs.current.get(focusKey)?.focus();
  }, [focusKey, focusNonce]);

  // §11-3 scroll anchoring: when older pages are prepended ("加载更早"),
  // the expanded card's offsetTop grows by the inserted height; shifting
  // scrollTop by the same delta keeps the reading position visually still
  // (±3px acceptance). Expanded-card changes are ignored (intended jumps).
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const anchorSnapRef = useRef<{ key: string | null; top: number } | null>(
    null,
  );
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const target = ordered.find(isExpandedMember);
    const card = target
      ? cardRefs.current.get(threadMemberKey(target))
      : undefined;
    const key = target ? threadMemberKey(target) : null;
    const snap = anchorSnapRef.current;
    if (scroller && card && snap && key != null && snap.key === key) {
      const delta = card.offsetTop - snap.top;
      if (delta > 0) scroller.scrollTop += delta;
    }
    anchorSnapRef.current =
      card && key != null ? { key, top: card.offsetTop } : null;
  }, [ordered, isExpandedMember]);

  const goPrev = () => {
    if (expandedIndex <= 0) return;
    onExpand(
      ordered[expandedIndex - 1].uid,
      ordered[expandedIndex - 1].folder_enc,
    );
  };
  const goNext = () => {
    if (expandedIndex < 0 || expandedIndex >= ordered.length - 1) return;
    onExpand(
      ordered[expandedIndex + 1].uid,
      ordered[expandedIndex + 1].folder_enc,
    );
  };

  const totalThreadCount = useMemo(() => {
    if (totalOverride != null) return totalOverride;
    const maxServerCount = Math.max(
      ...members.map((m) => m.thread_count ?? 0),
      0,
    );
    return maxServerCount > ordered.length ? maxServerCount : ordered.length;
  }, [totalOverride, members, ordered.length]);

  const countLabel = t("webmail_next.thread_loaded_count", {
    loaded: ordered.length,
    total: totalThreadCount,
  });
  // Q2 (contract §7-6, interview 2026-11-26): members carry the server
  // weak_aggregation stamp for giant threads — the subject-bar badge
  // switches from the bare number to the weakened「相关 N 封」wording.
  const isWeakAggregation = members.some((m) => m.weak_aggregation);
  const totalBadgeLabel = isWeakAggregation
    ? t("webmail_next.thread_related_count", { count: totalThreadCount })
    : String(totalThreadCount);

  // §11-1 subject bar: expanded message's subject, falling back to the
  // newest member; unread badge renders only when there is unread mail.
  const subject =
    expandedDetail?.subject ||
    (expandedIndex >= 0
      ? ordered[expandedIndex]?.subject
      : ordered[ordered.length - 1]?.subject) ||
    t("page.webmail.no_subject");
  const unreadBadgeCount = unreadCount ?? 0;

  const hasMultipleRecipients = Boolean(
    expandedDetail &&
    (expandedDetail.to?.length ?? 0) + (expandedDetail.cc?.length ?? 0) > 1,
  );
  const primaryRecipientLabel = useMemo(() => {
    const toList = expandedDetail?.to ?? [];
    if (toList.length === 0) return t("webmail_next.to_me");
    const first = toList[0]?.name || toList[0]?.email || "";
    const extraCount = toList.length - 1 + (expandedDetail?.cc?.length ?? 0);
    return extraCount > 0 ? `${first} +${extraCount}` : first;
  }, [expandedDetail?.to, expandedDetail?.cc, t]);

  return (
    <div
      data-testid="thread-stack"
      className="flex-1 flex flex-col min-h-0 ws-mail-canvas"
      aria-label={t("webmail_next.thread_stack_label", {
        count: totalThreadCount,
      })}
    >
      {/* Single minimalist floating top icon toolbar */}
      <div
        data-testid="thread-action-bar"
        className="h-12 px-3 sm:px-5 flex items-center justify-between gap-2 shrink-0 flex-nowrap"
      >
        <div className="flex items-center gap-1 min-w-0 shrink-0">
          {topLeadingSlot}
          <button
            type="button"
            data-testid="thread-mark-read"
            onClick={onMarkThreadRead}
            aria-label={t("webmail_next.mark_read")}
            title={t("webmail_next.mark_read")}
            className="ws-mail-toolbar-btn ws-press"
          >
            <MailOpen className="w-4 h-4" />
          </button>
          <button
            type="button"
            data-testid="thread-archive"
            onClick={onArchiveThread}
            aria-label={t("webmail_next.archive")}
            title={t("webmail_next.archive")}
            className="ws-mail-toolbar-btn ws-press"
          >
            <Archive className="w-4 h-4" />
          </button>
          <button
            type="button"
            data-testid="thread-delete"
            onClick={onDeleteThread}
            aria-label={t("webmail_next.delete")}
            title={t("webmail_next.delete")}
            className="ws-mail-toolbar-btn hover:text-[var(--um-danger-strong)] ws-press"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 ml-auto shrink-0">
          <span
            data-testid="thread-count-label"
            className="hidden sm:inline text-xs text-[var(--um-ink-muted)] tabular-nums mr-1"
          >
            {countLabel}
          </span>
          <button
            type="button"
            data-testid="thread-prev"
            onClick={goPrev}
            disabled={expandedIndex <= 0}
            aria-disabled={expandedIndex <= 0}
            aria-label={t("webmail_next.thread_prev")}
            title={t("webmail_next.thread_prev")}
            className="ws-mail-toolbar-btn disabled:opacity-35 ws-press"
          >
            <ChevronUp className="w-4 h-4" />
          </button>
          <button
            type="button"
            data-testid="thread-next"
            onClick={goNext}
            disabled={expandedIndex < 0 || expandedIndex >= ordered.length - 1}
            aria-disabled={
              expandedIndex < 0 || expandedIndex >= ordered.length - 1
            }
            aria-label={t("webmail_next.thread_next")}
            title={t("webmail_next.thread_next")}
            className="ws-mail-toolbar-btn disabled:opacity-35 ws-press"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
          {topTrailingSlot}
        </div>
      </div>

      {/* Scrollable Vellum Editorial canvas */}
      <div
        ref={scrollRef}
        data-testid="thread-stack-scroll"
        className="flex-1 overflow-y-auto px-3 sm:px-7 pb-8 pt-1"
      >
        <div className="max-w-[820px] mx-auto space-y-3">
          {/* Unified editorial Subject Header Bar */}
          <div
            data-testid="thread-subject-bar"
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-1 pb-1"
          >
            <h2
              className="text-[19px] font-semibold leading-[1.32] tracking-[-0.02em] text-[var(--um-ink-emphasis)] break-words min-w-0 flex-1"
              title={subject}
            >
              {subject}
            </h2>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {folderName && (
                <span
                  data-testid="reading-folder-pill"
                  className="ws-mail-folder-pill"
                >
                  {folderName}
                </span>
              )}
              <span
                data-testid="thread-total-badge"
                title={countLabel}
                className="ws-mail-folder-pill tabular-nums"
              >
                {totalBadgeLabel}
              </span>
              {unreadBadgeCount > 0 && (
                <span
                  data-testid="thread-unread-badge"
                  aria-label={t("webmail_next.thread_unread_badge", {
                    count: unreadBadgeCount,
                  })}
                  title={t("webmail_next.thread_unread_badge", {
                    count: unreadBadgeCount,
                  })}
                  className="shrink-0 h-5 px-2 rounded-full bg-[var(--um-cta)] text-[var(--um-cta-foreground)] text-[11px] font-semibold leading-5 text-center tabular-nums"
                >
                  {unreadBadgeCount}
                </span>
              )}
              {labelChips}
            </div>
          </div>

          {beforeStackSlot}

          {ordered.map((member) => {
            const memberCardKey = threadMemberKey(member);
            const isExpanded = isExpandedMember(member);
            const isSentMember =
              sentFolderName != null &&
              (member.folder ?? "").toLowerCase() ===
                sentFolderName.toLowerCase();
            const unread = !(member.flags || []).includes("\\Seen");
            const isStarred = (member.flags || []).includes("\\Flagged");
            const name = isSentMember
              ? t("webmail_next.sent_self")
              : senderName(member);
            const senderEmail = member.from?.[0]?.email || "";
            const avatarTone = avatarToneClass(senderEmail || name);
            const shortDate = formatListDate(member.date, locale, {
              yesterday: t("webmail_next.date_yesterday"),
            });
            const fullDate = formatFullDate(member.date, locale);
            const snippet =
              member.preview && member.preview !== member.subject
                ? member.preview
                : member.subject || "";

            return (
              <div
                key={memberCardKey}
                ref={(el) => {
                  if (el) cardRefs.current.set(memberCardKey, el);
                  else cardRefs.current.delete(memberCardKey);
                }}
                data-testid={`thread-card-${member.uid}`}
                data-expanded={isExpanded ? "true" : "false"}
                className={`ws-mail-card rounded-xl transition-shadow ${
                  isExpanded ? "" : "opacity-95 hover:opacity-100"
                }`}
              >
                <div
                  role={isExpanded ? undefined : "button"}
                  tabIndex={isExpanded ? -1 : 0}
                  ref={(el) => {
                    if (el) headerRefs.current.set(memberCardKey, el);
                    else headerRefs.current.delete(memberCardKey);
                  }}
                  data-testid={`thread-card-header-${member.uid}`}
                  aria-expanded={isExpanded}
                  onClick={() => onExpand(member.uid, member.folder_enc)}
                  onKeyDown={
                    isExpanded
                      ? undefined
                      : (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onExpand(member.uid, member.folder_enc);
                          }
                        }
                  }
                  className={`w-full px-4 sm:px-5 py-3.5 rounded-t-xl flex items-center gap-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-primary)] focus-visible:outline-offset-[-2px] select-none ${
                    isExpanded ? "" : "cursor-pointer rounded-b-xl"
                  }`}
                >
                  <div
                    aria-hidden
                    data-testid={`thread-card-avatar-${memberCardKey}`}
                    data-sent={isSentMember ? "true" : undefined}
                    className={`w-9 h-9 rounded-full text-[13px] font-semibold flex items-center justify-center shrink-0 ${avatarTone} ${
                      isSentMember ? "ring-2 ring-[var(--um-ink)]/30" : ""
                    }`}
                  >
                    {senderInitial(member)}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`truncate text-[14px] leading-5 ${
                          unread || isExpanded
                            ? "font-semibold text-[var(--um-ink-emphasis)]"
                            : "font-medium text-[var(--um-ink-read)]"
                        }`}
                      >
                        {name}
                      </span>
                      {(isSentMember || (folderLabel && member.folder_enc)) && (
                        <span
                          data-testid={`thread-card-sent-${memberCardKey}`}
                          className="ws-mail-folder-pill shrink-0 !h-4 !px-1.5 !text-[10.5px]"
                        >
                          {folderLabel && member.folder_enc
                            ? folderLabel(member.folder_enc)
                            : t("webmail_next.sent_badge")}
                        </span>
                      )}
                    </div>

                    {!isExpanded ? (
                      <div className="truncate text-xs leading-4 text-[var(--um-ink-muted)] mt-0.5">
                        {snippet}
                      </div>
                    ) : (
                      <div
                        className="mt-0.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          data-testid="thread-header-details-toggle"
                          aria-expanded={headerDetailsOpen}
                          aria-label={
                            headerDetailsOpen
                              ? t("webmail_next.header_hide_details")
                              : t("webmail_next.header_show_details")
                          }
                          onClick={() => setHeaderDetailsOpen((prev) => !prev)}
                          className="inline-flex items-center gap-1 max-w-full text-xs text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] rounded px-1 -ml-1 py-0.5 transition-colors"
                        >
                          <ChevronRight
                            className={`w-3 h-3 shrink-0 transition-transform duration-150 ${
                              headerDetailsOpen ? "rotate-90" : ""
                            }`}
                            aria-hidden="true"
                          />
                          <span className="truncate">
                            {t("webmail_next.header_to_prefix")}{" "}
                            {primaryRecipientLabel}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div
                    className="shrink-0 flex items-center gap-1"
                    onClick={(e) => {
                      if (isExpanded) e.stopPropagation();
                    }}
                  >
                    <span
                      className="text-xs text-[var(--um-ink-muted)] tabular-nums mr-1"
                      title={fullDate}
                    >
                      {shortDate === "—"
                        ? t("webmail_next.date_missing")
                        : shortDate}
                    </span>

                    {isExpanded && expandedDetail && (
                      <>
                        <button
                          type="button"
                          onClick={() => onReply(expandedDetail)}
                          aria-label={t("page.webmail.compose_reply")}
                          title={t("page.webmail.compose_reply")}
                          className="ws-mail-toolbar-btn"
                        >
                          <Reply className="w-4 h-4" />
                        </button>
                        {onToggleStar && (
                          <button
                            type="button"
                            data-testid={`thread-card-star-${member.uid}`}
                            aria-pressed={isStarred}
                            aria-label={
                              isStarred
                                ? t("webmail_next.remove_star")
                                : t("webmail_next.star")
                            }
                            title={
                              isStarred
                                ? t("webmail_next.remove_star")
                                : t("webmail_next.star")
                            }
                            onClick={() =>
                              onToggleStar(member.uid, member.folder_enc)
                            }
                            className={`ws-mail-toolbar-btn ${
                              isStarred ? "ws-mail-pin-active" : ""
                            }`}
                          >
                            <Pin
                              className={`w-4 h-4 ${
                                isStarred ? "fill-current" : ""
                              }`}
                            />
                          </button>
                        )}
                        {onDelete && (
                          <button
                            type="button"
                            data-testid={`thread-card-delete-${member.uid}`}
                            aria-label={t("webmail_next.delete")}
                            title={t("webmail_next.delete")}
                            onClick={() =>
                              onDelete(member.uid, member.folder_enc)
                            }
                            className="ws-mail-toolbar-btn hover:text-[var(--um-danger-strong)]"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </>
                    )}

                    <ChevronDown
                      className={`w-4 h-4 shrink-0 text-[var(--um-ink-muted)] transition-transform duration-150 ${
                        isExpanded ? "" : "-rotate-90"
                      }`}
                    />
                  </div>
                </div>

                {/* Collapsible header metadata + security details on expanded card */}
                {isExpanded && expandedDetail && (
                  <div
                    className="ws-disclosure"
                    data-open={headerDetailsOpen ? "true" : "false"}
                    data-testid="thread-header-details-panel"
                  >
                    <div className="ws-disclosure-inner">
                      <div className="px-4 sm:px-5 pb-3.5 pt-1 border-t border-[var(--um-border-subtle)] bg-[var(--um-surface-subtle)]/60 text-xs space-y-1.5">
                        <div className="flex items-baseline gap-2">
                          <span className="text-[var(--um-ink-muted)] shrink-0">
                            {t("webmail_next.from_label", "From")}:
                          </span>
                          <span className="text-[var(--um-ink)] break-all">
                            {formatAddressList(expandedDetail.from) ||
                              senderEmail ||
                              name}
                          </span>
                        </div>
                        {expandedDetail.to && expandedDetail.to.length > 0 && (
                          <div className="flex items-baseline gap-2">
                            <span className="text-[var(--um-ink-muted)] shrink-0">
                              {t("webmail_next.header_to_prefix")}
                            </span>
                            <span className="text-[var(--um-ink-secondary)] break-all">
                              {formatAddressList(expandedDetail.to)}
                            </span>
                          </div>
                        )}
                        {expandedDetail.cc && expandedDetail.cc.length > 0 && (
                          <div
                            data-testid="reading-cc-recipients"
                            className="flex items-baseline gap-2"
                          >
                            <span className="text-[var(--um-ink-muted)] shrink-0">
                              {t("page.webmail.compose_cc")}:
                            </span>
                            <span className="text-[var(--um-ink-secondary)] break-all">
                              {formatAddressList(expandedDetail.cc)}
                            </span>
                          </div>
                        )}
                        {expandedDetail.reply_to &&
                          expandedDetail.reply_to.length > 0 && (
                            <div
                              data-testid="reading-reply-to-recipients"
                              className="flex items-baseline gap-2"
                            >
                              <span className="text-[var(--um-ink-muted)] shrink-0">
                                {t("webmail_next.header_reply_to")}
                              </span>
                              <span className="text-[var(--um-ink-secondary)] break-all">
                                {formatAddressList(expandedDetail.reply_to)}
                              </span>
                            </div>
                          )}
                        {(securitySlot || contactActionSlot) && (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {securitySlot}
                            {contactActionSlot}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Smooth disclosure expand/collapse for message body */}
                <div
                  className="ws-disclosure"
                  data-open={isExpanded ? "true" : "false"}
                >
                  <div className="ws-disclosure-inner">
                    {isExpanded && (
                      <div
                        role="region"
                        aria-label={name}
                        data-testid={`thread-card-body-${member.uid}`}
                        className="rounded-b-xl border-t border-[var(--um-border-subtle)] px-4 sm:px-5 py-4"
                      >
                        {isDetailLoading && !expandedDetail ? (
                          <div className="um-skeleton-fade space-y-2">
                            <div className="h-3 w-2/3 rounded bg-[var(--um-border)]" />
                            <div className="h-3 w-1/2 rounded bg-[var(--um-border)]" />
                            <div className="h-24 w-full rounded bg-[var(--um-border)]" />
                          </div>
                        ) : (
                          bodySlot
                        )}

                        {expandedDetail && (
                          <div className="mt-5 pt-4 border-t border-[var(--um-border-subtle)] flex flex-wrap items-center justify-center gap-2.5">
                            <button
                              type="button"
                              data-testid="thread-card-reply"
                              onClick={() => onReply(expandedDetail)}
                              className="ws-mail-reply-pill ws-press"
                            >
                              <Reply className="w-3.5 h-3.5" />
                              <span>{t("webmail_next.reply")}</span>
                            </button>
                            {hasMultipleRecipients && (
                              <button
                                type="button"
                                data-testid="thread-card-reply-all"
                                onClick={() => onReplyAll(expandedDetail)}
                                className="ws-mail-reply-pill ws-press"
                              >
                                <ReplyAll className="w-3.5 h-3.5" />
                                <span>{t("webmail_next.reply_all")}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              data-testid="thread-card-forward"
                              onClick={() => onForward(expandedDetail)}
                              className="ws-mail-reply-pill ws-press"
                            >
                              <Forward className="w-3.5 h-3.5" />
                              <span>{t("webmail_next.forward")}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          {afterStackSlot}
        </div>
      </div>
    </div>
  );
}
