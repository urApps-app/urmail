import {
  useInboxArrivals,
  type ArrivalMonitor,
} from "../hooks/use-inbox-arrivals";
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  CheckSquare,
  MinusSquare,
  Square,
  ArrowUpDown,
  RefreshCw,
  Archive,
  Trash2,
  Mail,
  MailOpen,
  Pin,
  FolderInput,
  Inbox,
  SearchX,
  CheckCircle2,
  AlarmClock,
  Tag,
  ChevronDown,
  Check,
  Columns3,
  Rows3,
} from "lucide-react";
import { ApiRequestError } from "@/lib/api/client";
import { wsSelectSm } from "@/features/workspace/components/vellum";
import { WorkspaceSegmentedControl } from "@/features/workspace/components/segmented-control";
import type { DesktopLayoutMode } from "../use-webmail-preferences";
import { WebmailMessageRow } from "./webmail-message-row";
import {
  useWorkspaceRowBadges,
  WorkspaceUIActions,
} from "@/features/workspace/ui-actions";
import {
  WebmailRowContextMenu,
  type RowContextMenuState,
  type RowContextMenuActionHandlers,
  type ContextMenuFolder,
} from "./webmail-row-context-menu";
import { useMessageThreading } from "../hooks/use-message-threading";
import { useDelayedFlag } from "../hooks/use-delayed-flag";
import { Button } from "@/components/ui/button";
import { useDismissable } from "../hooks/use-dismissable";
import { MailListSkeleton, SkeletonRow } from "./webmail-skeleton";
import { WebmailEmptyState } from "./webmail-empty-state";
import type {
  BatchTarget,
  BulkAction,
  MailSelection,
} from "../hooks/use-mailbox-bulk-actions";
import { useRangeSelection } from "../hooks/use-range-selection";
import type {
  MessageSummary,
  MessageRef,
  MailboxSortKey,
  MailboxLabel,
} from "@/features/mailbox/mailbox-api";
import type { DensityMode, WebmailItem } from "../types";
import { decodeFolderName, sameMailbox, mailboxKey } from "../lib/folder-names";
import { THREAD_WEAK_AGGREGATION_THRESHOLD } from "../lib/thread-members-api";

/** Cross-folder result rows from other boxes are excluded from selection
 * and folder-scoped quick actions so bulk ops can never touch a same-
 * numeric-uid copy in the browsing folder (QA/UIUX review). */
/** Cross-folder/search row WITHOUT its own folder identity has UNKNOWN
 * provenance: it must not group, be selected, be written to, or open a
 * context menu. Only a trusted single-box view may borrow the browsing
 * box; isCrossFolder rows NEVER infer it (UIUX unified rule). */
function isUnknownProvenance(
  item: { folderEnc?: string },
  isCrossFolder: boolean,
): boolean {
  return isCrossFolder && item.folderEnc == null;
}

function isForeignRow(
  item: { folderEnc?: string },
  activeFolderEnc?: string,
): boolean {
  return (
    activeFolderEnc != null &&
    item.folderEnc != null &&
    !sameMailbox(item.folderEnc, activeFolderEnc)
  );
}

/** Payload type for dragging UIDs from the list onto a folder. */
export const MAILBOX_DRAG_TYPE = "application/x-urmail-mailbox-uids";

export interface SelectionApi {
  toggle: (uid: number, shift: boolean, meta: boolean, folder?: string) => void;
  remove: (refs: MessageRef[]) => void;
  run: (action: BulkAction) => boolean;
  runRow: (
    uid: number,
    folder: string | undefined,
    action: BulkAction,
    toggleStar: boolean,
  ) => boolean;
  clear: () => void;
  selected: () => number[];
}

interface MoveFolder {
  name: string;
  name_enc: string;
  displayName?: string;
}

interface WebmailMessageListProps {
  folderName: string;
  mailboxScope?: string;
  arrivals?: ArrivalMonitor;
  /** Encoded browsing folder — disambiguates same-uid rows in cross-folder
   * result sets (selection is folder-scoped). */
  activeFolderEnc?: string;
  /** Folder currently being read (search results may differ) — drives the
   * active-row highlight. */
  readingFolderEnc?: string;
  /** Composite cursor identity (folder of the cursor entry). */
  cursorFolderEnc?: string | null;
  /** True for cross-folder (mixed) search results — rows without
   * folder_enc there have UNKNOWN provenance (defensive boundary). */
  isCrossFolder?: boolean;
  messages: MessageSummary[];
  activeUid: number | null;
  cursorUid?: number | null;
  /** folderEnc disambiguates same-uid rows in cross-folder result sets. */
  onSelectMessage: (
    uid: number,
    folderEnc?: string,
    unknownProvenance?: boolean,
  ) => void;
  density: DensityMode;
  sort: MailboxSortKey;
  order: "asc" | "desc";
  onOpenFilters?: () => void;
  onSortChange: (sort: MailboxSortKey, order: "asc" | "desc") => void;
  onRefresh?: () => void;
  /** Hide the duplicate refresh button in the list header when the parent header already renders one. */
  hideHeaderRefresh?: boolean;
  isRefreshing?: boolean;
  onToggleStar?: (uid: number) => void;
  onArchiveMessage?: (uid: number) => void;
  onDeleteMessage?: (uid: number) => void;
  onToggleRead?: (uid: number) => void;
  moveFolders?: MoveFolder[];
  uidValidity?: number;
  bulkBusy?: boolean;
  scopeLabel?: string;
  trashEnc?: string;
  draftsEnc?: string;
  onDragTarget?: (target: BatchTarget | null) => void;
  onSelectMatching?: () => Promise<MailSelection | undefined>;
  onBatch?: (
    action: BulkAction,
    target: BatchTarget,
    to?: string,
    destinationLabel?: string,
    completed?: () => void,
    advance?: (snapshot: MailSelection) => void,
  ) => Promise<void>;
  onBulkArchive?: (uids: number[]) => void;
  onBulkTrash?: (uids: number[]) => void;
  onBulkRead?: (uids: number[]) => void;
  onBulkUnread?: (uids: number[]) => void;
  onBulkStar?: (uids: number[]) => void;
  onBulkMove?: (uids: number[], folderName: string) => void;
  onBulkLabel?: (uids: number[], keyword: string) => void;
  onBulkSnooze?: (uids: number[], untilIso: string) => void;
  onSnoozeRow?: (uid: number, untilIso: string, folderEnc?: string) => void;
  onToggleRowLabel?: (
    uid: number,
    keyword: string,
    active: boolean,
    folderEnc?: string,
  ) => void;
  onBindSelection?: (api: SelectionApi | null) => void;
  /** Row context menu (P1-1): folders for the move submenu. */
  contextFolders?: ContextMenuFolder[];
  /** Row context menu (P1-1): reuse the P0 semantic handlers. */
  contextHandlers?: RowContextMenuActionHandlers;
  partialSearch?: boolean;
  totalCount?: number;
  totalMessages?: number;
  conversationRevision?: number;
  conversationMode?: "indexed" | "individual";
  query?: string;
  hasMore?: boolean;
  nextPageFailed?: boolean;
  catchupFailed?: boolean;
  folderUnavailable?: boolean;
  cursorReset?: boolean;
  isLoadingMore?: boolean;
  isInitialLoading?: boolean;
  /** Fetch failure for the current view: show an error, never "no messages". */
  loadError?: Error | null;
  onNearEnd?: () => void;
  onLoadedUids?: (uids: number[]) => void;
  onVisibleEntriesChange?: (
    entries: Array<{ uid: number; folder_enc?: string }>,
  ) => void;
  /** Test and embedding override. Production measures the scroller. */
  viewportHeight?: number;
  /** B2-2 空态三场景：当前视图为搜索（无结果时展示 SearchX 空态）。 */
  isSearchView?: boolean;
  /** B2-2 空态动作：清除搜索条件。 */
  onClearSearch?: () => void;
  /** B2-2 空态动作：发起写信。 */
  onCompose?: () => void;
  /** B2-3：批量选择数量变化上报（移动端写信 FAB 让位批量条）。 */
  onSelectionCountChange?: (count: number) => void;
  labels?: MailboxLabel[];
  /** Embedded search + compose control bar rendered at top of the list pane. */
  topBarSlot?: React.ReactNode;
  /** True when browsing the primary Inbox (enables triage grouping by default). */
  isInbox?: boolean;
  /** Inbox triage grouping mode (persisted by workbench). */
  groupingMode?: "grouped" | "chronological";
  onGroupingModeChange?: (mode: "grouped" | "chronological") => void;
  onSetDensity?: (mode: DensityMode) => void;
  desktopLayout?: DesktopLayoutMode;
  onToggleDesktopLayout?: () => void;
  /** Optional account accent color class (`um-label-dot-*`). */
  accountColorClass?: string;
  /** Controlled quick filter tab (when provided, parent handles server-side filtering). */
  quickFilter?: MailQuickFilter;
  onQuickFilterChange?: (next: MailQuickFilter) => void;
}

export type MailQuickFilter = "all" | "unread" | "pinned" | "attachments";
type QuickFilter = MailQuickFilter;
type TriageSectionId = "pinned" | "unread" | "read";
type VirtualListEntry =
  | {
      kind: "section";
      id: TriageSectionId;
      label: string;
      count: number;
      hasMore?: boolean;
      collapsed: boolean;
    }
  | {
      kind: "message";
      item: WebmailItem;
    };

const SECTION_HEADER_HEIGHT = 34;

/** Group flat WebmailItem[] (parent + its consecutive expanded children) into
 * clusters so quick filters and triage sections never detach thread children
 * from their parent row. */
function groupItemClusters(list: WebmailItem[]): WebmailItem[][] {
  const clusters: WebmailItem[][] = [];
  for (const item of list) {
    if (item.isThreadChild && clusters.length > 0) {
      clusters[clusters.length - 1].push(item);
    } else {
      clusters.push([item]);
    }
  }
  return clusters;
}

export function WebmailMessageList({
  folderName,
  mailboxScope,
  arrivals,
  activeFolderEnc,
  readingFolderEnc,
  cursorFolderEnc,
  isCrossFolder = false,
  messages,
  activeUid,
  cursorUid = null,
  onSelectMessage,
  density,
  sort,
  order,
  onSortChange,
  onRefresh,
  hideHeaderRefresh = false,
  isRefreshing = false,
  onToggleStar,
  onArchiveMessage,
  onDeleteMessage,
  onToggleRead,
  moveFolders = [],
  uidValidity,
  bulkBusy = false,
  scopeLabel = folderName,
  trashEnc,
  draftsEnc,
  onDragTarget,
  onSelectMatching,
  onBatch,
  onBulkArchive,
  onBulkTrash,
  onBulkRead,
  onBulkUnread,
  onBulkStar,
  onBulkMove,
  onBulkLabel,
  onBulkSnooze,
  onSnoozeRow,
  onToggleRowLabel,
  onBindSelection,
  contextFolders = [],
  contextHandlers,
  totalCount,
  totalMessages,
  conversationRevision,
  conversationMode,
  query,
  hasMore,
  nextPageFailed,
  catchupFailed,
  folderUnavailable,
  cursorReset,
  partialSearch = false,
  isLoadingMore = false,
  isInitialLoading = false,
  loadError = null,
  onNearEnd,
  onLoadedUids,
  onVisibleEntriesChange,
  viewportHeight,
  isSearchView = false,
  onClearSearch,
  onCompose,
  onSelectionCountChange,
  labels = [],
  topBarSlot,
  isInbox = false,
  groupingMode,
  onGroupingModeChange,
  onSetDensity,
  desktopLayout = "split",
  onToggleDesktopLayout,
  accountColorClass,
  quickFilter: controlledQuickFilter,
  onQuickFilterChange,
}: WebmailMessageListProps) {
  const { t } = useTranslation();
  const [internalQuickFilter, setInternalQuickFilter] =
    useState<QuickFilter>("all");
  const isServerQuickFilter = Boolean(onQuickFilterChange);
  const quickFilter = isServerQuickFilter
    ? (controlledQuickFilter ?? "all")
    : internalQuickFilter;
  const setQuickFilter = (next: QuickFilter) => {
    if (onQuickFilterChange) {
      onQuickFilterChange(next);
    } else {
      setInternalQuickFilter(next);
    }
  };
  const [collapsedSections, setCollapsedSections] = useState<
    Set<TriageSectionId>
  >(() => new Set());
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuRef = useRef<HTMLDivElement>(null);
  const viewMenuButtonRef = useRef<HTMLButtonElement>(null);
  useDismissable(
    viewMenuOpen,
    viewMenuRef,
    () => setViewMenuOpen(false),
    viewMenuButtonRef,
  );
  useEffect(() => {
    if (!isServerQuickFilter) {
      setInternalQuickFilter("all");
    }
  }, [activeFolderEnc, query, isServerQuickFilter]);
  const effectiveGroupingMode =
    groupingMode ?? (isInbox ? "grouped" : "chronological");
  const { items, toggleThreadExpand } = useMessageThreading(
    messages,
    isCrossFolder ? undefined : activeFolderEnc,
    isCrossFolder,
    sort !== "date" || order !== "desc",
    isCrossFolder || conversationMode != null,
  );
  const keyOf = (
    folder: string | undefined,
    validity: number | undefined,
    uid: number,
  ) =>
    JSON.stringify([
      mailboxKey(folder ?? activeFolderEnc ?? ""),
      validity ?? (isCrossFolder ? undefined : uidValidity),
      uid,
    ]);
  const itemKey = (item: WebmailItem) =>
    item.conversationId ?? keyOf(item.folderEnc, item.uid_validity, item.uid);
  const messageKey = (m: MessageSummary) =>
    m.conversation_id ?? keyOf(m.folder_enc, m.uid_validity, m.uid);
  const usable = (m: MessageSummary) =>
    (conversationMode !== "indexed" ||
      (!!m.conversation_id && !!conversationRevision && !!uidValidity)) &&
    (!isCrossFolder || !!m.folder_enc) &&
    (onBatch
      ? !!(m.uid_validity || (!isCrossFolder && uidValidity))
      : !isForeignRow({ folderEnc: m.folder_enc }, activeFolderEnc));
  const candidates = messages.filter(usable);

  const parentRef = useRef<HTMLDivElement>(null);
  const incoming = useInboxArrivals(
    arrivals,
    messages,
    activeUid != null,
    parentRef,
  );
  // Remember only the initial placement. Flags, counts and message data stay live.
  const [reading, setReading] = useState<{
    uid: number;
    unread: boolean;
    row: WebmailItem;
    index: number;
  } | null>(null);
  const readingIndex = items.findIndex(
    (m) =>
      m.uid === activeUid &&
      !isForeignRow(m, readingFolderEnc ?? activeFolderEnc),
  );
  if (
    (reading?.uid ?? null) !== activeUid &&
    (activeUid == null || readingIndex >= 0)
  ) {
    const row = items[readingIndex];
    setReading(
      row
        ? {
            uid: row.uid,
            unread: row.isUnread && !row.isStarred,
            row,
            index: readingIndex,
          }
        : null,
    );
  }
  const heldUnread =
    reading?.uid === activeUid && reading?.unread ? reading.uid : null;
  const filteredItems = useMemo(() => {
    if (
      quickFilter === "unread" &&
      isServerQuickFilter &&
      reading &&
      reading.uid === activeUid &&
      readingIndex < 0 &&
      !folderUnavailable &&
      !loadError &&
      !isCrossFolder &&
      !isSearchView &&
      !reading.row.isThreadChild
    ) {
      const result = items.slice();
      result.splice(reading.index, 0, {
        ...reading.row,
        isUnread: false,
        unreadCount: 0,
        flags: [...(reading.row.flags ?? []), "\\Seen"],
      });
      return result;
    }
    if (isServerQuickFilter || quickFilter === "all") return items;
    const clusters = groupItemClusters(items);
    const out: WebmailItem[] = [];
    for (const cluster of clusters) {
      const head = cluster[0];
      const matches =
        quickFilter === "unread"
          ? head.isUnread || head.uid === heldUnread
          : quickFilter === "pinned"
            ? head.isStarred
            : head.hasAttachments;
      if (matches) out.push(...cluster);
    }
    return out;
  }, [
    items,
    quickFilter,
    isServerQuickFilter,
    heldUnread,
    reading,
    readingIndex,
    activeUid,
    isCrossFolder,
    isSearchView,
    folderUnavailable,
    loadError,
  ]);

  const triageGroupingActive =
    isInbox &&
    !isSearchView &&
    !isCrossFolder &&
    quickFilter === "all" &&
    sort === "date" &&
    order === "desc" &&
    effectiveGroupingMode === "grouped";

  const virtualEntries = useMemo<VirtualListEntry[]>(() => {
    if (!triageGroupingActive) {
      return filteredItems.map((item) => ({ kind: "message", item }));
    }
    const clusters = groupItemClusters(filteredItems);
    const pinned: WebmailItem[][] = [];
    const unread: WebmailItem[][] = [];
    const read: WebmailItem[][] = [];
    for (const cluster of clusters) {
      const head = cluster[0];
      if (head.isStarred) pinned.push(cluster);
      else if (head.isUnread || head.uid === heldUnread) unread.push(cluster);
      else read.push(cluster);
    }
    const nonEmptyBuckets = [pinned, unread, read].filter(
      (b) => b.length > 0,
    ).length;
    if (nonEmptyBuckets <= 1) {
      return filteredItems.map((item) => ({ kind: "message", item }));
    }
    const entries: VirtualListEntry[] = [];
    const pushSection = (
      id: TriageSectionId,
      label: string,
      bucket: WebmailItem[][],
    ) => {
      if (bucket.length === 0) return;
      const collapsed = collapsedSections.has(id);
      entries.push({
        kind: "section",
        id,
        label,
        count:
          id === "unread"
            ? bucket.filter(([m]) => m.isUnread).length
            : id === "read"
              ? bucket.length + unread.filter(([m]) => !m.isUnread).length
              : bucket.length,
        hasMore: id === "read" && Boolean(hasMore),
        collapsed,
      });
      if (!collapsed) {
        for (const cluster of bucket) {
          for (const item of cluster) {
            entries.push({ kind: "message", item });
          }
        }
      }
    };
    pushSection("pinned", t("webmail_next.section_pinned", "Pinned"), pinned);
    pushSection(
      "unread",
      unread.length === 1 && !unread[0][0].isUnread
        ? t("webmail_next.section_unread_reading")
        : t("webmail_next.section_unread", "Unread"),
      unread,
    );
    pushSection("read", t("webmail_next.section_read", "Read"), read);
    return entries;
  }, [
    triageGroupingActive,
    filteredItems,
    collapsedSections,
    hasMore,
    t,
    heldUnread,
  ]);

  // Order selectable candidates by visible list order so Select All and Shift+Click
  // strictly match what is on screen (skipping filtered-out rows and collapsed sections).
  const candidateByKey = new Map<string, MessageSummary>();
  for (const m of candidates) {
    candidateByKey.set(messageKey(m), m);
  }
  const visibleCandidates: MessageSummary[] = [];
  const seenVisibleKeys = new Set<string>();
  for (const entry of virtualEntries) {
    if (entry.kind !== "message") continue;
    const key = itemKey(entry.item);
    if (seenVisibleKeys.has(key)) continue;
    const member = candidateByKey.get(key);
    if (!member) continue;
    seenVisibleKeys.add(key);
    visibleCandidates.push(member);
  }

  // `mail.message.row.badge`: one batch lookup for the loaded page of the
  // browsing folder (never per row, never for cross-folder result sets).
  const rowBadges = useWorkspaceRowBadges({
    folder: activeFolderEnc,
    uidValidity,
    uids: isCrossFolder
      ? []
      : candidates
          .filter(
            (m) =>
              m.folder_enc == null ||
              sameMailbox(m.folder_enc, activeFolderEnc),
          )
          .map((m) => m.uid),
  });
  const keys = visibleCandidates.map(messageKey);
  const { selected, toggle, selectAll, clear, setSelected } =
    useRangeSelection(keys);
  const [snapshot, setSnapshot] = useState<MailSelection | undefined>();
  const clearSelection = () => {
    clear();
    setSnapshot(undefined);
  };
  // Reset stale selection/snapshot whenever switching folder, search query, or quick filter.
  const selectionScopeRef = useRef({ activeFolderEnc, query, quickFilter });
  useEffect(() => {
    const prev = selectionScopeRef.current;
    if (
      prev.activeFolderEnc !== activeFolderEnc ||
      prev.query !== query ||
      prev.quickFilter !== quickFilter
    ) {
      selectionScopeRef.current = { activeFolderEnc, query, quickFilter };
      clear();
      setSnapshot(undefined);
    }
  }, [activeFolderEnc, query, quickFilter, clear]);
  const selectedRows = visibleCandidates.filter((m) =>
    selected.has(messageKey(m)),
  );
  const count =
    snapshot?.count ??
    selectedRows.reduce((sum, row) => sum + (row.conversation_count ?? 1), 0);
  const selectedList = selectedRows.map((m) => m.uid);
  const targetRefs = (rows: MessageSummary[]): MessageRef[] =>
    rows.map((m) => ({
      uid: m.uid,
      uid_validity: (m.uid_validity ?? uidValidity)!,
      folder_enc: (m.folder_enc ?? activeFolderEnc)!,
    }));
  const rowTarget = (
    rows: MessageSummary[],
    frozen?: MailSelection,
  ): BatchTarget => {
    if (frozen) return { snapshot: frozen, refs: undefined, label: scopeLabel };
    if (conversationMode === "indexed") {
      const revision = rows[0]?.conversation_revision ?? conversationRevision;
      // A later page can preserve list order across an index update while
      // carrying a different generation for actions on its own rows.
      const sameRevision = rows.every(
        (row) =>
          (row.conversation_revision ?? conversationRevision) === revision,
      );
      return {
        conversationScope: {
          folder: activeFolderEnc,
          uid_validity: uidValidity,
          conversation_revision: sameRevision ? revision : undefined,
          q: query || undefined,
          conversation_ids: rows.map((row) => row.conversation_id!),
        },
        label: scopeLabel,
      };
    }
    return { refs: targetRefs(rows), label: scopeLabel };
  };
  const runConversationAction = (item: WebmailItem, action: BulkAction) => {
    if (!item.conversationId || !onBatch) return false;
    const row = candidates.find(
      (m) => m.conversation_id === item.conversationId,
    );
    if (row && !bulkBusy) void onBatch(action, rowTarget([row]));
    return true;
  };
  const runSelection = (action: BulkAction, dest?: MoveFolder) => {
    if (!onBatch || !count) return false;
    if (!bulkBusy)
      void onBatch(
        action,
        rowTarget(selectedRows, snapshot),
        dest?.name_enc,
        dest?.displayName ?? dest?.name,
        clearSelection,
        snapshot || conversationMode === "indexed" ? setSnapshot : undefined,
      );
    return true;
  };
  const toggleSelect = (item: WebmailItem, shift: boolean) => {
    if (bulkBusy) return;
    if (snapshot) {
      setSnapshot(undefined);
      toggle(itemKey(item), false);
      return;
    }
    toggle(itemKey(item), shift);
  };
  const [moveOpen, setMoveOpen] = useState(false);
  const bulkMoveRef = useRef<HTMLDivElement>(null);
  const bulkMoveButtonRef = useRef<HTMLButtonElement>(null);
  useDismissable(
    moveOpen,
    bulkMoveRef,
    () => setMoveOpen(false),
    bulkMoveButtonRef,
  );
  const [bulkLabelOpen, setBulkLabelOpen] = useState(false);
  const bulkLabelRef = useRef<HTMLDivElement>(null);
  const bulkLabelButtonRef = useRef<HTMLButtonElement>(null);
  useDismissable(
    bulkLabelOpen,
    bulkLabelRef,
    () => setBulkLabelOpen(false),
    bulkLabelButtonRef,
  );
  const [bulkSnoozeOpen, setBulkSnoozeOpen] = useState(false);
  const bulkSnoozeRef = useRef<HTMLDivElement>(null);
  const bulkSnoozeButtonRef = useRef<HTMLButtonElement>(null);
  useDismissable(
    bulkSnoozeOpen,
    bulkSnoozeRef,
    () => setBulkSnoozeOpen(false),
    bulkSnoozeButtonRef,
  );
  const [quickRowMenu, setQuickRowMenu] = useState<{
    type: "snooze" | "label";
    uid: number;
    folderEnc?: string;
    flags: string[];
    x: number;
    y: number;
  } | null>(null);
  const quickRowMenuRef = useRef<HTMLDivElement>(null);
  useDismissable(quickRowMenu !== null, quickRowMenuRef, () =>
    setQuickRowMenu(null),
  );
  // C1 D-D: loaded member count per thread_id, for the pill's
  // "inline-expand vs open-stack" decision.
  const loadedThreadCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const message of messages) {
      if (message.thread_id != null) {
        counts.set(message.thread_id, (counts.get(message.thread_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [messages]);
  // P1-1: one row context menu instance for the whole list.
  const [menuState, setMenuState] = useState<RowContextMenuState | null>(null);
  const currentMenu =
    menuState &&
    items.some(
      (item) =>
        item.uid === menuState.uid &&
        mailboxKey(item.folderEnc ?? activeFolderEnc ?? "") ===
          mailboxKey(menuState.folder_enc ?? "") &&
        (item.uid_validity ?? uidValidity) === menuState.validity,
    )
      ? menuState
      : null;
  useEffect(() => {
    if (menuState && !currentMenu) setMenuState(null);
  }, [menuState, currentMenu]);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const openContextMenu = (
    uid: number,
    x: number,
    y: number,
    folderEnc?: string,
  ) => {
    // Composite identity: with same-uid rows from two boxes present, the
    // right-clicked ROW decides the target copy (QA/UIUX).
    const candidates = itemsRef.current.filter((item) => item.uid === uid);
    const target = folderEnc
      ? candidates.find((item) =>
          sameMailbox(item.folderEnc ?? activeFolderEnc, folderEnc),
        )
      : // No captured folder: a SINGLE folder-less row is accepted only in
        // a trusted single-box view. In cross-folder/search context its
        // provenance is unknown — never infer the browsing box, refuse.
        candidates.length === 1 &&
          candidates[0].folderEnc == null &&
          !isCrossFolder
        ? candidates[0]
        : undefined;
    if (!target) {
      return;
    }
    if (bulkBusy) return;
    const source = target.folderEnc ?? activeFolderEnc;
    const member = messages.find(
      (m) => usable(m) && messageKey(m) === itemKey(target),
    );
    const inSelection = selected.has(itemKey(target)) && count > 0;
    const multi = inSelection && (count > 1 || !!snapshot);
    const captured =
      onBatch &&
      (multi ||
        ((!!target.conversationId ||
          !sameMailbox(source, activeFolderEnc) ||
          candidates.length > 1) &&
          member))
        ? rowTarget(
            multi ? selectedRows : member ? [member] : [],
            multi ? snapshot : undefined,
          )
        : undefined;
    setMenuState({
      batch: captured,
      targetsSelection: multi,
      opensConversation:
        !!target.conversationId &&
        (target.threadCount ?? 0) > 1 &&
        (!multi || (!snapshot && selectedRows.length === 1)),
      count: multi ? count : target.conversationId ? target.threadCount : 1,
      isDraft: source != null && sameMailbox(source, draftsEnc),
      isTrash: multi
        ? snapshot
          ? snapshot.trash_count === snapshot.count
          : selectedRows.every((m) =>
              sameMailbox(m.folder_enc ?? activeFolderEnc, trashEnc),
            )
        : source != null && sameMailbox(source, trashEnc),
      validity: target.uid_validity ?? uidValidity,
      sourceFolders: multi
        ? snapshot
          ? undefined
          : [
              ...new Set(
                selectedRows.map(
                  (row) => row.folder_enc ?? activeFolderEnc ?? "",
                ),
              ),
            ]
        : source
          ? [source]
          : undefined,

      uid,
      subject: target.subject,
      // Bind the menu to the row's known folder at OPEN time. A legacy
      // row may borrow the browsing box ONLY in a trusted single-box view;
      // in search/mixed context its box is unknowable (menu refused above
      // unless the row itself carried folder_enc).
      folder_enc: target.folderEnc ?? activeFolderEnc,
      x,
      y,
      isUnread: target.isUnread,
      isPinned: target.isStarred,
    });
  };

  const openMenuRef = useRef(openContextMenu);
  openMenuRef.current = openContextMenu;
  // P1-1 keyboard parity: Shift+F10 or the Menu key opens the menu on the
  // focused (or cursor) row, anchored near that row.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "ContextMenu" &&
        !(event.shiftKey && event.key === "F10")
      )
        return;
      if (
        event.defaultPrevented ||
        document.querySelector('[role="dialog"], [role="menu"]')
      )
        return;
      const row = document.activeElement?.closest<HTMLElement>(
        "[data-testid^='mail-row-']",
      );
      if (!row && document.activeElement !== document.body) return;
      const uid = row
        ? Number(row.dataset.testid?.replace("mail-row-", ""))
        : (cursorUid ?? itemsRef.current[0]?.uid);
      if (uid == null || !contextHandlers) return;
      const folder = row?.dataset.folderEnc || cursorFolderEnc;
      const matches = itemsRef.current.filter(
        (it) =>
          it.uid === uid &&
          (!folder || sameMailbox(it.folderEnc ?? activeFolderEnc, folder)),
      );
      if (
        matches.length !== 1 ||
        (!onBatch && isForeignRow(matches[0], activeFolderEnc)) ||
        isUnknownProvenance(matches[0], isCrossFolder)
      )
        return;
      event.preventDefault();
      const rect = row?.getBoundingClientRect();
      openMenuRef.current(
        uid,
        rect?.left ?? 80,
        (rect?.bottom ?? 80) + 4,
        matches[0].folderEnc ?? activeFolderEnc,
      );
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    cursorUid,
    contextHandlers,
    activeFolderEnc,
    isCrossFolder,
    cursorFolderEnc,
    onBatch,
  ]);

  // Keep the denominator identical to the selectable set so a mixed
  // cross-folder list can still be fully deselected (QA sequence ④).
  const isAllSelected =
    !!snapshot || (keys.length > 0 && selectedRows.length === keys.length);
  const rowHeight =
    density === "comfortable" ? 94 : density === "list_only" ? 34 : 58;
  // B2-2 防闪：in-flight >300ms 才渲染骨架（<300ms 直接空→内容）。
  const showInitialSkeleton = useDelayedFlag(isInitialLoading, 300);

  const toggleSectionCollapse = (id: TriageSectionId) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // B2-2 场景三「全部已处理」：列表非空、全部已读、非搜索视图时在列表末尾提示。
  const allCaughtUp =
    !isSearchView &&
    quickFilter === "all" &&
    items.length > 0 &&
    (totalCount == null || messages.length >= totalCount) &&
    messages.every((m) =>
      m.conversation_unread == null
        ? m.flags?.includes("\\Seen")
        : m.conversation_unread === 0,
    );
  // Keep the key function bound to an immutable projection. A stable callback
  // reading a mutable ref leaves TanStack's same-length measurements stale.
  const layout = useMemo(() => {
    const offsets: number[] = [];
    let start = 0;
    const ids = virtualEntries.map((entry) => {
      offsets.push(start);
      start += entry.kind === "section" ? SECTION_HEADER_HEIGHT : rowHeight;
      if (entry.kind === "section") return "header:" + entry.id;
      const m = entry.item;
      return JSON.stringify([
        mailboxScope,
        mailboxKey(m.folderEnc ?? activeFolderEnc ?? ""),
        m.uid_validity ?? uidValidity,
        m.isThreadChild ? "member" : "row",
        m.conversationId ?? m.uid,
      ]);
    });
    return { ids, offsets, key: (i: number) => ids[i] };
  }, [virtualEntries, rowHeight, mailboxScope, activeFolderEnc, uidValidity]);
  const virtualizer = useVirtualizer({
    getItemKey: layout.key,
    count: virtualEntries.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) =>
      virtualEntries[index]?.kind === "section"
        ? SECTION_HEADER_HEIGHT
        : rowHeight,
    overscan: 8,
    initialRect: { width: 380, height: viewportHeight ?? 640 },
    ...(viewportHeight
      ? {
          observeElementRect: (
            _instance: unknown,
            cb: (rect: { width: number; height: number }) => void,
          ) => {
            cb({ width: 380, height: viewportHeight });
            return () => {};
          },
        }
      : {}),
  });
  useLayoutEffect(() => {
    virtualizer.measure();
  }, [
    virtualizer,
    rowHeight,
    triageGroupingActive,
    collapsedSections,
    quickFilter,
  ]);
  // Never let a refreshed projection widen an existing selection. Preserve the
  // first visible conversation and its scroll offset when it still exists.
  const previousView = useRef({
    revision: conversationRevision,
    next: arrivals?.next,
    layout,
    collapsedSections,
    cursorUid,
  });
  useLayoutEffect(() => {
    const prev = previousView.current;
    previousView.current = {
      revision: conversationRevision,
      next: arrivals?.next,
      layout,
      collapsedSections,
      cursorUid,
    };
    if (prev.revision !== conversationRevision) {
      setSelected(new Set());
      setSnapshot(undefined);
      setMenuState(null);
    }
    // A successful reveal can reset scrollTop before React commits the new
    // page. Skip anchoring only for the page crossing the acknowledged UIDNEXT.
    const revealed = incoming.revealedNext;
    const revealingPage =
      revealed != null &&
      prev.next != null &&
      prev.next < revealed &&
      arrivals?.next != null &&
      arrivals.next >= revealed;
    const el = parentRef.current;
    if (
      !el ||
      prev.layout === layout ||
      prev.collapsedSections !== collapsedSections ||
      (cursorUid != null && prev.cursorUid !== cursorUid) ||
      (el.scrollTop <= 1 && (activeUid == null || revealingPage))
    )
      return;
    const old = prev.layout;
    const top = el.scrollTop;
    const first = old.offsets.findIndex(
      (_, i) =>
        (old.offsets[i + 1] ?? Infinity) > top &&
        !old.ids[i].startsWith("header:"),
    );
    if (first < 0) return;
    const index = new Map(layout.ids.map((id, i) => [id, i]));
    for (let i = first; i < old.ids.length; i++) {
      if (old.ids[i].startsWith("header:")) continue;
      const current = index.get(old.ids[i]);
      if (current == null) continue;
      const shift = layout.offsets[current] - old.offsets[i];
      if (shift) el.scrollTop = top + shift;
      break;
    }
  }, [
    layout,
    arrivals?.next,
    incoming.revealedNext,
    conversationRevision,
    collapsedSections,
    cursorUid,
    activeUid,
    setSelected,
  ]);
  const virtualItems = virtualizer.getVirtualItems();
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;

  useEffect(() => {
    const visibleUids: number[] = [];
    const visibleEntries: Array<{ uid: number; folder_enc?: string }> = [];
    for (const entry of virtualEntries) {
      if (entry.kind === "message") {
        visibleUids.push(entry.item.uid);
        visibleEntries.push({
          uid: entry.item.uid,
          folder_enc: entry.item.folderEnc,
        });
      }
    }
    onLoadedUids?.(visibleUids);
    onVisibleEntriesChange?.(visibleEntries);
  }, [virtualEntries, onLoadedUids, onVisibleEntriesChange]);

  const lastCursor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (cursorUid == null) {
      lastCursor.current = undefined;
      return;
    }
    const identity = JSON.stringify([
      cursorUid,
      cursorFolderEnc,
      activeFolderEnc,
    ]);
    if (lastCursor.current === identity) return;
    const index = virtualEntries.findIndex(
      (entry) =>
        entry.kind === "message" &&
        entry.item.uid === cursorUid &&
        (!cursorFolderEnc ||
          sameMailbox(
            entry.item.folderEnc ?? activeFolderEnc,
            cursorFolderEnc,
          )),
    );
    if (index >= 0) {
      lastCursor.current = identity;
      virtualizerRef.current.scrollToIndex(index, { align: "auto" });
    }
  }, [cursorUid, cursorFolderEnc, activeFolderEnc, virtualEntries]);

  useEffect(() => {
    const element = parentRef.current;
    if (!element || !onNearEnd) return;
    const onScroll = () => {
      if (element.clientHeight <= 0) return;
      const remaining =
        element.scrollHeight - element.scrollTop - element.clientHeight;
      if (!nextPageFailed && remaining <= 240) onNearEnd();
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, [onNearEnd, items.length, nextPageFailed]);

  // Session-expiry return-to-position (REVIEW-FE-008): persist the browsing
  // folder's scroll offset so returning after re-login lands where the user
  // was. Throttled writes; keyed per folder; search views are excluded.
  const scrollScope =
    !mailboxScope &&
    !uidValidity &&
    sort === "date" &&
    order === "desc" &&
    quickFilter === "all"
      ? activeFolderEnc
      : JSON.stringify([
          mailboxScope,
          activeFolderEnc,
          uidValidity,
          quickFilter,
          sort,
          order,
        ]);
  const savedScrollFolderRef = useRef<string | null>(null);
  useEffect(() => {
    const element = parentRef.current;
    if (!element || !activeFolderEnc || isSearchView) return;
    let timer = 0;
    const onScroll = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        try {
          window.sessionStorage.setItem(
            `urmail.webmail.list-scroll:${scrollScope}`,
            String(Math.round(element.scrollTop)),
          );
        } catch {
          // Storage is optional.
        }
      }, 300);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      element.removeEventListener("scroll", onScroll);
      if (timer) window.clearTimeout(timer);
    };
  }, [activeFolderEnc, scrollScope, isSearchView]);

  useEffect(() => {
    if (!activeFolderEnc || isSearchView) return;
    if (savedScrollFolderRef.current === scrollScope) return;
    const element = parentRef.current;
    if (!element || isInitialLoading || items.length === 0) return;
    savedScrollFolderRef.current = scrollScope ?? null;
    try {
      const raw = window.sessionStorage.getItem(
        `urmail.webmail.list-scroll:${scrollScope}`,
      );
      const top = raw == null ? NaN : Number(raw);
      if (Number.isFinite(top) && top > 0) element.scrollTop = top;
    } catch {
      // Storage is optional.
    }
  }, [
    activeFolderEnc,
    scrollScope,
    isSearchView,
    isInitialLoading,
    items.length,
  ]);

  const loadedLabel =
    conversationMode === "indexed"
      ? t("webmail_next.conversation_range", {
          loaded: messages.length,
          rows: totalCount,
          count: totalMessages,
        })
      : partialSearch
        ? t("webmail_next.results_shown", { count: messages.length })
        : messages.length > 0
          ? t("webmail_next.loaded_range", {
              from: 1,
              to: messages.length,
              total: totalCount ?? messages.length,
            })
          : "";
  // Use the actual list width to choose the compact count.
  const formatCompactCount = (value: number) =>
    new Intl.NumberFormat().format(value);
  const loadedLabelShort =
    conversationMode === "indexed"
      ? totalMessages != null
        ? formatCompactCount(totalMessages)
        : totalCount != null
          ? formatCompactCount(totalCount)
          : messages.length > 0
            ? formatCompactCount(messages.length)
            : ""
      : partialSearch
        ? loadedLabel
        : messages.length > 0
          ? t("webmail_next.loaded_range_short", {
              from: 1,
              to: messages.length,
              total: totalCount ?? messages.length,
            })
          : "";

  useEffect(() => {
    onBindSelection?.({
      toggle: (uid, shift, _meta, folder) => {
        const matches = items.filter(
          (item) =>
            item.uid === uid &&
            (!folder || sameMailbox(item.folderEnc ?? activeFolderEnc, folder)),
        );
        if (matches.length === 1) toggleSelect(matches[0], shift);
      },
      clear: clearSelection,
      selected: () =>
        selectedRows.every((m) =>
          sameMailbox(m.folder_enc ?? activeFolderEnc, activeFolderEnc),
        )
          ? selectedList
          : [],
      run: runSelection,
      runRow: (uid, folder, action, toggleStar) => {
        if (conversationMode !== "indexed") return false;
        const row = items.find(
          (item) =>
            item.uid === uid &&
            sameMailbox(
              item.folderEnc ?? activeFolderEnc,
              folder ?? activeFolderEnc,
            ),
        );
        if (row)
          runConversationAction(
            row,
            toggleStar && row.isStarred ? "unstar" : action,
          );
        return true;
      },
      remove: (refs) => {
        setSelected((prev) => {
          const next = new Set(prev);
          for (const ref of refs)
            next.delete(keyOf(ref.folder_enc, ref.uid_validity, ref.uid));
          return next;
        });
      },
    });
    return () => onBindSelection?.(null);
  });
  useEffect(() => {
    onSelectionCountChange?.(count);
  }, [onSelectionCountChange, count]);

  const handleToggleSelectAll = () => {
    if (bulkBusy) return;
    if (count > 0) clearSelection();
    else selectAll();
  };

  const sortFields = ["date", "arrival", "subject", "from", "size"] as const;
  const shownSort = sort || "date";
  const shownOrder = order;
  const sortLabel = (
    field: (typeof sortFields)[number],
    direction: "asc" | "desc",
  ) => {
    const orderKind =
      field === "date" || field === "arrival"
        ? "time"
        : field === "size"
          ? "size"
          : "text";
    return `${t(`webmail_next.sort_field_${field}`)} · ${t(`webmail_next.sort_${orderKind}_${direction}`)}`;
  };

  const runBulk = (kind: BulkAction, action?: (uids: number[]) => void) => {
    if (runSelection(kind)) {
      setMoveOpen(false);
      return;
    }
    if (!action || selectedList.length === 0) return;
    action(selectedList);
    clearSelection();
    setMoveOpen(false);
  };

  const dragStartUids = (item: WebmailItem, fallbackUids: number[]) => {
    if (onDragTarget) {
      const row = candidates.find((m) => messageKey(m) === itemKey(item));
      if (!row || bulkBusy) return [];
      const partOfSelection = selected.has(itemKey(item));
      const rows = partOfSelection ? selectedRows : [row];
      onDragTarget(rowTarget(rows, partOfSelection ? snapshot : undefined));
      return rows.map((m) => m.uid);
    }
    // Folder-scoped move may only start from a row whose box is known
    // (foreign/unknown provenance must never start a write chain).
    if (
      isForeignRow(item, activeFolderEnc) ||
      isUnknownProvenance(item, isCrossFolder)
    ) {
      return [];
    }
    // Dragging a member of the selection carries the whole selection;
    // otherwise it carries just this row.
    if (
      snapshot ||
      selectedRows.some(
        (m) => !sameMailbox(m.folder_enc ?? activeFolderEnc, activeFolderEnc),
      )
    )
      return [];
    const uids = selected.has(itemKey(item)) ? selectedList : fallbackUids;
    return uids;
  };

  const clampQuickMenuY = (rect: DOMRect, itemCount: number) => {
    const estimatedHeight = Math.min(280, Math.max(96, itemCount * 32 + 12));
    const maxY = Math.max(8, window.innerHeight - estimatedHeight - 8);
    if (rect.bottom + 4 <= maxY) return rect.bottom + 4;
    if (rect.top - estimatedHeight - 4 >= 8) {
      return rect.top - estimatedHeight - 4;
    }
    return maxY;
  };

  const rowActionsRef = useRef({
    onSelectMessage,
    toggleSelect,
    onToggleStar,
    toggleThreadExpand,
    onArchiveMessage,
    onDeleteMessage,
    onToggleRead,
    openContextMenu,
    runConversationAction,
    dragStartUids,
    onDragTarget,
  });
  rowActionsRef.current = {
    onSelectMessage,
    toggleSelect,
    onToggleStar,
    toggleThreadExpand,
    onArchiveMessage,
    onDeleteMessage,
    onToggleRead,
    openContextMenu,
    runConversationAction,
    dragStartUids,
    onDragTarget,
  };

  const rowKey = (item: WebmailItem) => itemKey(item);
  // Highlight follows the full identity: the row's own folder (or the
  // browsing folder when it carries none) must equal the folder being
  // read (readingFolderEnc falls back to the browsing folder).
  const highlightEnc = readingFolderEnc ?? activeFolderEnc;
  const isRowActive = (item: WebmailItem) => {
    if (activeUid !== item.uid) return false;
    if (highlightEnc == null) return true;
    const rowEnc = item.folderEnc ?? activeFolderEnc;
    return rowEnc == null || sameMailbox(rowEnc, highlightEnc);
  };
  const renderMessageRow = (item: WebmailItem, showDivider = false) => {
    const foreign = isForeignRow(item, activeFolderEnc);
    const unknownProv = isUnknownProvenance(item, isCrossFolder);
    const canFolderQuickAct =
      (!foreign && !unknownProv) || Boolean(item.conversationId && onBatch);
    return (
      <WebmailMessageRow
        item={item}
        showArrival={shownSort === "arrival"}
        hideFolderBadge={
          !isCrossFolder &&
          activeFolderEnc != null &&
          sameMailbox(item.folderEnc ?? item.folder, activeFolderEnc)
        }
        labels={labels}
        badges={
          item.folderEnc == null || sameMailbox(item.folderEnc, activeFolderEnc)
            ? rowBadges.get(item.uid)
            : undefined
        }
        isSelected={selected.has(itemKey(item))}
        isActive={isRowActive(item)}
        selectionActive={count > 0}
        showDivider={showDivider}
        accountColorClass={accountColorClass}
        isCursor={
          cursorUid === item.uid &&
          (cursorFolderEnc == null ||
            sameMailbox(item.folderEnc ?? activeFolderEnc, cursorFolderEnc))
        }
        density={density}
        onSelect={() => {
          if (unknownProv) {
            rowActionsRef.current.onSelectMessage(
              item.uid,
              item.folderEnc,
              true,
            );
          } else {
            rowActionsRef.current.onSelectMessage(item.uid, item.folderEnc);
          }
        }}
        onToggleCheck={(event) => {
          if ((!onBatch && foreign) || unknownProv) return;
          rowActionsRef.current.toggleSelect(item, event.shiftKey);
        }}
        onToggleStar={
          canFolderQuickAct
            ? (event) => {
                event.stopPropagation();
                if (
                  rowActionsRef.current.runConversationAction(
                    item,
                    item.isStarred ? "unstar" : "star",
                  )
                )
                  return;
                if (foreign || unknownProv) return; // folder-scoped op
                rowActionsRef.current.onToggleStar?.(item.uid);
              }
            : undefined
        }
        onToggleThread={(event) => {
          event.stopPropagation();
          if (item.conversationId) {
            rowActionsRef.current.onSelectMessage(item.uid, item.folderEnc);
            return;
          }
          if (!item.threadId) return;
          // Q3 (interview 2026-11-26): this D-D conditional — fully loaded
          // → inline expansion, missing members → reading stack — is the
          // CONFIRMED terminal state; do not re-apply V0620 §7's original
          // "remove inline entirely" draft.
          // D-D (C1): inline expansion only when every member of the thread
          // is already loaded in the list; otherwise the pill opens the
          // reading stack, which progressively loads the missing members.
          const loaded = loadedThreadCounts.get(item.threadId) ?? 0;
          // Q4 giant-thread exemption (interview 2026-11-26): threads above
          // the server weak threshold (weak_aggregation, >20 members) never
          // inline-expand — children stay collapsed by default and the pill
          // remains the reading-stack entry.
          if (
            item.weakAggregation ||
            (item.threadCount ?? 0) > THREAD_WEAK_AGGREGATION_THRESHOLD
          ) {
            rowActionsRef.current.onSelectMessage(item.uid, item.folderEnc);
            return;
          }
          if ((item.threadCount ?? 0) > loaded) {
            rowActionsRef.current.onSelectMessage(item.uid, item.folderEnc);
            return;
          }
          rowActionsRef.current.toggleThreadExpand(
            item.threadGroupKey ?? String(item.threadId),
          );
        }}
        onArchive={
          onArchiveMessage && !foreign && !unknownProv
            ? (event) => {
                event.stopPropagation();
                if (
                  rowActionsRef.current.runConversationAction(item, "archive")
                )
                  return;
                rowActionsRef.current.onArchiveMessage?.(item.uid);
              }
            : undefined
        }
        onDelete={
          canFolderQuickAct
            ? (event) => {
                event.stopPropagation();
                if (rowActionsRef.current.runConversationAction(item, "trash"))
                  return;
                if (foreign || unknownProv) return; // folder-scoped op
                rowActionsRef.current.onDeleteMessage?.(item.uid);
              }
            : undefined
        }
        onToggleRead={
          canFolderQuickAct
            ? (event) => {
                event.stopPropagation();
                if (
                  rowActionsRef.current.runConversationAction(
                    item,
                    item.isUnread ? "read" : "unread",
                  )
                )
                  return;
                if (foreign || unknownProv) return; // folder-scoped op
                rowActionsRef.current.onToggleRead?.(item.uid);
              }
            : undefined
        }
        onSnooze={
          onSnoozeRow && !foreign && !unknownProv
            ? (e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                setQuickRowMenu({
                  type: "snooze",
                  uid: item.uid,
                  folderEnc: item.folderEnc,
                  flags: item.flags ?? [],
                  x: Math.max(8, Math.min(rect.left, window.innerWidth - 200)),
                  y: clampQuickMenuY(rect, 3),
                });
              }
            : undefined
        }
        onLabel={
          onToggleRowLabel && labels.length > 0 && !foreign && !unknownProv
            ? (e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                setQuickRowMenu({
                  type: "label",
                  uid: item.uid,
                  folderEnc: item.folderEnc,
                  flags: item.flags ?? [],
                  x: Math.max(8, Math.min(rect.left, window.innerWidth - 200)),
                  y: clampQuickMenuY(rect, labels.length),
                });
              }
            : undefined
        }
        onContextMenu={
          unknownProv
            ? undefined
            : (x, y) => {
                if ((!onBatch && foreign) || unknownProv) return; // menu actions are folder-scoped
                rowActionsRef.current.openContextMenu(
                  item.uid,
                  x,
                  y,
                  item.folderEnc,
                );
              }
        }
        onEndDrag={
          onDragTarget
            ? () => rowActionsRef.current.onDragTarget?.(null)
            : undefined
        }
        onDragStartUids={(fallbackUids) =>
          rowActionsRef.current.dragStartUids(item, fallbackUids)
        }
      />
    );
  };

  return (
    <div
      data-testid="webmail-message-list"
      className="flex-1 min-h-0 flex flex-col bg-[var(--ws-mail-list-bg)] overflow-hidden select-none"
    >
      {topBarSlot}
      {catchupFailed && !nextPageFailed && items.length > 0 && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 px-3 py-1 text-xs"
        >
          {t("webmail_next.list_catchup_failed")}
          <Button
            type="button"
            variant="link"
            size="sm"
            disabled={isRefreshing}
            onClick={onRefresh}
            className="h-auto p-0 text-xs underline"
          >
            {t("action.retry")}
          </Button>
        </div>
      )}
      {cursorReset && (
        <p
          role="status"
          className="px-3 py-1 text-xs text-[var(--um-ink-secondary)]"
        >
          {t("webmail_next.list_reset")}
        </p>
      )}
      {isAllSelected &&
        !snapshot &&
        onSelectMatching &&
        (isCrossFolder ||
          partialSearch ||
          (totalCount ?? 0) > selectedRows.length) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="select-matching"
            disabled={bulkBusy}
            className="h-auto justify-start rounded-none px-3 py-2 text-left text-xs font-normal underline bg-[var(--um-surface-muted)]"
            onClick={async () => {
              const frozen = await onSelectMatching();
              if (frozen?.count) setSnapshot(frozen);
            }}
          >
            {t(
              isCrossFolder || partialSearch
                ? "webmail_next.select_matching"
                : "webmail_next.select_matching_count",
              { count: totalMessages ?? totalCount },
            )}
          </Button>
        )}
      {count > 0 ? (
        <div
          role="toolbar"
          aria-label={t("page.webmail.bulk_actions")}
          aria-busy={bulkBusy}
          inert={bulkBusy || undefined}
          data-testid="webmail-bulk-bar"
          className="h-9 max-md:h-10 px-2.5 border-b border-[var(--um-border)] bg-[var(--um-ink)] text-[var(--um-cta-foreground)] flex items-center justify-between text-xs shrink-0 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-20 max-md:border-b-0 max-md:border-t"
        >
          <div className="flex items-center gap-2">
            <Button
              data-testid="select-all-button"
              type="button"
              variant="ghost"
              size="icon"
              onClick={handleToggleSelectAll}
              className="h-7 w-7 p-1.5 rounded text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-foreground)]/10 hover:text-[var(--um-cta-foreground)]"
              aria-checked={isAllSelected ? "true" : "mixed"}
              aria-label={t("webmail_next.deselect_all")}
              title={t("webmail_next.deselect_all")}
            >
              {isAllSelected ? (
                <CheckSquare className="w-3.5 h-3.5" />
              ) : (
                <MinusSquare className="w-3.5 h-3.5" />
              )}
            </Button>
            <span data-testid="bulk-selected-label">
              {conversationMode === "indexed" && !snapshot
                ? t("webmail_next.conversation_selection", {
                    rows: selectedRows.length,
                    count,
                  })
                : t(
                    snapshot
                      ? "webmail_next.selected_matching"
                      : "webmail_next.selected_loaded",
                    { count },
                  )}
            </span>
          </div>
          <span data-testid="loaded-range" className="sr-only">
            {loadedLabel}
          </span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="bulk-archive"
              className="h-7 w-7 p-1.5 rounded text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-foreground)]/10 hover:text-[var(--um-cta-foreground)]"
              aria-label={t("webmail_next.bulk_archive")}
              onClick={() => runBulk("archive", onBulkArchive)}
            >
              <Archive className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="bulk-trash"
              className="h-7 w-7 p-1.5 rounded text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-foreground)]/10 hover:text-[var(--um-cta-foreground)]"
              aria-label={t("webmail_next.bulk_trash")}
              onClick={() => runBulk("trash", onBulkTrash)}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="bulk-read"
              className="h-7 w-7 p-1.5 rounded text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-foreground)]/10 hover:text-[var(--um-cta-foreground)]"
              aria-label={t("webmail_next.bulk_read")}
              onClick={() => runBulk("read", onBulkRead)}
            >
              <MailOpen className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="bulk-unread"
              className="h-7 w-7 p-1.5 rounded text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-foreground)]/10 hover:text-[var(--um-cta-foreground)]"
              aria-label={t("webmail_next.bulk_unread")}
              onClick={() => runBulk("unread", onBulkUnread)}
            >
              <Mail className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="bulk-star"
              className="h-7 w-7 p-1.5 rounded text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-foreground)]/10 hover:text-[var(--um-cta-foreground)]"
              aria-label={t("webmail_next.bulk_star")}
              onClick={() => runBulk("star", onBulkStar)}
            >
              <Pin className="w-3.5 h-3.5" />
            </Button>
            <div className="relative" ref={bulkMoveRef}>
              <button
                ref={bulkMoveButtonRef}
                type="button"
                data-testid="bulk-move"
                className="p-1.5 rounded hover:bg-[var(--um-cta-foreground)]/10"
                aria-label={t("webmail_next.bulk_move")}
                onClick={() => setMoveOpen((open) => !open)}
              >
                <FolderInput className="w-3.5 h-3.5" />
              </button>
              {moveOpen && (
                <div
                  data-testid="bulk-move-menu"
                  className="ws-mail-glass rounded-xl absolute right-0 top-7 max-md:top-auto max-md:bottom-9 z-20 min-w-36 py-1 text-[var(--um-ink)] ws-popover-in"
                >
                  {moveFolders
                    .filter(
                      (folder) =>
                        snapshot ||
                        !selectedRows.every((row) =>
                          sameMailbox(
                            row.folder_enc ?? activeFolderEnc,
                            folder.name_enc,
                          ),
                        ),
                    )
                    .map((folder) => (
                      <Button
                        key={folder.name_enc}
                        type="button"
                        variant="ghost"
                        className="w-full h-auto rounded-none justify-start font-normal text-left px-3 py-1.5 text-xs text-[var(--um-ink)] hover:bg-[var(--um-surface-muted)]"
                        onClick={() => {
                          if (!runSelection("move", folder)) {
                            onBulkMove?.(selectedList, folder.name);
                            clearSelection();
                          }
                          setMoveOpen(false);
                        }}
                      >
                        {folder.displayName ?? decodeFolderName(folder.name)}
                      </Button>
                    ))}
                </div>
              )}
            </div>
            {onBulkLabel && labels.length > 0 && (
              <div className="relative" ref={bulkLabelRef}>
                <button
                  ref={bulkLabelButtonRef}
                  type="button"
                  data-testid="bulk-label"
                  disabled={Boolean(snapshot)}
                  className="p-1.5 rounded hover:bg-[var(--um-cta-foreground)]/10 disabled:opacity-40 disabled:cursor-not-allowed"
                  aria-label={t("webmail_next.labels_title", "Labels")}
                  title={
                    snapshot
                      ? t("webmail_next.bulk_snapshot_unsupported")
                      : t("webmail_next.labels_title", "Labels")
                  }
                  onClick={() => setBulkLabelOpen((open) => !open)}
                >
                  <Tag className="w-3.5 h-3.5" />
                </button>
                {bulkLabelOpen && !snapshot && (
                  <div
                    data-testid="bulk-label-menu"
                    className="ws-mail-glass rounded-xl absolute right-0 top-7 max-md:top-auto max-md:bottom-9 z-20 min-w-40 py-1 text-[var(--um-ink)] ws-popover-in"
                  >
                    {labels.map((lbl) => (
                      <Button
                        key={lbl.id}
                        type="button"
                        variant="ghost"
                        className="w-full h-auto rounded-none justify-start font-normal flex items-center gap-2 text-left px-3 py-1.5 text-xs text-[var(--um-ink)] hover:bg-[var(--um-surface-muted)]"
                        onClick={() => {
                          onBulkLabel(selectedList, lbl.keyword);
                          clearSelection();
                          setBulkLabelOpen(false);
                        }}
                      >
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 um-label-dot-${lbl.color_idx % 8}`}
                        />
                        <span className="truncate">{lbl.name}</span>
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {onBulkSnooze && (
              <div className="relative" ref={bulkSnoozeRef}>
                <button
                  ref={bulkSnoozeButtonRef}
                  type="button"
                  data-testid="bulk-snooze"
                  disabled={Boolean(snapshot)}
                  className="p-1.5 rounded hover:bg-[var(--um-cta-foreground)]/10 disabled:opacity-40 disabled:cursor-not-allowed"
                  aria-label={t("webmail_next.snooze", "Snooze")}
                  title={
                    snapshot
                      ? t("webmail_next.bulk_snapshot_unsupported")
                      : t("webmail_next.snooze", "Snooze")
                  }
                  onClick={() => setBulkSnoozeOpen((open) => !open)}
                >
                  <AlarmClock className="w-3.5 h-3.5" />
                </button>
                {bulkSnoozeOpen && !snapshot && (
                  <div
                    data-testid="bulk-snooze-menu"
                    className="ws-mail-glass rounded-xl absolute right-0 top-7 max-md:top-auto max-md:bottom-9 z-20 min-w-44 py-1 text-[var(--um-ink)] ws-popover-in"
                  >
                    {[
                      {
                        label: t(
                          "webmail_next.snooze_later_today",
                          "Later today (+3h)",
                        ),
                        at: () => new Date(Date.now() + 3 * 3600 * 1000),
                      },
                      {
                        label: t(
                          "webmail_next.snooze_tomorrow",
                          "Tomorrow 09:00",
                        ),
                        at: () => {
                          const d = new Date();
                          d.setDate(d.getDate() + 1);
                          d.setHours(9, 0, 0, 0);
                          return d;
                        },
                      },
                      {
                        label: t(
                          "webmail_next.snooze_next_week",
                          "Next Monday 09:00",
                        ),
                        at: () => {
                          const d = new Date();
                          const delta = (8 - d.getDay()) % 7 || 7;
                          d.setDate(d.getDate() + delta);
                          d.setHours(9, 0, 0, 0);
                          return d;
                        },
                      },
                    ].map((opt) => (
                      <Button
                        key={opt.label}
                        type="button"
                        variant="ghost"
                        className="w-full h-auto rounded-none justify-start font-normal text-left px-3 py-1.5 text-xs text-[var(--um-ink)] hover:bg-[var(--um-surface-muted)]"
                        onClick={() => {
                          onBulkSnooze(selectedList, opt.at().toISOString());
                          clearSelection();
                          setBulkSnoozeOpen(false);
                        }}
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div
          className={`@container/list-header h-9 max-md:h-10 px-2.5 gap-1.5 ${
            isSearchView ? "border-b border-[var(--um-border)]" : ""
          } bg-[var(--ws-mail-list-bg)] flex flex-nowrap items-center justify-between text-xs text-[var(--um-ink-secondary)] shrink-0`}
        >
          <div className="flex flex-1 min-w-0 flex-nowrap items-center gap-1.5">
            <Button
              data-testid="select-all-button"
              type="button"
              variant="ghost"
              size="icon"
              disabled={keys.length === 0 || bulkBusy}
              onClick={handleToggleSelectAll}
              className="touch-target h-7 w-7 shrink-0 p-1.5 rounded-[var(--um-radius-md)] hover:bg-[var(--ws-mail-row-hover)] hover:text-[var(--um-ink)] disabled:opacity-40 transition-colors ws-press"
              aria-label={t("webmail_next.select_loaded")}
              title={t("webmail_next.select_loaded")}
            >
              <Square className="w-3.5 h-3.5" />
            </Button>
            <span
              data-testid="folder-name-header"
              className="truncate text-[14px] max-md:text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--um-ink-emphasis)]"
            >
              {decodeFolderName(folderName)}
            </span>
            <span
              data-testid="loaded-range"
              hidden={incoming.count > 0}
              title={loadedLabel || undefined}
              className="shrink-0 text-[11.5px] text-[var(--um-ink-muted)] tabular-nums"
            >
              <span className="hidden @min-[27rem]/list-header:inline">
                {loadedLabel}
              </span>
              <span className="@min-[27rem]/list-header:hidden">
                {loadedLabelShort}
              </span>
            </span>
            {incoming.count > 0 && (
              <button
                type="button"
                data-testid="new-mail-notice"
                aria-live="polite"
                disabled={incoming.loading}
                onClick={() => void incoming.reveal()}
                className="min-w-0 truncate rounded-full px-2 h-7 bg-[var(--um-ink)] text-[var(--um-cta-foreground)] font-medium focus-visible:outline-offset-2"
              >
                {t("webmail_next.new_arrivals", { count: incoming.count })}
              </button>
            )}
          </div>

          <div className="ml-auto flex items-center gap-1 shrink-0">
            {activeFolderEnc && !isCrossFolder && (
              <WorkspaceUIActions
                point="mail.folder.actions"
                context={{ folder: activeFolderEnc }}
                buttonClassName="h-7 rounded-full px-2.5 text-xs"
              />
            )}
            {onRefresh && !hideHeaderRefresh && (
              <Button
                data-testid="webmail-refresh-btn"
                type="button"
                variant="ghost"
                size="icon"
                onClick={onRefresh}
                disabled={isRefreshing}
                className="ws-mail-toolbar-btn h-7 w-7 touch-target p-1.5 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] ws-press"
                aria-label={t("webmail_next.refresh")}
                title={t("webmail_next.refresh")}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`}
                />
              </Button>
            )}

            {/* Consolidated View & Sort frosted popover menu */}
            <div className="relative" ref={viewMenuRef}>
              <button
                ref={viewMenuButtonRef}
                data-testid="webmail-view-menu-btn"
                type="button"
                aria-haspopup="menu"
                aria-expanded={viewMenuOpen}
                onClick={() => setViewMenuOpen((open) => !open)}
                className="ws-mail-toolbar-btn h-7 w-7 inline-flex items-center justify-center p-1.5 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                aria-label={t("webmail_next.view_menu", "View & Sort")}
                title={t("webmail_next.view_menu", "View & Sort")}
              >
                <ArrowUpDown className="h-3.5 w-3.5" />
              </button>
              {viewMenuOpen && (
                <div
                  role="menu"
                  data-testid="webmail-view-menu"
                  className="ws-mail-glass rounded-xl ws-popover-in absolute right-0 top-8 z-40 w-60 p-2 space-y-2 text-xs text-[var(--um-ink)]"
                >
                  {/* Sort selector */}
                  <div className="space-y-1">
                    <label className="block px-1 text-[11px] font-medium text-[var(--um-ink-muted)]">
                      {t("page.webmail.sort_by")}
                    </label>
                    <select
                      data-testid="sort-toggle-button"
                      aria-label={t("page.webmail.sort_by")}
                      title={sortLabel(shownSort, shownOrder)}
                      value={`${shownSort}:${shownOrder}`}
                      onChange={(event) => {
                        const [field, direction] =
                          event.target.value.split(":");
                        onSortChange(
                          field as MailboxSortKey,
                          direction as "asc" | "desc",
                        );
                      }}
                      className={`${wsSelectSm} !h-7 w-full text-xs whitespace-nowrap`}
                    >
                      {sortFields.map((field) =>
                        (["desc", "asc"] as const).map((direction) => (
                          <option
                            key={`${field}:${direction}`}
                            value={`${field}:${direction}`}
                          >
                            {sortLabel(field, direction)}
                          </option>
                        )),
                      )}
                    </select>
                  </div>

                  {/* Inbox Grouping toggle */}
                  {isInbox && onGroupingModeChange && (
                    <div className="pt-1.5 border-t border-[var(--um-border-subtle)] space-y-0.5">
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={effectiveGroupingMode === "grouped"}
                        data-testid="webmail-grouping-grouped"
                        onClick={() => {
                          onGroupingModeChange("grouped");
                          setViewMenuOpen(false);
                        }}
                        className="w-full h-7 px-2 rounded-[var(--um-radius-sm)] flex items-center justify-between gap-2 text-left hover:bg-[var(--ws-mail-row-hover)] transition-colors"
                      >
                        <span className="truncate">
                          {t(
                            "webmail_next.view_grouped",
                            "Grouped (Pinned / Unread / Read)",
                          )}
                        </span>
                        {effectiveGroupingMode === "grouped" && (
                          <Check className="w-3.5 h-3.5 shrink-0" />
                        )}
                      </button>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={effectiveGroupingMode === "chronological"}
                        data-testid="webmail-grouping-chronological"
                        onClick={() => {
                          onGroupingModeChange("chronological");
                          setViewMenuOpen(false);
                        }}
                        className="w-full h-7 px-2 rounded-[var(--um-radius-sm)] flex items-center justify-between gap-2 text-left hover:bg-[var(--ws-mail-row-hover)] transition-colors"
                      >
                        <span className="truncate">
                          {t(
                            "webmail_next.view_chronological",
                            "Chronological",
                          )}
                        </span>
                        {effectiveGroupingMode === "chronological" && (
                          <Check className="w-3.5 h-3.5 shrink-0" />
                        )}
                      </button>
                    </div>
                  )}

                  {/* Density selector */}
                  {onSetDensity && (
                    <div
                      data-testid="webmail-density-menu"
                      className="pt-1.5 border-t border-[var(--um-border-subtle)] space-y-0.5"
                    >
                      <div className="px-1 text-[11px] font-medium text-[var(--um-ink-muted)]">
                        {t("webmail_next.density_menu")}
                      </div>
                      {(["comfortable", "compact", "list_only"] as const).map(
                        (mode) => (
                          <button
                            key={mode}
                            type="button"
                            role="menuitemradio"
                            aria-checked={density === mode}
                            data-testid={`webmail-density-${mode}`}
                            onClick={() => {
                              onSetDensity(mode);
                              setViewMenuOpen(false);
                            }}
                            className="w-full h-7 px-2 rounded-[var(--um-radius-sm)] flex items-center justify-between gap-2 text-left hover:bg-[var(--ws-mail-row-hover)] transition-colors"
                          >
                            <span>{t(`webmail_next.density_${mode}`)}</span>
                            {density === mode && (
                              <Check className="w-3.5 h-3.5 shrink-0" />
                            )}
                          </button>
                        ),
                      )}
                    </div>
                  )}

                  {/* Layout & Utility actions */}
                  {(onToggleDesktopLayout ||
                    (onRefresh && hideHeaderRefresh)) && (
                    <div className="pt-1.5 border-t border-[var(--um-border-subtle)] space-y-0.5">
                      {onToggleDesktopLayout && (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="webmail-layout-toggle-btn"
                          onClick={() => {
                            onToggleDesktopLayout();
                            setViewMenuOpen(false);
                          }}
                          className="max-md:hidden w-full h-7 px-2 rounded-[var(--um-radius-sm)] flex items-center gap-2 text-left hover:bg-[var(--ws-mail-row-hover)] transition-colors"
                        >
                          {desktopLayout === "split" ? (
                            <Rows3 className="w-3.5 h-3.5 shrink-0 text-[var(--um-ink-secondary)]" />
                          ) : (
                            <Columns3 className="w-3.5 h-3.5 shrink-0 text-[var(--um-ink-secondary)]" />
                          )}
                          <span>
                            {t("webmail_next.toggle_layout", "Switch Layout")}
                          </span>
                        </button>
                      )}
                      {onRefresh && hideHeaderRefresh && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setViewMenuOpen(false);
                            onRefresh();
                          }}
                          className="w-full h-7 px-2 rounded-[var(--um-radius-sm)] flex items-center gap-2 text-left hover:bg-[var(--ws-mail-row-hover)] transition-colors"
                        >
                          <RefreshCw className="w-3.5 h-3.5 shrink-0 text-[var(--um-ink-secondary)]" />
                          <span>{t("webmail_next.refresh")}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Quick filter tabs */}
      {count === 0 && !isSearchView && (
        <div className="px-2.5 pb-1.5 pt-0.5 border-b border-[var(--um-border)] bg-[var(--ws-mail-list-bg)] shrink-0">
          <WorkspaceSegmentedControl<QuickFilter>
            testId="webmail-quick-filters"
            role="tablist"
            size="sm"
            fullWidth
            value={quickFilter}
            onValueChange={setQuickFilter}
            options={[
              {
                value: "all",
                label: t("webmail_next.filter_all", "All"),
                testId: "quick-filter-all",
              },
              {
                value: "unread",
                label: t("webmail_next.filter_unread", "Unread"),
                testId: "quick-filter-unread",
              },
              {
                value: "pinned",
                label: t("webmail_next.filter_pinned", "Pinned"),
                testId: "quick-filter-pinned",
              },
              {
                value: "attachments",
                label: t("webmail_next.filter_attachments", "Attachments"),
                testId: "quick-filter-attachments",
              },
            ]}
          />
        </div>
      )}

      <div
        ref={parentRef}
        data-testid="message-rows-container"
        className="flex-1 overflow-y-auto contain-strict will-change-scroll max-md:pb-24"
        style={{ contain: "layout paint" }}
      >
        {filteredItems.length === 0 && items.length === 0 ? (
          showInitialSkeleton ? (
            <div key="list-skeleton">
              <MailListSkeleton
                testId="list-initial-skeleton"
                rows={8}
                rowHeight={rowHeight}
              />
            </div>
          ) : loadError ? (
            <div
              key="list-error"
              data-testid="list-load-error"
              role="alert"
              className="h-full flex flex-col items-center justify-center gap-2 text-xs text-[var(--um-ink-secondary)] px-6 text-center"
            >
              <Mail className="w-6 h-6 opacity-40" />
              <p>
                <span>
                  {folderUnavailable
                    ? t("webmail_next.folder_unavailable")
                    : catchupFailed
                      ? t("webmail_next.list_catchup_failed")
                      : loadError instanceof ApiRequestError && loadError.code
                        ? t(`error.${loadError.code}`, {
                            defaultValue: t("webmail_next.list_load_failed"),
                          })
                        : t("webmail_next.list_load_failed")}
                </span>
              </p>
              {onRefresh && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onRefresh}
                  className="h-auto px-3 py-1 rounded border-[var(--um-border)] text-xs font-normal text-[var(--um-ink)] hover:bg-[var(--um-surface-muted)] transition-colors"
                >
                  <span>{t("action.retry")}</span>
                </Button>
              )}
            </div>
          ) : isInitialLoading ? (
            // REVIEW-UIUX-015: data has not arrived and the skeleton delay
            // has not elapsed — stay blank instead of flashing "empty folder"
            // on a slow first load.
            <div key="list-loading" data-testid="list-loading" />
          ) : isSearchView ? (
            <div key="list-empty-search" className="h-full">
              <WebmailEmptyState
                testId="empty-search"
                icon={SearchX}
                title={t(
                  partialSearch
                    ? "webmail_next.partial_search_empty"
                    : "webmail_next.empty_search_title",
                )}
                description={t("webmail_next.empty_search_body")}
                actionLabel={t("webmail_next.empty_search_action")}
                onAction={onClearSearch}
              />
            </div>
          ) : quickFilter !== "all" ? (
            <div key="list-empty-filter" className="h-full">
              <WebmailEmptyState
                testId="empty-quick-filter"
                icon={SearchX}
                title={t(
                  partialSearch
                    ? "webmail_next.partial_search_empty"
                    : quickFilter === "unread"
                      ? "webmail_next.empty_unread_title"
                      : quickFilter === "pinned"
                        ? "webmail_next.empty_pinned_title"
                        : "webmail_next.empty_attachments_title",
                )}
                description={t("webmail_next.empty_quick_filter_body")}
                actionLabel={t("webmail_next.filter_all", "All")}
                onAction={() => setQuickFilter("all")}
              />
            </div>
          ) : (
            <div key="list-empty-folder" className="h-full">
              <WebmailEmptyState
                testId="empty-folder"
                icon={Inbox}
                title={t("webmail_next.empty_folder_title")}
                description={t("webmail_next.empty_folder_body")}
                actionLabel={t("webmail_next.empty_folder_action")}
                onAction={onCompose}
              />
            </div>
          )
        ) : virtualEntries.length === 0 ? (
          <div key="list-empty-filter" className="h-full">
            <WebmailEmptyState
              testId="empty-quick-filter"
              icon={SearchX}
              title={t(
                quickFilter === "unread"
                  ? "webmail_next.empty_unread_title"
                  : quickFilter === "pinned"
                    ? "webmail_next.empty_pinned_title"
                    : quickFilter === "attachments"
                      ? "webmail_next.empty_attachments_title"
                      : "webmail_next.empty_search_title",
              )}
              description={t("webmail_next.empty_quick_filter_body")}
              actionLabel={t("webmail_next.filter_all", "All")}
              onAction={() => setQuickFilter("all")}
            />
          </div>
        ) : virtualItems.length > 0 ? (
          <div
            key="list-virtual"
            style={{
              height: virtualizer.getTotalSize(),
              position: "relative",
              width: "100%",
            }}
          >
            {virtualItems.map((virtualRow) => {
              const entry = virtualEntries[virtualRow.index];
              if (!entry) return null;
              if (entry.kind === "section") {
                return (
                  <div
                    key={virtualRow.key}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: SECTION_HEADER_HEIGHT,
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                    className="ws-mail-section-strip box-border px-2.5 flex items-center"
                  >
                    <button
                      type="button"
                      data-testid={`triage-section-${entry.id}`}
                      aria-expanded={!entry.collapsed}
                      onClick={() => toggleSectionCollapse(entry.id)}
                      className="w-full h-7 px-1.5 rounded-[var(--um-radius-sm)] flex items-center justify-between gap-2 text-[11.5px] font-semibold tracking-tight text-[var(--um-ink-secondary)] hover:bg-[var(--ws-mail-row-hover)] hover:text-[var(--um-ink)] transition-colors"
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <ChevronDown
                          className={`w-3.5 h-3.5 shrink-0 text-[var(--um-ink-muted)] transition-transform duration-[160ms] ease-[var(--ws-ease-out)] ${
                            entry.collapsed ? "-rotate-90" : ""
                          }`}
                        />
                        {entry.id === "pinned" && (
                          <Pin className="w-3 h-3 shrink-0 ws-mail-pin-active fill-current" />
                        )}
                        <span className="truncate">{entry.label}</span>
                      </span>
                      <span className="px-1.5 py-0.5 rounded-full bg-[var(--um-surface-muted)] text-[10.5px] font-medium text-[var(--um-ink-muted)] tabular-nums leading-none">
                        {entry.count}
                        {entry.hasMore ? "+" : ""}
                      </span>
                    </button>
                  </div>
                );
              }
              const nextEntry = virtualEntries[virtualRow.index + 1];
              const showDivider =
                nextEntry?.kind === "message" &&
                !isRowActive(nextEntry.item) &&
                !selected.has(itemKey(nextEntry.item));
              return (
                <div
                  key={virtualRow.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: rowHeight,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  className="box-border px-2 py-px"
                >
                  {renderMessageRow(entry.item, showDivider)}
                </div>
              );
            })}
          </div>
        ) : (
          <div key="list-flat">
            {virtualEntries.map((entry, idx) =>
              entry.kind === "section" ? (
                <div
                  key={`section:${entry.id}`}
                  className="ws-mail-section-strip px-2.5 h-[34px] flex items-center"
                >
                  <button
                    type="button"
                    data-testid={`triage-section-${entry.id}`}
                    aria-expanded={!entry.collapsed}
                    onClick={() => toggleSectionCollapse(entry.id)}
                    className="w-full h-7 px-1.5 rounded-[var(--um-radius-sm)] flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[var(--um-ink-secondary)] hover:bg-[var(--ws-mail-row-hover)]"
                  >
                    <span className="flex items-center gap-1.5">
                      <ChevronDown
                        className={`w-3.5 h-3.5 transition-transform ${
                          entry.collapsed ? "-rotate-90" : ""
                        }`}
                      />
                      {entry.id === "pinned" && (
                        <Pin className="w-3 h-3 ws-mail-pin-active fill-current" />
                      )}
                      <span>{entry.label}</span>
                    </span>
                    <span className="text-[10.5px] text-[var(--um-ink-muted)] tabular-nums">
                      {entry.count}
                      {entry.hasMore ? "+" : ""}
                    </span>
                  </button>
                </div>
              ) : (
                <div key={rowKey(entry.item)} className="contents">
                  {renderMessageRow(
                    entry.item,
                    virtualEntries[idx + 1]?.kind === "message" &&
                      !isRowActive(
                        (
                          virtualEntries[idx + 1] as {
                            kind: "message";
                            item: WebmailItem;
                          }
                        ).item,
                      ) &&
                      !selected.has(
                        itemKey(
                          (
                            virtualEntries[idx + 1] as {
                              kind: "message";
                              item: WebmailItem;
                            }
                          ).item,
                        ),
                      ),
                  )}
                </div>
              ),
            )}
          </div>
        )}
        {allCaughtUp && (
          <div data-testid="list-all-caught-up" className="py-8">
            <WebmailEmptyState
              icon={CheckCircle2}
              title={t("webmail_next.empty_all_done_title")}
              description={t("webmail_next.empty_all_done_body")}
            />
          </div>
        )}
        {hasMore && !isLoadingMore && (
          <div className="p-2 text-center">
            {nextPageFailed && (
              <p role="alert">
                {t(
                  catchupFailed
                    ? "webmail_next.list_catchup_failed"
                    : "webmail_next.list_next_failed",
                )}
              </p>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="list-load-more"
              className="h-auto rounded px-3 py-1.5 text-xs font-normal hover:bg-[var(--um-row-hover)]"
              onClick={onNearEnd}
            >
              {t(
                nextPageFailed ? "action.retry" : "webmail_next.list_more_rows",
              )}
            </Button>
          </div>
        )}
        {isLoadingMore && (
          <div data-testid="list-page-skeleton" aria-busy="true">
            <SkeletonRow height={rowHeight} />
          </div>
        )}
        <div aria-hidden="true" className="h-24 shrink-0 md:hidden" />
      </div>
      {contextHandlers && (
        <WebmailRowContextMenu
          state={currentMenu}
          folders={contextFolders}
          handlers={contextHandlers}
          onBatch={(action, dest) => {
            if (menuState?.batch)
              void onBatch?.(
                action,
                menuState.batch,
                dest?.name_enc,
                dest?.displayName ?? dest?.name,
                menuState.targetsSelection ? clearSelection : undefined,
                menuState.targetsSelection &&
                  (menuState.batch.snapshot ||
                    menuState.batch.conversationScope)
                  ? setSnapshot
                  : undefined,
              );
          }}
          onClose={() => setMenuState(null)}
        />
      )}
      {quickRowMenu && (
        <div
          ref={quickRowMenuRef}
          data-testid="row-quick-action-menu"
          className="ws-mail-glass rounded-xl fixed z-50 w-48 py-1 text-xs ws-popover-in"
          style={{ left: quickRowMenu.x, top: quickRowMenu.y }}
        >
          {quickRowMenu.type === "snooze" &&
            onSnoozeRow &&
            [
              {
                label: t(
                  "webmail_next.snooze_later_today",
                  "Later today (+3h)",
                ),
                at: () => new Date(Date.now() + 3 * 3600 * 1000),
              },
              {
                label: t("webmail_next.snooze_tomorrow", "Tomorrow 09:00"),
                at: () => {
                  const d = new Date();
                  d.setDate(d.getDate() + 1);
                  d.setHours(9, 0, 0, 0);
                  return d;
                },
              },
              {
                label: t("webmail_next.snooze_next_week", "Next Monday 09:00"),
                at: () => {
                  const d = new Date();
                  const delta = (8 - d.getDay()) % 7 || 7;
                  d.setDate(d.getDate() + delta);
                  d.setHours(9, 0, 0, 0);
                  return d;
                },
              },
            ].map((opt) => (
              <Button
                key={opt.label}
                type="button"
                variant="ghost"
                className="w-full h-auto rounded-none justify-start font-normal text-left px-3 py-1.5 text-xs text-[var(--um-ink)] hover:bg-[var(--um-surface-muted)]"
                onClick={() => {
                  onSnoozeRow(
                    quickRowMenu.uid,
                    opt.at().toISOString(),
                    quickRowMenu.folderEnc,
                  );
                  setQuickRowMenu(null);
                }}
              >
                {opt.label}
              </Button>
            ))}
          {quickRowMenu.type === "label" &&
            onToggleRowLabel &&
            labels.map((lbl) => {
              const active = (quickRowMenu.flags ?? []).includes(lbl.keyword);
              return (
                <Button
                  key={lbl.id}
                  type="button"
                  variant="ghost"
                  className="w-full h-auto rounded-none font-normal px-3 py-1.5 text-xs flex items-center justify-between gap-2 text-[var(--um-ink)] hover:bg-[var(--um-surface-muted)]"
                  onClick={() => {
                    onToggleRowLabel(
                      quickRowMenu.uid,
                      lbl.keyword,
                      active,
                      quickRowMenu.folderEnc,
                    );
                    setQuickRowMenu(null);
                  }}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 um-label-dot-${lbl.color_idx % 8}`}
                    />
                    <span className="truncate">{lbl.name}</span>
                  </span>
                  {active && <span className="text-[10px]">✓</span>}
                </Button>
              );
            })}
        </div>
      )}
    </div>
  );
}
