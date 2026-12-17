import {
  useWorkspaceUIActionList,
  WorkspaceUIActions,
} from "@/features/workspace/ui-actions";
import {
  decodeFolderName,
  getFolderDisplayName,
  isHiddenInternalFolder,
  sameMailbox,
} from "../lib/folder-names";
import { resolveSpecialFolder } from "../lib/special-folders";
import { MailboxAIPanel } from "@/features/mailbox/mailbox-ai-panel";
import {
  useMessageAISummaries,
  useWorkspaceAITasks,
} from "@/features/mailbox/use-mailbox-ai";
import { useWorkspaceTheme } from "@/features/workspace/workspace-theme-context";
import { useBuiltinAccess } from "@/features/workspace/builtin-access";
import {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  useContext,
  useEffectEvent,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { UNSAFE_NavigationContext } from "react-router-dom";
import type { ReadMarkDelay } from "../use-webmail-preferences";
import { useTranslation } from "react-i18next";
import i18n from "i18next";
import { usableMessageDate } from "@/features/mailbox/message-date";
import { formatFullDate } from "../lib/format-list-date";
import {
  Reply,
  ReplyAll,
  Forward,
  Trash2,
  Pin,
  ShieldAlert,
  ArrowLeft,
  Calendar,
  CheckSquare,
  UserPlus,
  Check,
  Mail,
  Sun,
  Moon,
  Tag,
  AlarmClock,
  BellOff,
  Filter,
  X,
  Archive,
  FolderInput,
  OctagonAlert,
  Printer,
  PanelRight,
  MoreHorizontal,
  ChevronRight,
  Sparkles,
  FileCode2,
  Download,
} from "lucide-react";
import {
  wsBtnSecondarySm,
  wsDialogContent,
} from "@/features/workspace/components/vellum";
import { useDismissable } from "../hooks/use-dismissable";
import { useDelayedFlag } from "../hooks/use-delayed-flag";
import { avatarInitial } from "../lib/avatar-initial";
import { ReadingSkeleton, SkeletonBlock } from "./webmail-skeleton";
import { MailboxSecurityDetails } from "@/features/mailbox/mailbox-security-details";
import { WebmailAttachmentCard } from "./webmail-attachment-card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { MailboxInvitationPanel } from "@/features/mailbox/mailbox-invitation-panel";
import {
  applyMailPaperSurface,
  sanitizeHtmlMail,
} from "@/features/mailbox/sanitize-html-mail";
import {
  getCachedSanitizedHtml,
  sanitizeHtmlMailAsync,
  sanitizeWorkerAvailable,
} from "@/features/mailbox/sanitize-html-mail-async";
import {
  fetchAttachmentBlob,
  getMailboxToken,
  hasMailboxSession,
  unsubscribeMessage,
  type MailboxAddress,
  type MailboxLabel,
  type MailboxFolder,
  type MessageDetail,
  type MessageSummary,
} from "@/features/mailbox/mailbox-api";
import {
  peopleContacts,
  savePeopleContact,
  type PeopleContact,
} from "@/features/mailbox/mailbox-people-api";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { WebmailThreadStack } from "./webmail-thread-stack";
import {
  WebmailThreadSummaryBar,
  type ThreadSummaryState,
} from "./webmail-thread-summary-bar";
import { WebmailThreadNewerBar } from "./webmail-thread-newer-bar";
import { THREAD_LOAD_STEP } from "../lib/thread-members-api";

const EMPTY_INLINE_IMAGES: Record<string, string> = {};

function formatLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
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

async function fetchRawMessageResponse(
  folder: string,
  uid: number,
  validity: number,
  signal: AbortSignal,
) {
  const token = getMailboxToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(
    `/api/v1/mailbox/folders/${encodeURIComponent(folder)}/messages/${uid}/raw?uid_validity=${validity}`,
    {
      headers,
      signal,
      credentials: "include",
      cache: "no-store",
    },
  );
  if (!response.ok || !response.body) throw Error("raw read failed");
  return response;
}

interface WebmailReadingPaneProps {
  message: MessageDetail | null;
  folderEnc: string;
  readMarkDelay?: ReadMarkDelay;
  onVisibleRead?: (message: MessageDetail) => void;
  isLoading?: boolean;
  isError?: boolean;
  loadError?: Error | null;
  onRetry?: () => void;
  isGlobalRemoteImagesAllowed?: boolean;
  isManualRemoteImagesAllowed?: boolean;
  /** Loaded members of the selected thread (oldest→newest optional). */
  threadMembers?: MessageSummary[];
  /** Contract total for the stack count label (cross-box, all pages). */
  threadTotal?: number;
  /** Origin-folder unread count for the subject-bar badge (§11-1). */
  threadUnreadCount?: number;
  /** Composite identity (folder_enc:uid) of the expanded member (§11-5
   * same-uid cross-box safety); null falls back to uid matching. */
  threadExpandedKey?: string | null;
  /** §11-5 expansion relay: focus this card's header (composite key). */
  threadFocusKey?: string | null;
  /** Bumps on every relay so a repeated same-key target still re-focuses. */
  threadFocusNonce?: number;
  /** Sent folder name for the §11-4 cross-box badge. */
  threadSentFolderName?: string;
  threadFolderLabel?: (folder: string) => string;
  threadServerOrdered?: boolean;
  threadBounded?: boolean;
  /** total - loaded - newer; drives the giant-thread summary bar. */
  threadEarlierCount?: number;
  /** Unloaded newer members (deep anchor); renders the bottom entry. */
  threadNewerCount?: number;
  /** Undefined hides the summary bar entirely (no members API data). */
  threadSummaryState?: ThreadSummaryState;
  onLoadThreadEarlier?: () => void;
  onLoadThreadNewer?: () => void;
  onRetryThreadSummary?: () => void;
  onBack?: () => void;
  onReply?: (msg: MessageDetail) => void;
  onReplyAll?: (msg: MessageDetail) => void;
  onForward?: (msg: MessageDetail) => void;
  onDelete?: (uid: number, folderEnc?: string) => void;
  onToggleStar?: (uid: number, folderEnc?: string) => void;
  onLoadRemoteImages?: (uid: number) => void;
  onAlwaysTrustSender?: (senderEmail: string) => void;
  /** Switch the expanded stack card (loads that UID's detail). */
  onExpandThreadUid?: (uid: number, folderEnc?: string) => void;
  onMarkThreadRead?: () => void;
  onArchiveThread?: () => void;
  onDeleteThread?: () => void;
  mailPaperLight?: boolean;
  onToggleMailPaperLight?: () => void;
  labels?: MailboxLabel[];
  onToggleLabel?: (
    uid: number,
    keyword: string,
    active: boolean,
    folderEnc?: string,
  ) => void;
  onSnooze?: (uid: number, untilIso: string, folderEnc?: string) => void;
  onArchive?: (uid: number, folderEnc?: string) => void;
  onMoveToFolder?: (
    uid: number,
    targetFolderEnc: string,
    folderEnc?: string,
  ) => void;
  folders?: MailboxFolder[];
  onMarkUnread?: (uid: number, folderEnc?: string) => void;
  onReportSpam?: (uid: number, folderEnc?: string) => void;
  onCreateRuleFromMessage?: (msg: MessageDetail) => void;
  onOpenContacts?: (email?: string) => void;
  inlineReplySlot?: React.ReactNode;
  messageToolbarSlot?: React.ReactNode;
  messageBannerSlot?: React.ReactNode;
}

const FRAME_MIN_HEIGHT = 420;
// Generous ceiling against runaway measurement on pathological bodies;
// taller mail simply scrolls the pane instead of being clipped.
const FRAME_MAX_HEIGHT = 10000;

/**
 * Height of the frame's srcdoc content, measured from the parent side.
 * Requires sandbox="allow-same-origin" (no allow-scripts — the CSP meta
 * injected by the sanitizer keeps the body inert, so script execution is
 * impossible even though the document is same-origin).
 */
function measureFrameHeight(frame: HTMLIFrameElement): number {
  try {
    const doc = frame.contentDocument;
    if (!doc || !doc.body) return 0;
    const body = doc.body;
    const docEl = doc.documentElement;
    return Math.max(
      body ? body.scrollHeight : 0,
      docEl ? docEl.scrollHeight : 0,
      body ? body.offsetHeight : 0,
    );
  } catch {
    // Cross-origin or not yet loaded — keep the current height.
    return 0;
  }
}

/**
 * Observe whether the root document is currently in Dark Mode so HTML email
 * bodies default to warm Ink & Vellum dark paper in Dark Mode while always
 * rendering light paper in Light Mode (unless the user explicitly toggles
 * `mailPaperLight` in Dark Mode).
 */
function useDocumentDarkMode(): boolean {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== "undefined"
      ? document.documentElement.classList.contains("dark")
      : false,
  );
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const sync = () => setIsDark(root.classList.contains("dark"));
    sync();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return isDark;
}

/**
 * Apply warm Ink & Vellum theme tokens (resolved from live `--um-*` CSS
 * variables, zero hardcoded hex) when rendering dark-paper email HTML inside
 * the sandboxed iframe.
 */
function buildThemeAwareMailSrcDoc(
  sanitizedHtml: string,
  paperLight: boolean,
): string {
  const baseDoc = applyMailPaperSurface(sanitizedHtml, paperLight);
  if (paperLight || typeof document === "undefined") return baseDoc;
  const styles = window.getComputedStyle(document.documentElement);
  const bg = styles.getPropertyValue("--um-surface").trim();
  const ink = styles.getPropertyValue("--um-ink").trim();
  const subtle = styles.getPropertyValue("--um-surface-subtle").trim();
  const border = styles.getPropertyValue("--um-border-strong").trim();
  const link = styles.getPropertyValue("--brand-primary").trim();
  if (!bg || !ink) return baseDoc;
  const overrideCss =
    `html,body{color-scheme:dark;background-color:${bg}!important;color:${ink}!important}` +
    `body *{color:inherit!important;background-color:transparent!important${border ? `;border-color:${border}!important` : ""}}` +
    (subtle
      ? `blockquote,pre,code{background-color:${subtle}!important}` +
        `code{padding:1px 4px;border-radius:4px}` +
        (border
          ? `blockquote{border-left:3px solid ${border}!important;padding:10px 14px;border-radius:4px}`
          : "")
      : "") +
    (link ? `a,a *{color:${link}!important}` : "");
  return baseDoc.replace(
    /(<style\b[^>]*data-urmail-base="1"[^>]*>)([\s\S]*?)(<\/style>)/i,
    `$1$2${overrideCss}$3`,
  );
}

function SanitizedHtmlFrame({
  title,
  html,
  paperLight = true,
  onReady,
}: {
  title: string;
  html: string | null;
  paperLight?: boolean;
  onReady?: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [frameHeight, setFrameHeight] = useState(FRAME_MIN_HEIGHT);
  const resizeDebounce = useRef<number | null>(null);

  const remeasure = useCallback(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const height = measureFrameHeight(frame);
    if (height > 0) {
      setFrameHeight((prev) => {
        const next = Math.min(
          FRAME_MAX_HEIGHT,
          Math.max(FRAME_MIN_HEIGHT, Math.ceil(height)),
        );
        return Math.abs(prev - next) > 1 ? next : prev;
      });
    }
  }, []);

  // Re-measure once the srcdoc has parsed and again after its images
  // load — an <img> without intrinsic size collapses to ~0px, so the
  // first pass can undershoot.
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const handleLoad = useCallback(() => {
    onReady?.();
    remeasure();
    const doc = frameRef.current?.contentDocument;
    if (!doc) return;
    const pendingImages = Array.from(doc.images).filter((img) => !img.complete);
    for (const img of pendingImages) {
      img.addEventListener("load", remeasure, { once: true });
      img.addEventListener("error", remeasure, { once: true });
    }
  }, [remeasure, onReady]);

  // Body content that resizes without a load event (fonts, reflow after
  // webfont swap) — watch it from the parent while the document persists.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let observer: ResizeObserver | null = null;
    const attach = () => {
      const body = frame.contentDocument?.body;
      if (body && typeof ResizeObserver !== "undefined") {
        observer?.disconnect();
        observer = new ResizeObserver(() => {
          if (resizeDebounce.current != null) {
            window.clearTimeout(resizeDebounce.current);
          }
          resizeDebounce.current = window.setTimeout(() => {
            if (typeof window.requestAnimationFrame === "function") {
              window.requestAnimationFrame(remeasure);
            } else {
              remeasure();
            }
          }, 80);
        });
        observer.observe(body);
      }
    };
    const signalInteractiveReady = () => {
      const doc = frame.contentDocument;
      if (
        !doc ||
        doc.readyState === "loading" ||
        !doc.body ||
        !(doc.body.childNodes?.length > 0)
      ) {
        return false;
      }
      attach();
      onReadyRef.current?.();
      return true;
    };
    let pollTimer: number | undefined;
    const stopPoll = () => {
      if (pollTimer !== undefined) {
        window.clearInterval(pollTimer);
        pollTimer = undefined;
      }
    };
    const handleFrameLoad = () => {
      stopPoll();
      attach();
    };
    if (!signalInteractiveReady()) {
      pollTimer = window.setInterval(() => {
        if (signalInteractiveReady()) {
          stopPoll();
        }
      }, 40);
      frame.addEventListener("load", handleFrameLoad, { once: true });
    }
    return () => {
      stopPoll();
      frame.removeEventListener("load", handleFrameLoad);
      observer?.disconnect();
      if (resizeDebounce.current != null) {
        window.clearTimeout(resizeDebounce.current);
        resizeDebounce.current = null;
      }
    };
  }, [html, remeasure]);

  // A new message must not inherit the previous mail's height.
  useEffect(() => {
    setFrameHeight(FRAME_MIN_HEIGHT);
  }, [html]);

  // F4: the debounced height write can still land in the same frame that
  // the observer fired in, which raises Chrome's benign "ResizeObserver
  // loop" notification on every message open. Suppress exactly that
  // notification (both historical wordings) while the pane is mounted.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const isLoopNotice = (message: string) =>
      message ===
        "ResizeObserver loop completed with undelivered notifications." ||
      message === "ResizeObserver loop limit exceeded";
    const handleError = (event: ErrorEvent) => {
      if (isLoopNotice(event.message)) event.preventDefault();
    };
    window.addEventListener("error", handleError);
    return () => window.removeEventListener("error", handleError);
  }, []);

  if (html == null) {
    return (
      <div
        data-testid="mail-html-skeleton"
        aria-busy="true"
        className="um-skeleton-fade space-y-3"
      >
        <SkeletonBlock className="h-3 w-2/3" />
        <SkeletonBlock className="h-3 w-1/2" />
        <SkeletonBlock className="h-24 w-full" />
      </div>
    );
  }
  return (
    /* §11-6 mail-body-bucket: every HTML body renders on a defined white
       surface so mail-native dark backgrounds stay inside the bucket and
       never bleed onto the card — plain-text path has no bucket. */
    <div
      data-testid="mail-body-bucket"
      data-mail-body-bucket="true"
      className={`rounded-[var(--um-radius-md)] p-2 sm:p-3 max-w-full ${
        paperLight ? "bg-white" : "bg-[var(--um-surface)]"
      }`}
    >
      <iframe
        ref={frameRef}
        data-testid="mail-html-frame"
        title={title}
        // allow-same-origin (alone, never with allow-scripts) so the parent
        // can measure the srcdoc body; the sanitizer-injected CSP meta keeps
        // the document inert, preserving the XSS defense line.
        // O1 privacy posture (interview 2026-11-26, SSR-RENDER-PLAN-V2 §3):
        // dual sanitization (server render-time + client worker pass) plus
        // this same-origin sandboxed iframe is the CONFIRMED terminal
        // design — keep both layers and this sandbox mode unless a new
        // decision supersedes them.
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        className="w-full rounded border-0 bg-transparent"
        style={{
          height: frameHeight,
          minHeight: FRAME_MIN_HEIGHT,
        }}
        onLoad={handleLoad}
        srcDoc={buildThemeAwareMailSrcDoc(html, paperLight)}
      />
    </div>
  );
}

export function WebmailReadingPane({
  message,
  folderEnc,
  readMarkDelay = "manual",
  onVisibleRead,
  isLoading = false,
  isError = false,
  loadError = null,
  onRetry,
  isGlobalRemoteImagesAllowed = false,
  isManualRemoteImagesAllowed = false,
  threadMembers,
  threadTotal,
  threadUnreadCount,
  threadExpandedKey,
  threadFocusKey,
  threadFocusNonce,
  threadSentFolderName,
  threadFolderLabel,
  threadServerOrdered,
  threadBounded,
  threadEarlierCount,
  threadNewerCount,
  threadSummaryState,
  onLoadThreadEarlier,
  onLoadThreadNewer,
  onRetryThreadSummary,
  onBack,
  onReply,
  onReplyAll,
  onForward,
  onDelete,
  onToggleStar,
  onLoadRemoteImages,
  onAlwaysTrustSender,
  onExpandThreadUid,
  onMarkThreadRead,
  onArchiveThread,
  onDeleteThread,
  mailPaperLight = true,
  onToggleMailPaperLight,
  labels = [],
  onToggleLabel,
  onSnooze,
  onArchive,
  onMoveToFolder,
  folders = [],
  onMarkUnread,
  onReportSpam,
  onCreateRuleFromMessage,
  onOpenContacts,
  inlineReplySlot,
  messageToolbarSlot,
  messageBannerSlot,
}: WebmailReadingPaneProps) {
  const builtinAccess = useBuiltinAccess();
  const isDarkDocument = useDocumentDarkMode();
  const effectivePaperLight = !isDarkDocument || mailPaperLight;
  const { t } = useTranslation();
  const contactApiError = useApiErrorMessage("contacts.err_create");
  const queryClient = useContext(QueryClientContext) ?? null;
  const navContext = useContext(UNSAFE_NavigationContext);
  const [bodyReady, setBodyReady] = useState(false);
  const [pluginSidebarOpen, setPluginSidebarOpen] = useState(true);
  const hasReadingSidebar =
    useWorkspaceUIActionList("mail.reading.sidebar").length > 0;
  const hasToolbarPluginActions =
    useWorkspaceUIActionList("mail.message.toolbar").length > 0;
  const hasBannerPluginActions =
    useWorkspaceUIActionList("mail.message.banner").length > 0;
  const onFrameReady = useCallback(() => setBodyReady(true), []);
  const onTextMounted = useCallback(
    (node: HTMLPreElement | null) => setBodyReady(Boolean(node)),
    [],
  );
  const readHandled = useRef(false);
  const seen = message?.flags?.includes("\\Seen");

  const markVisible = useEffectEvent(() => {
    if (message && !readHandled.current && !document.hidden) {
      readHandled.current = true;
      onVisibleRead?.(message);
    }
  });
  useEffect(() => {
    if (seen) readHandled.current = true;
    if (
      !bodyReady ||
      readHandled.current ||
      readMarkDelay === "manual" ||
      isError
    )
      return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden && !readHandled.current) {
        timer = window.setTimeout(
          () => markVisible(),
          readMarkDelay === "instant" ? 0 : 5000,
        );
      }
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
    // Effect Events always see the latest callback without restarting the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen, bodyReady, readMarkDelay, isError]);

  const [labelMenuOpen, setLabelMenuOpen] = useState(false);
  const [snoozeMenuOpen, setSnoozeMenuOpen] = useState(false);
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [aiPanelMounted, setAiPanelMounted] = useState(false);
  const safeMode = Boolean(useWorkspaceTheme()?.safeMode?.active);
  const aiSessionReady = hasMailboxSession();
  const aiTasks = useWorkspaceAITasks(!safeMode && aiSessionReady);
  const aiMessageRef = useMemo(
    () =>
      message?.uid && message?.uid_validity && folderEnc
        ? {
            folder: decodeFolderName(folderEnc),
            uid: message.uid,
            uid_validity: message.uid_validity,
          }
        : undefined,
    [folderEnc, message?.uid, message?.uid_validity],
  );
  const aiSummaries = useMessageAISummaries(aiMessageRef, aiSessionReady);
  const savedSummaryBullets = useMemo(() => {
    const list = aiSummaries.summaries;
    if (!list.length) return [];
    const preferred = list.find((s) => s.is_default) ?? list[0];
    return (preferred?.result?.bullets ?? []).filter(Boolean);
  }, [aiSummaries.summaries]);
  const canShowAI = Boolean(
    aiMessageRef &&
    ((aiTasks.hasReadingTasks && !safeMode) || savedSummaryBullets.length > 0),
  );
  const [rawHeaders, setRawHeaders] = useState<string | null>(null);
  const [rawToolBusy, setRawToolBusy] = useState(false);
  const [rawToolError, setRawToolError] = useState(false);
  const rawControllerRef = useRef<AbortController | null>(null);
  const [customSnoozeAt, setCustomSnoozeAt] = useState("");
  const labelMenuRef = useRef<HTMLDivElement>(null);
  const labelButtonRef = useRef<HTMLButtonElement>(null);
  const snoozeMenuRef = useRef<HTMLDivElement>(null);
  const snoozeButtonRef = useRef<HTMLButtonElement>(null);
  const moveMenuRef = useRef<HTMLDivElement>(null);
  const moveButtonRef = useRef<HTMLButtonElement>(null);
  useDismissable(
    labelMenuOpen,
    labelMenuRef,
    () => setLabelMenuOpen(false),
    labelButtonRef,
  );
  useDismissable(
    snoozeMenuOpen,
    snoozeMenuRef,
    () => setSnoozeMenuOpen(false),
    snoozeButtonRef,
  );
  useDismissable(
    moveMenuOpen,
    moveMenuRef,
    () => setMoveMenuOpen(false),
    moveButtonRef,
  );

  const [unsubscribing, setUnsubscribing] = useState(false);
  const [unsubscribedDone, setUnsubscribedDone] = useState(false);
  // B2-2 防闪：详情请求 in-flight >300ms 才渲染阅读区骨架。
  const showReadingSkeleton = useDelayedFlag(isLoading, 300);
  const [localManualGranted, setLocalManualGranted] = useState(false);
  const [isAddingContact, setIsAddingContact] = useState(false);
  const [contactAdded, setContactAdded] = useState(false);
  const [contactError, setContactError] = useState<string | null>(null);
  const [contactToastVisible, setContactToastVisible] = useState(false);
  const contactToastTimerRef = useRef<number | null>(null);

  const activePhishing = message?.phishing;
  const activeRiskScore = activePhishing?.score;
  const activeRiskLevel = activePhishing?.risk_level ?? message?.risk_level;
  const activeIndicators = activePhishing?.indicators ?? message?.indicators;
  const autoExpandSecurity = Boolean(
    activeRiskLevel === "medium" ||
    activeRiskLevel === "high" ||
    activeRiskLevel === "critical" ||
    (activeRiskScore != null && activeRiskScore >= 0.3) ||
    message?.authentication?.status === "fail" ||
    message?.authentication?.reason === "receive_proof_invalid" ||
    message?.authentication?.reason === "receive_proof_content_changed",
  );
  const [headerDetailsOpen, setHeaderDetailsOpen] =
    useState(autoExpandSecurity);

  useEffect(() => {
    setHeaderDetailsOpen(autoExpandSecurity);
  }, [message?.uid, folderEnc, autoExpandSecurity]);

  const navigateToContacts = useCallback(
    (email?: string) => {
      setContactToastVisible(false);
      if (onOpenContacts) {
        onOpenContacts(email);
        return;
      }
      if (navContext?.navigator) {
        navContext.navigator.push("/workspace/contacts");
        return;
      }
      window.location.assign("/workspace/contacts");
    },
    [onOpenContacts, navContext],
  );

  const isImageAllowed = Boolean(
    isGlobalRemoteImagesAllowed ||
    isManualRemoteImagesAllowed ||
    localManualGranted,
  );
  const useWorker = sanitizeWorkerAvailable();
  const [inlineImages, setInlineImages] =
    useState<Record<string, string>>(EMPTY_INLINE_IMAGES);
  const [workerHtml, setWorkerHtml] = useState<string | null>(() =>
    useWorker && message?.html
      ? getCachedSanitizedHtml(message.html, {
          allowRemoteImages: isImageAllowed,
          inlineImages: EMPTY_INLINE_IMAGES,
        })
      : null,
  );
  const lastSanitizedRef = useRef<{
    html: string;
    allowRemote: boolean;
    inlineImages: Record<string, string>;
  } | null>(null);
  const fallbackSanitizedHtml = useMemo(
    () =>
      !useWorker && message?.html
        ? sanitizeHtmlMail(message.html, {
            allowRemoteImages: isImageAllowed,
            inlineImages,
          })
        : "",
    [useWorker, message?.html, isImageAllowed, inlineImages],
  );

  useEffect(() => {
    // Reset on the FULL identity (folder+uid): switching between the same
    // numeric uid in two boxes must not carry the image grant over (QA).
    setLocalManualGranted(false);
    setContactAdded(false);
    setContactError(null);
    setContactToastVisible(false);
    if (contactToastTimerRef.current != null) {
      window.clearTimeout(contactToastTimerRef.current);
      contactToastTimerRef.current = null;
    }
    setInlineImages(EMPTY_INLINE_IMAGES);
    setLabelMenuOpen(false);
    setSnoozeMenuOpen(false);
    setMoveMenuOpen(false);
    setAiPanelOpen(false);
    setAiPanelMounted(false);
    setRawHeaders(null);
    setRawToolError(false);
    rawControllerRef.current?.abort();
    setUnsubscribing(false);
    setUnsubscribedDone(false);
  }, [message?.uid, folderEnc]);

  useEffect(() => {
    return () => {
      rawControllerRef.current?.abort();
      if (contactToastTimerRef.current != null) {
        window.clearTimeout(contactToastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const email = message?.from?.[0]?.email?.trim() || "";
    setContactAdded(false);
    setContactError(null);
    if (!email) {
      return;
    }
    const targetLower = email.toLowerCase();
    const hasMatchInList = (list: PeopleContact[] | undefined) =>
      Boolean(
        list?.some((c) =>
          c.emails?.some(
            (e) => e.address?.trim().toLowerCase() === targetLower,
          ),
        ),
      );

    if (queryClient) {
      const cached = queryClient.getQueriesData<{
        pages?: { contacts?: PeopleContact[] }[];
        contacts?: PeopleContact[];
      }>({ queryKey: ["people-contacts"] });
      for (const [, data] of cached) {
        if (!data) continue;
        if (hasMatchInList(data.contacts)) {
          setContactAdded(true);
          return;
        }
        if (data.pages?.some((page) => hasMatchInList(page.contacts))) {
          setContactAdded(true);
          return;
        }
      }
    }

    const controller = new AbortController();
    void Promise.resolve(peopleContacts(0, controller.signal, { q: email }))
      .then((res) => {
        if (controller.signal.aborted) return;
        if (hasMatchInList(res?.contacts)) {
          setContactAdded(true);
        }
      })
      .catch(() => {
        // Ignore lookup errors so reading pane stays clean
      });

    return () => {
      controller.abort();
    };
  }, [message?.from, queryClient]);

  useEffect(() => {
    if (!message?.uid || !message?.html || !message.attachments?.length) {
      setInlineImages((prev) =>
        prev === EMPTY_INLINE_IMAGES ? prev : EMPTY_INLINE_IMAGES,
      );
      return;
    }
    const htmlLower = message.html.toLowerCase();
    if (!htmlLower.includes("cid:")) {
      setInlineImages((prev) =>
        prev === EMPTY_INLINE_IMAGES ? prev : EMPTY_INLINE_IMAGES,
      );
      return;
    }
    const cidParts = message.attachments.filter((att) => att.content_id);
    if (cidParts.length === 0) {
      setInlineImages((prev) =>
        prev === EMPTY_INLINE_IMAGES ? prev : EMPTY_INLINE_IMAGES,
      );
      return;
    }
    let cancelled = false;
    void Promise.all(
      cidParts.map(async (att) => {
        try {
          const blob = await fetchAttachmentBlob(
            folderEnc,
            message.uid,
            att.part_id,
            message.uid_validity,
          );
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          });
          const cid = (att.content_id || "").replace(/^<|>$/g, "").trim();
          return cid && dataUrl ? ([cid, dataUrl] as const) : null;
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const map: Record<string, string> = {};
      for (const entry of entries) {
        if (!entry) continue;
        map[entry[0]] = entry[1];
        map[`cid:${entry[0]}`] = entry[1];
      }
      setInlineImages(Object.keys(map).length > 0 ? map : EMPTY_INLINE_IMAGES);
    });
    return () => {
      cancelled = true;
    };
  }, [
    message?.uid,
    message?.uid_validity,
    message?.html,
    message?.attachments,
    folderEnc,
  ]);

  useEffect(() => {
    if (!useWorker || !message?.html) {
      lastSanitizedRef.current = null;
      setWorkerHtml(null);
      return;
    }
    const cached = getCachedSanitizedHtml(message.html, {
      allowRemoteImages: isImageAllowed,
      inlineImages,
    });
    if (cached !== null) {
      lastSanitizedRef.current = {
        html: message.html,
        allowRemote: isImageAllowed,
        inlineImages,
      };
      setWorkerHtml(cached);
      return;
    }
    const prev = lastSanitizedRef.current;
    if (
      prev &&
      prev.html === message.html &&
      prev.allowRemote === isImageAllowed &&
      prev.inlineImages === inlineImages
    ) {
      return;
    }
    let cancelled = false;
    setWorkerHtml(null);
    void sanitizeHtmlMailAsync(message.html, {
      allowRemoteImages: isImageAllowed,
      inlineImages,
    }).then((html) => {
      if (!cancelled) {
        lastSanitizedRef.current = {
          html: message.html!,
          allowRemote: isImageAllowed,
          inlineImages,
        };
        setWorkerHtml(html);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [useWorker, message?.html, isImageAllowed, inlineImages]);

  const handleRawMessageTool = useCallback(
    async (mode: "headers" | "download") => {
      if (!message?.uid_validity || rawToolBusy) return;
      rawControllerRef.current?.abort();
      const abort = new AbortController();
      rawControllerRef.current = abort;
      setRawToolBusy(true);
      setRawToolError(false);
      try {
        const response = await fetchRawMessageResponse(
          folderEnc,
          message.uid,
          message.uid_validity,
          abort.signal,
        );
        const reader = response.body!.getReader();
        let total = 0;
        const chunks: Uint8Array[] = [];
        let headerText = "";
        const decoder = new TextDecoder();
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            const previous = total;
            total += value.length;
            if (mode === "headers") {
              headerText += decoder.decode(
                value.subarray(0, Math.max(0, 128 * 1024 - previous)),
                { stream: true },
              );
              const boundary = headerText.search(/\r?\n\r?\n/);
              if (boundary >= 0) {
                setRawHeaders(headerText.slice(0, boundary));
                return;
              }
              if (total >= 128 * 1024)
                throw Error("bounded header read exceeded");
            } else {
              if (total > 32 * 1024 * 1024)
                throw Error("bounded raw read exceeded");
              chunks.push(value);
            }
          }
          if (mode === "headers") {
            setRawHeaders(headerText);
            return;
          }
          const bytes = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.length;
          }
          const url = URL.createObjectURL(
            new Blob([bytes], { type: "message/rfc822" }),
          );
          const link = document.createElement("a");
          link.href = url;
          link.download = `message-${message.uid}.eml`;
          link.rel = "noopener";
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } finally {
          await reader.cancel().catch(() => {});
        }
      } catch {
        if (!abort.signal.aborted) setRawToolError(true);
      } finally {
        if (rawControllerRef.current === abort) setRawToolBusy(false);
      }
    },
    [folderEnc, message?.uid, message?.uid_validity, rawToolBusy],
  );

  if (showReadingSkeleton) {
    return (
      <div
        key="reading-skeleton"
        data-testid="webmail-reading-pane"
        className="flex-1 h-full ws-mail-canvas p-6"
      >
        <div className="max-w-[820px] mx-auto ws-mail-card rounded-xl p-6">
          <ReadingSkeleton
            testId="reading-skeleton"
            label={t("webmail_next.loading_message")}
          />
        </div>
      </div>
    );
  }

  if ((isError || loadError) && !message) {
    return (
      <div
        key="reading-error"
        data-testid="reading-load-error"
        role="alert"
        className="flex-1 h-full flex flex-col items-center justify-center gap-2 ws-mail-canvas text-xs text-[var(--um-ink-secondary)] px-6 text-center"
      >
        <div className="w-12 h-12 rounded-full bg-[var(--um-surface)] border border-[var(--um-border)] flex items-center justify-center mb-1">
          <Mail className="w-6 h-6 text-[var(--um-ink-secondary)]" />
        </div>
        <p>
          <span>
            {t("webmail_next.detail_load_failed", {
              defaultValue: "Couldn't load message.",
            })}
          </span>
        </p>
        {onRetry && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="reading-retry-button"
            onClick={onRetry}
            className="h-auto px-3 py-1 rounded-full border-[var(--um-border)] bg-[var(--um-surface)] text-xs font-normal text-[var(--um-ink)] hover:bg-[var(--um-surface-muted)] transition-colors"
          >
            <span>{t("action.retry")}</span>
          </Button>
        )}
      </div>
    );
  }

  if (isLoading && !message) {
    return (
      <div
        key="reading-loading"
        data-testid="reading-loading"
        className="flex-1 h-full ws-mail-canvas"
      />
    );
  }

  if (!message) {
    return (
      <div
        key="reading-empty"
        data-testid="webmail-reading-pane"
        className="flex-1 h-full flex flex-col items-center justify-center ws-mail-canvas px-6 text-xs text-[var(--um-ink-secondary)]"
      >
        <div className="ws-mail-card rounded-2xl px-8 py-9 max-w-sm w-full flex flex-col items-center text-center">
          <div className="w-11 h-11 rounded-full border border-[var(--um-border)] bg-[var(--um-surface-subtle)] flex items-center justify-center mb-3.5">
            <Mail className="w-5 h-5 text-[var(--um-ink-secondary)]" />
          </div>
          <span className="text-[14px] font-semibold leading-5 text-[var(--um-ink-emphasis)]">
            {t("webmail_next.empty_reading_title")}
          </span>
          <span className="mt-1.5 text-xs leading-relaxed text-[var(--um-ink-muted)]">
            {t("webmail_next.empty_reading_body")}
          </span>
          <div className="mt-5 pt-4 w-full border-t border-[var(--um-border-subtle)] flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-[11px] text-[var(--um-ink-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <kbd className="rounded border border-[var(--um-border-strong)] bg-[var(--um-surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--um-ink-secondary)]">
                J / K
              </kbd>
              <span>{t("webmail_next.shortcut_move")}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <kbd className="rounded border border-[var(--um-border-strong)] bg-[var(--um-surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--um-ink-secondary)]">
                C
              </kbd>
              <span>{t("webmail_next.shortcut_compose")}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <kbd className="rounded border border-[var(--um-border-strong)] bg-[var(--um-surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--um-ink-secondary)]">
                /
              </kbd>
              <span>{t("webmail_next.shortcut_search")}</span>
            </span>
          </div>
        </div>
      </div>
    );
  }

  const sender = message.from?.[0];
  const senderEmail = sender?.email || "";
  const senderName = sender?.name || senderEmail;
  const senderAvatarTone = avatarToneClass(senderEmail || senderName);
  // Context for declarative (DSL) app views only: lets a CRM card match the
  // sender and prefill a deal from the subject. Iframe apps never receive it.
  const slotViewContext = {
    from_email: senderEmail,
    from_name: sender?.name,
    subject: message.subject,
  };
  const isStarred = Boolean(
    Array.isArray(message.flags) && message.flags.includes("\\Flagged"),
  );
  const folderDisplayName =
    threadFolderLabel?.(folderEnc) ||
    folders.find((f) => f.name_enc === folderEnc)?.name ||
    decodeFolderName(folderEnc);
  const activeLabels = labels.filter((lbl) =>
    (message.flags || []).includes(lbl.keyword),
  );
  const hasMultipleRecipients =
    (message.to?.length ?? 0) + (message.cc?.length ?? 0) > 1;
  const primaryRecipientLabel = (() => {
    const toList = message.to ?? [];
    if (toList.length === 0) return t("webmail_next.to_me");
    const first = toList[0]?.name || toList[0]?.email || "";
    const extra = toList.length - 1 + (message.cc?.length ?? 0);
    return extra > 0 ? `${first} +${extra}` : first;
  })();

  // Server SanitizeHTML drops the <img> and emits note "remote_images_blocked".
  // It does not leave a remote src or inject data-blocked-src. HTML markers
  // remain only as a fallback if a body still contains them.
  const containsRemoteImages = Boolean(
    message.html &&
    (/<img\b[^>]*\bsrc\s*=\s*["']?https?:\/\//i.test(message.html) ||
      message.html.includes("data-blocked-src")),
  );
  const hasBlockedNote =
    Array.isArray(message.notes) &&
    message.notes.includes("remote_images_blocked");
  const hasBlockedImages =
    !isImageAllowed && (hasBlockedNote || containsRemoteImages);

  const handleShowImages = () => {
    setLocalManualGranted(true);
    if (message.uid) {
      onLoadRemoteImages?.(message.uid);
    }
  };

  const handleAlwaysTrust = () => {
    setLocalManualGranted(true);
    if (message.uid) {
      onLoadRemoteImages?.(message.uid);
    }
    onAlwaysTrustSender?.(senderEmail);
  };

  const handleAddContact = async () => {
    if (!senderEmail || contactAdded || isAddingContact) return;
    try {
      setIsAddingContact(true);
      setContactError(null);
      await savePeopleContact({
        display_name: senderName || senderEmail,
        given_name: "",
        family_name: "",
        emails: [{ address: senderEmail, label: "work" }],
        phones: [],
        note: "",
      });
      await queryClient?.invalidateQueries({ queryKey: ["people-contacts"] });
      setContactAdded(true);
      setContactToastVisible(true);
      if (contactToastTimerRef.current != null) {
        window.clearTimeout(contactToastTimerRef.current);
      }
      contactToastTimerRef.current = window.setTimeout(() => {
        setContactToastVisible(false);
      }, 5000);
    } catch (err) {
      setContactError(contactApiError(err));
    } finally {
      setIsAddingContact(false);
    }
  };

  const primaryDateStr = usableMessageDate(message.date)
    ? formatFullDate(message.date, i18n.language)
    : "";
  const receivedDateStr = message.received_date
    ? formatFullDate(message.received_date, i18n.language)
    : "";
  const arrivalDateStr = message.internal_date
    ? formatFullDate(message.internal_date, i18n.language)
    : "";
  const showReceivedInline =
    Boolean(receivedDateStr) &&
    (!primaryDateStr || receivedDateStr !== primaryDateStr);
  const showArrivalInline =
    Boolean(arrivalDateStr) &&
    (!primaryDateStr ||
      (arrivalDateStr !== primaryDateStr &&
        arrivalDateStr !== receivedDateStr));
  const dateTitleParts = [
    primaryDateStr || t("webmail_next.date_missing"),
    receivedDateStr &&
      t("webmail_next.date_received_at", { value: receivedDateStr }),
    arrivalDateStr &&
      t("webmail_next.date_arrival_at", { value: arrivalDateStr }),
  ].filter(Boolean);
  const messageDates = (
    <div
      title={dateTitleParts.join("\n")}
      className="shrink-0 text-right text-xs leading-5 text-[var(--um-ink-muted)] tabular-nums"
    >
      <div className="whitespace-nowrap">
        {primaryDateStr || t("webmail_next.date_missing")}
      </div>
      {showReceivedInline && (
        <div className="whitespace-nowrap">
          {t("webmail_next.date_received_at", {
            value: receivedDateStr,
          })}
        </div>
      )}
      {showArrivalInline && (
        <div className="whitespace-nowrap">
          {t("webmail_next.date_arrival_at", {
            value: arrivalDateStr,
          })}
        </div>
      )}
    </div>
  );
  const securityDetails = (
    <MailboxSecurityDetails
      key={`${folderEnc}:${message.uid_validity}:${message.uid}`}
      authentication={message.authentication}
      score={activeRiskScore}
      riskLevel={activeRiskLevel}
      indicators={activeIndicators}
    />
  );

  const contactActionSlot = (
    <>
      {contactAdded ? (
        <Button
          data-testid="btn-contact-saved-pill"
          type="button"
          variant="outline"
          size="sm"
          onClick={() => navigateToContacts(senderEmail)}
          className="h-auto flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-normal border-[var(--um-success-border)] text-[var(--um-success-text)] bg-[var(--um-success-fill)] hover:bg-[var(--um-success-fill)] hover:text-[var(--um-success-text)] hover:brightness-95 transition-colors"
          aria-label={t("webmail_next.contacts_already_saved")}
          title={t("webmail_next.contacts_already_saved")}
        >
          <Check className="w-3 h-3" />
          <span>{t("webmail_next.contacts_already_saved")}</span>
        </Button>
      ) : (
        <Button
          data-testid="btn-add-contact"
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleAddContact}
          disabled={!senderEmail || isAddingContact}
          className="h-auto flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-normal text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] hover:bg-[var(--um-border)] transition-colors disabled:opacity-50"
          aria-label={t("webmail_next.add_contact")}
          title={t("webmail_next.add_contact")}
        >
          <UserPlus className="w-3 h-3" />
          <span>{t("webmail_next.add_contact")}</span>
        </Button>
      )}
      {contactError && (
        <span
          role="alert"
          data-testid="contact-save-error"
          className="text-xs text-[var(--um-danger-text)]"
        >
          {contactError}
        </span>
      )}
    </>
  );

  const labelChipsNode =
    activeLabels.length > 0 ? (
      <>
        {activeLabels.map((lbl) => (
          <span
            key={lbl.id}
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium um-label-chip-${lbl.color_idx % 8}`}
          >
            {lbl.name}
          </span>
        ))}
      </>
    ) : null;

  const overflowMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-testid="reading-more-actions-button"
          className="ws-mail-toolbar-btn"
          aria-label={t("page.webmail.message_actions")}
          title={t("page.webmail.message_actions")}
        >
          <MoreHorizontal className="w-4 h-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-52 ws-mail-glass rounded-xl"
      >
        <DropdownMenuItem
          data-testid="reading-view-headers-button"
          disabled={rawToolBusy || !message.uid_validity}
          onSelect={() => void handleRawMessageTool("headers")}
        >
          <FileCode2 className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
          <span>{t("page.webmail.view_headers")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="reading-download-eml-button"
          disabled={rawToolBusy || !message.uid_validity}
          onSelect={() => void handleRawMessageTool("download")}
        >
          <Download className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
          <span>{t("page.webmail.download_eml")}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {onCreateRuleFromMessage && (
          <DropdownMenuItem
            data-testid="reading-create-rule-button"
            onSelect={() => onCreateRuleFromMessage(message)}
          >
            <Filter className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
            <span>{t("webmail_next.create_rule", "Create rule")}</span>
          </DropdownMenuItem>
        )}
        {builtinAccess.tasks && (
          <DropdownMenuItem
            data-testid="reading-create-task-button"
            onSelect={() => {
              const params = new URLSearchParams();
              params.set(
                "from_subject",
                message.subject || t("page.webmail.no_subject", "(No Subject)"),
              );
              params.set("from_folder", folderEnc);
              params.set("from_uid", String(message.uid));
              const url = `/workspace/tasks?${params.toString()}`;
              if (navContext?.navigator) {
                navContext.navigator.push(url);
              } else {
                window.location.assign(url);
              }
            }}
          >
            <CheckSquare className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
            <span>{t("workspace.tasks.action.create_from_mail")}</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          data-testid="reading-create-event-button"
          onSelect={() => {
            const params = new URLSearchParams({ new: "1" });
            if (message.subject) {
              params.set("title", message.subject);
            }
            const url = `/workspace/calendar?${params.toString()}`;
            if (navContext?.navigator) {
              navContext.navigator.push(url);
            } else {
              window.location.assign(url);
            }
          }}
        >
          <Calendar className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
          <span>{t("webmail_next.create_event_from_mail")}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {isDarkDocument && message.html && onToggleMailPaperLight && (
          <DropdownMenuItem
            data-testid="toggle-mail-paper-light"
            onSelect={onToggleMailPaperLight}
          >
            {mailPaperLight ? (
              <Sun className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
            )}
            <span>
              {mailPaperLight
                ? t(
                    "webmail_next.mail_paper_follow_dark",
                    "Follow theme surface",
                  )
                : t(
                    "webmail_next.mail_paper_light_guard",
                    "Original light paper",
                  )}
            </span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          data-testid="reading-print-button"
          onSelect={() => window.print()}
        >
          <Printer className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
          <span>{t("webmail_next.print", "Print")}</span>
        </DropdownMenuItem>
        {onReportSpam && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="reading-spam-button"
              onSelect={() => onReportSpam(message.uid, folderEnc)}
              className="text-[var(--um-danger-strong)] focus:text-[var(--um-danger-strong)]"
            >
              <OctagonAlert className="w-3.5 h-3.5 shrink-0" />
              <span>{t("webmail_next.report_spam", "Report spam")}</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const handleToggleAIPanel = () => {
    setAiPanelMounted(true);
    setAiPanelOpen((open) => !open);
  };

  const aiToggleButton = aiTasks.canRetry ? (
    <button
      type="button"
      className="px-1 text-xs underline"
      disabled={aiTasks.retrying}
      onClick={() => void aiTasks.refetch()}
    >
      {t("webmail_next.ai_tasks_retry")}
    </button>
  ) : canShowAI ? (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-testid="reading-ai-toggle"
      aria-pressed={aiPanelOpen}
      aria-label={t("webmail_next.ai_toggle")}
      title={t("webmail_next.ai_toggle")}
      onClick={handleToggleAIPanel}
      className={`ws-mail-toolbar-btn ${
        aiPanelOpen ? "text-[var(--um-ai-accent-strong)]" : ""
      }`}
    >
      <Sparkles className="w-4 h-4" />
    </Button>
  ) : null;

  const hasCalendarAttachment = Boolean(
    message.attachments?.some(
      (a) =>
        a.content_type?.toLowerCase().includes("calendar") ||
        a.content_type?.toLowerCase().includes("ics") ||
        a.filename?.toLowerCase().endsWith(".ics"),
    ),
  );

  const invitationSlot =
    hasCalendarAttachment &&
    folderEnc &&
    message.uid > 0 &&
    (message.uid_validity ?? 0) > 0 ? (
      <div data-testid="reading-ics-rsvp-card" className="empty:hidden mb-3">
        <MailboxInvitationPanel
          folderEnc={folderEnc}
          uid={message.uid}
          uidValidity={message.uid_validity!}
        />
      </div>
    ) : null;

  const readingPluginSidebar =
    hasReadingSidebar && pluginSidebarOpen ? (
      <aside
        data-testid="reading-plugin-sidebar"
        className="w-72 shrink-0 border-l border-[var(--um-border)] bg-[var(--um-surface)] overflow-y-auto p-3"
      >
        <WorkspaceUIActions
          point="mail.reading.sidebar"
          context={{
            folder: folderEnc,
            uid: message.uid,
            uid_validity: message.uid_validity,
          }}
          viewContext={slotViewContext}
        />
      </aside>
    ) : null;

  const bodySlot = (
    <>
      {invitationSlot}

      {/* Slim auto-rendered AI summary strip only when a saved summary already exists */}
      {!aiPanelOpen && savedSummaryBullets.length > 0 && (
        <div
          data-testid="reading-ai-saved-summary"
          className="mb-3 rounded-xl border border-[var(--um-border)] bg-[var(--um-ai-accent-soft)] px-3.5 py-2.5 text-xs text-[var(--um-ink)]"
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--um-ai-accent-strong)]">
              <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{t("workspace.ai.title")}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setAiPanelMounted(true);
                setAiPanelOpen(true);
              }}
              className="text-[11px] font-medium text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] transition-colors"
            >
              {t("webmail_next.ai_toggle")}
            </button>
          </div>
          <ul className="list-disc pl-4 space-y-0.5 leading-relaxed text-[var(--um-ink-secondary)]">
            {savedSummaryBullets.map((bullet, idx) => (
              <li key={idx}>{bullet}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Collapsible embedded AI panel toggled via toolbar AI sparkle button */}
      {canShowAI && aiMessageRef && (
        <div
          data-testid="reading-ai-panel-disclosure"
          className="ws-disclosure"
          data-open={aiPanelOpen ? "true" : "false"}
        >
          <div className="ws-disclosure-inner">
            {(aiPanelOpen || aiPanelMounted) && (
              <div className="mb-3">
                <MailboxAIPanel
                  key={
                    folderEnc +
                    ":" +
                    aiMessageRef.uid_validity +
                    ":" +
                    aiMessageRef.uid
                  }
                  embedded
                  message={aiMessageRef}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {rawToolError && (
        <div
          role="alert"
          className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-[var(--um-danger-border)] bg-[var(--um-danger-fill-soft)] px-3 py-2 text-xs text-[var(--um-danger-text)]"
        >
          <span>{t("page.webmail.message_tool_failed")}</span>
          <button
            type="button"
            onClick={() => setRawToolError(false)}
            aria-label={t("action.close")}
            className="text-[var(--um-danger-text)] hover:opacity-75"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {messageBannerSlot}
      {hasBannerPluginActions && (
        <WorkspaceUIActions
          point="mail.message.banner"
          display="panel"
          context={{
            folder: folderEnc,
            uid: message.uid,
            uid_validity: message.uid_validity,
          }}
          viewContext={slotViewContext}
        />
      )}

      {hasBlockedImages && (
        <div
          data-testid="remote-images-banner"
          className="mb-3 p-3 bg-[var(--um-warning-fill)] border border-[var(--um-warning-border)] rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 sm:gap-3 text-xs text-[var(--um-warning-text)]"
        >
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert className="w-4 h-4 text-[var(--um-warning-strong)] shrink-0" />
            <span className="break-words leading-relaxed">
              {t("webmail_next.remote_images_blocked")}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <Button
              data-testid="show-images-button"
              type="button"
              variant="outline"
              size="sm"
              onClick={handleShowImages}
              className="h-7 px-2.5 bg-[var(--um-surface)] border-[var(--um-warning-strong)]/30 text-xs text-[var(--um-warning-text)] font-medium rounded-full hover:bg-[var(--um-warning-fill)] hover:text-[var(--um-warning-text)] ws-press transition-colors"
            >
              {t("webmail_next.show_images")}
            </Button>
            <Button
              data-testid="always-trust-button"
              type="button"
              variant="link"
              size="sm"
              onClick={handleAlwaysTrust}
              className="h-7 px-2 text-xs font-normal text-[var(--um-warning-text)] hover:underline transition-colors"
            >
              {t("webmail_next.always_trust_images")}
            </Button>
          </div>
        </div>
      )}

      <div
        data-testid="mail-body-container"
        className="select-text text-[15px] text-[var(--um-ink)] leading-[1.78] min-h-[220px]"
      >
        {message.html ? (
          <SanitizedHtmlFrame
            title={message.subject || "Email Content"}
            onReady={onFrameReady}
            paperLight={effectivePaperLight}
            html={useWorker ? workerHtml : fallbackSanitizedHtml}
          />
        ) : (
          <pre
            ref={onTextMounted}
            className="whitespace-pre-wrap font-sans text-[15px] leading-[1.78] text-[var(--um-ink)] max-w-[68ch]"
          >
            {message.text || "(Empty message)"}
          </pre>
        )}
      </div>

      {message.attachments && message.attachments.length > 0 && (
        <div
          data-testid="attachments-container"
          className="pt-4 mt-4 border-t border-[var(--um-border-subtle)]"
        >
          <div className="text-xs font-medium text-[var(--um-ink-muted)] mb-2 select-none">
            {t("webmail_next.attachments_count", {
              count: message.attachments.length,
            })}
          </div>
          <div className="flex flex-wrap gap-2">
            {message.attachments.map((att) => (
              <WebmailAttachmentCard
                key={att.part_id}
                attachment={att}
                folderEnc={folderEnc}
                uid={message.uid}
                uidValidity={message.uid_validity}
              />
            ))}
          </div>
        </div>
      )}
    </>
  );

  const rawHeadersDialog = (
    <Dialog
      open={rawHeaders !== null}
      onOpenChange={(open) => {
        if (!open) setRawHeaders(null);
      }}
    >
      <DialogContent
        data-testid="reading-raw-headers-dialog"
        className={`ws-modal-in max-w-3xl max-h-[85dvh] overflow-auto ${wsDialogContent}`}
      >
        <DialogHeader>
          <DialogTitle>{t("page.webmail.view_headers")}</DialogTitle>
        </DialogHeader>
        <pre className="whitespace-pre-wrap break-all rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-ground)] p-3 font-mono text-xs text-[var(--um-ink-secondary)]">
          {rawHeaders}
        </pre>
      </DialogContent>
    </Dialog>
  );

  // Thread stack: when the loaded set has 2+ members of the same thread,
  // render the elevated card stack on the unified Vellum Editorial canvas.
  const partialThreadNotice = threadBounded && (
    <p
      role="status"
      className="px-1 py-1 text-xs text-[var(--um-ink-secondary)]"
    >
      {t("webmail_next.thread_partial")}
    </p>
  );
  if (
    threadMembers &&
    (threadMembers.length > 1 ||
      (threadMembers.length && (threadEarlierCount || threadNewerCount))) &&
    message
  ) {
    return (
      <div
        data-testid="webmail-reading-pane"
        className="flex-1 h-full flex ws-mail-canvas overflow-hidden"
      >
        <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
          <WebmailThreadStack
            members={threadMembers}
            totalOverride={threadTotal}
            unreadCount={threadUnreadCount}
            expandedKey={threadExpandedKey}
            focusKey={threadFocusKey}
            focusNonce={threadFocusNonce}
            sentFolderName={threadSentFolderName}
            folderLabel={threadFolderLabel}
            serverOrdered={threadServerOrdered}
            expandedUid={message.uid}
            expandedDetail={message}
            isDetailLoading={isLoading}
            folderName={folderDisplayName}
            labelChips={labelChipsNode}
            securitySlot={securityDetails}
            autoExpandSecurity={autoExpandSecurity}
            contactActionSlot={contactActionSlot}
            topLeadingSlot={
              onBack ? (
                <Button
                  data-testid="reading-back-button"
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={onBack}
                  className="ws-mail-toolbar-btn md:hidden"
                  aria-label={t("webmail_next.back_to_list")}
                >
                  <ArrowLeft className="w-4 h-4" />
                </Button>
              ) : null
            }
            topTrailingSlot={
              <>
                {(hasToolbarPluginActions || messageToolbarSlot) && (
                  <div className="flex items-center gap-1 shrink-0">
                    <WorkspaceUIActions
                      point="mail.message.toolbar"
                      context={{
                        folder: folderEnc,
                        uid: message.uid,
                        uid_validity: message.uid_validity,
                      }}
                      viewContext={slotViewContext}
                    />
                    {messageToolbarSlot}
                  </div>
                )}
                {aiToggleButton}
                {overflowMenu}
                {hasReadingSidebar && (
                  <Button
                    data-testid="reading-plugin-sidebar-toggle"
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setPluginSidebarOpen((prev) => !prev)}
                    aria-expanded={pluginSidebarOpen}
                    aria-label={t("webmail_next.plugin_sidebar_toggle")}
                    title={t("webmail_next.plugin_sidebar_toggle")}
                    className="ws-mail-toolbar-btn hidden lg:inline-flex"
                  >
                    <PanelRight className="w-4 h-4" />
                  </Button>
                )}
                {onBack && (
                  <Button
                    data-testid="reading-close-button"
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={onBack}
                    className="ws-mail-toolbar-btn hidden md:inline-flex"
                    aria-label={t("webmail_next.close_reading_pane")}
                    title={t("webmail_next.close_reading_pane")}
                  >
                    <X className="w-4 h-4" />
                  </Button>
                )}
              </>
            }
            beforeStackSlot={
              <>
                {partialThreadNotice}
                {threadSummaryState != null &&
                  ((threadEarlierCount ?? 0) > 0 ||
                    threadSummaryState === "error") && (
                    <WebmailThreadSummaryBar
                      earlierCount={threadEarlierCount ?? 0}
                      state={threadSummaryState}
                      step={THREAD_LOAD_STEP}
                      onLoadEarlier={() => onLoadThreadEarlier?.()}
                      onRetry={() => onRetryThreadSummary?.()}
                    />
                  )}
              </>
            }
            afterStackSlot={
              <>
                {(threadNewerCount ?? 0) > 0 && (
                  <WebmailThreadNewerBar
                    newerCount={threadNewerCount ?? 0}
                    onLoadNewer={() => onLoadThreadNewer?.()}
                  />
                )}
                {inlineReplySlot}
              </>
            }
            bodySlot={bodySlot}
            onExpand={(uid, fEnc) => onExpandThreadUid?.(uid, fEnc)}
            onReply={(msg) => onReply?.(msg)}
            onReplyAll={(msg) => onReplyAll?.(msg)}
            onForward={(msg) => onForward?.(msg)}
            onToggleStar={(uid, fEnc) => onToggleStar?.(uid, fEnc)}
            onDelete={(uid, fEnc) => onDelete?.(uid, fEnc)}
            onMarkThreadRead={() => onMarkThreadRead?.()}
            onArchiveThread={() => onArchiveThread?.()}
            onDeleteThread={() => onDeleteThread?.()}
          />
        </div>
        {readingPluginSidebar}
        {rawHeadersDialog}
      </div>
    );
  }

  return (
    <div
      data-testid="webmail-reading-pane"
      className="flex-1 h-full flex ws-mail-canvas overflow-hidden"
    >
      <div className="flex-1 min-w-0 h-full flex flex-col overflow-y-auto">
        {/* 1. Minimalist Floating Top Icon Toolbar */}
        <div
          data-testid="reading-toolbar"
          className="sticky top-0 z-10 h-12 px-3 sm:px-5 ws-mail-canvas border-b border-[var(--um-border-subtle)] flex items-center justify-between gap-1.5 min-w-0 flex-nowrap shrink-0"
        >
          <div className="flex items-center gap-1 min-w-0 shrink-0">
            {onBack && (
              <Button
                data-testid="reading-back-button"
                type="button"
                variant="ghost"
                size="icon"
                onClick={onBack}
                className="ws-mail-toolbar-btn md:hidden"
                aria-label={t("webmail_next.back_to_list")}
                title={t("webmail_next.back_to_list")}
              >
                <ArrowLeft className="w-4 h-4" />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="reading-pin-button"
              aria-pressed={isStarred}
              onClick={() => onToggleStar?.(message.uid, folderEnc)}
              className={`ws-mail-toolbar-btn ${
                isStarred ? "ws-mail-pin-active" : ""
              }`}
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
            >
              <Pin className={`w-4 h-4 ${isStarred ? "fill-current" : ""}`} />
            </Button>
            {onMarkUnread && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                data-testid="reading-mark-unread-button"
                onClick={() => onMarkUnread(message.uid, folderEnc)}
                className="ws-mail-toolbar-btn"
                aria-label={t("webmail_next.mark_unread", "Mark as unread")}
                title={t("webmail_next.mark_unread", "Mark as unread")}
              >
                <Mail className="w-4 h-4" />
              </Button>
            )}
            {onSnooze && (
              <div className="relative" ref={snoozeMenuRef}>
                <button
                  ref={snoozeButtonRef}
                  type="button"
                  data-testid="reading-snooze-button"
                  onClick={() => {
                    setSnoozeMenuOpen((o) => !o);
                    setLabelMenuOpen(false);
                    setMoveMenuOpen(false);
                  }}
                  className="ws-mail-toolbar-btn"
                  aria-label={t("webmail_next.snooze", "Snooze")}
                  title={t("webmail_next.snooze", "Snooze")}
                >
                  <AlarmClock className="w-4 h-4" />
                </button>
                {snoozeMenuOpen && (
                  <div
                    data-testid="reading-snooze-menu"
                    className="absolute right-0 sm:left-0 sm:right-auto top-10 z-30 w-56 py-1 text-xs ws-popover-in ws-mail-glass rounded-xl"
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
                        onClick={() => {
                          setSnoozeMenuOpen(false);
                          onSnooze(
                            message.uid,
                            opt.at().toISOString(),
                            folderEnc,
                          );
                        }}
                        className="w-full h-auto rounded-none justify-start font-normal text-left px-3 py-1.5 text-xs text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
                      >
                        {opt.label}
                      </Button>
                    ))}
                    <div className="mt-1 pt-1.5 px-2.5 pb-1.5 border-t border-[var(--um-border)] space-y-1.5">
                      <div className="text-[11px] font-medium text-[var(--um-ink-secondary)]">
                        {t(
                          "webmail_next.snooze_pick_datetime",
                          "Pick date & time",
                        )}
                      </div>
                      <Input
                        type="datetime-local"
                        data-testid="reading-snooze-custom-input"
                        min={formatLocalDateTimeInput(
                          new Date(Date.now() + 60_000),
                        )}
                        value={customSnoozeAt}
                        onChange={(e) => setCustomSnoozeAt(e.target.value)}
                        className="w-full h-auto px-2 py-1 text-xs rounded-lg border-[var(--um-border)] bg-[var(--um-surface)] text-[var(--um-ink)] shadow-none"
                      />
                      <Button
                        type="button"
                        size="sm"
                        data-testid="reading-snooze-custom-apply"
                        disabled={!customSnoozeAt}
                        onClick={() => {
                          if (!customSnoozeAt) return;
                          const parsed = new Date(customSnoozeAt);
                          if (Number.isNaN(parsed.getTime())) return;
                          setSnoozeMenuOpen(false);
                          setCustomSnoozeAt("");
                          onSnooze(
                            message.uid,
                            parsed.toISOString(),
                            folderEnc,
                          );
                        }}
                        className="w-full h-auto px-2 py-1 rounded-lg bg-[var(--um-cta)] hover:bg-[var(--um-cta-hover)] text-[var(--um-cta-foreground)] text-xs font-medium disabled:opacity-50"
                      >
                        {t("webmail_next.snooze_confirm", "Snooze")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {onArchive && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                data-testid="reading-archive-button"
                onClick={() => onArchive(message.uid, folderEnc)}
                className="ws-mail-toolbar-btn"
                aria-label={t("webmail_next.archive", "Archive")}
                title={t("webmail_next.archive", "Archive")}
              >
                <Archive className="w-4 h-4" />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="reading-delete-button"
              onClick={() => onDelete?.(message.uid, folderEnc)}
              className="ws-mail-toolbar-btn hover:text-[var(--um-danger-strong)]"
              aria-label={t("webmail_next.delete")}
              title={t("webmail_next.delete")}
            >
              <Trash2 className="w-4 h-4" />
            </Button>
            {onMoveToFolder && folders.length > 0 && (
              <div className="relative" ref={moveMenuRef}>
                <button
                  ref={moveButtonRef}
                  type="button"
                  data-testid="reading-move-button"
                  onClick={() => {
                    setMoveMenuOpen((o) => !o);
                    setLabelMenuOpen(false);
                    setSnoozeMenuOpen(false);
                  }}
                  className="ws-mail-toolbar-btn"
                  aria-label={t("webmail_next.move_to", "Move to")}
                  title={t("webmail_next.move_to", "Move to")}
                >
                  <FolderInput className="w-4 h-4" />
                </button>
                {moveMenuOpen && (
                  <div
                    data-testid="reading-move-menu"
                    className="absolute right-0 sm:left-0 sm:right-auto top-10 z-30 w-48 max-h-60 overflow-y-auto py-1 ws-popover-in ws-mail-glass rounded-xl"
                  >
                    {(() => {
                      const trashFolder = resolveSpecialFolder(
                        folders,
                        "\\Trash",
                        "Trash",
                      );
                      return folders
                        .filter(
                          (f) =>
                            !sameMailbox(f.name_enc, folderEnc) &&
                            !isHiddenInternalFolder(f, trashFolder),
                        )
                        .map((f) => (
                          <Button
                            key={f.name_enc}
                            type="button"
                            variant="ghost"
                            onClick={() => {
                              setMoveMenuOpen(false);
                              onMoveToFolder(
                                message.uid,
                                f.name_enc,
                                folderEnc,
                              );
                            }}
                            className="w-full h-auto rounded-none justify-start font-normal text-left px-3 py-1.5 text-xs text-[var(--um-ink)] hover:bg-[var(--um-row-hover)] truncate"
                          >
                            {getFolderDisplayName(f.name_enc, folders, t)}
                          </Button>
                        ));
                    })()}
                  </div>
                )}
              </div>
            )}
            {labels.length > 0 && onToggleLabel && (
              <div className="relative" ref={labelMenuRef}>
                <button
                  ref={labelButtonRef}
                  type="button"
                  data-testid="reading-labels-button"
                  onClick={() => {
                    setLabelMenuOpen((o) => !o);
                    setSnoozeMenuOpen(false);
                    setMoveMenuOpen(false);
                  }}
                  className="ws-mail-toolbar-btn"
                  aria-label={t("webmail_next.labels_title", "Labels")}
                  title={t("webmail_next.labels_title", "Labels")}
                >
                  <Tag className="w-4 h-4" />
                </button>
                {labelMenuOpen && (
                  <div
                    data-testid="reading-labels-menu"
                    className="absolute right-0 sm:left-0 sm:right-auto top-10 z-30 w-44 py-1 ws-popover-in ws-mail-glass rounded-xl"
                  >
                    {labels.map((lbl) => {
                      const active = (message.flags || []).includes(
                        lbl.keyword,
                      );
                      return (
                        <Button
                          key={lbl.id}
                          type="button"
                          variant="ghost"
                          onClick={() => {
                            onToggleLabel(
                              message.uid,
                              lbl.keyword,
                              active,
                              folderEnc,
                            );
                            setLabelMenuOpen(false);
                          }}
                          className="w-full h-auto rounded-none font-normal px-3 py-1.5 text-xs flex items-center justify-between gap-2 text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 um-label-dot-${lbl.color_idx % 8}`}
                            />
                            <span className="truncate">{lbl.name}</span>
                          </span>
                          {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {(hasToolbarPluginActions || messageToolbarSlot) && (
              <div className="flex items-center gap-1 shrink-0">
                <WorkspaceUIActions
                  point="mail.message.toolbar"
                  context={{
                    folder: folderEnc,
                    uid: message.uid,
                    uid_validity: message.uid_validity,
                  }}
                  viewContext={slotViewContext}
                />
                {messageToolbarSlot}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 ml-auto shrink-0">
            {aiToggleButton}
            {overflowMenu}
            {hasReadingSidebar && (
              <Button
                data-testid="reading-plugin-sidebar-toggle"
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setPluginSidebarOpen((prev) => !prev)}
                aria-expanded={pluginSidebarOpen}
                aria-label={t("webmail_next.plugin_sidebar_toggle")}
                title={t("webmail_next.plugin_sidebar_toggle")}
                className="ws-mail-toolbar-btn hidden lg:inline-flex"
              >
                <PanelRight className="w-4 h-4" />
              </Button>
            )}
            {onBack && (
              <Button
                data-testid="reading-close-button"
                type="button"
                variant="ghost"
                size="icon"
                onClick={onBack}
                className="ws-mail-toolbar-btn hidden md:inline-flex"
                aria-label={t("webmail_next.close_reading_pane")}
                title={t("webmail_next.close_reading_pane")}
              >
                <X className="w-4 h-4" />
              </Button>
            )}
          </div>
        </div>

        {/* 2. Elevated Vellum Editorial Reading Surface */}
        <div className="px-3 sm:px-7 pt-1 pb-8 w-full max-w-[820px] mx-auto space-y-3">
          {/* Unified Subject Header Bar */}
          <div
            key={`${folderEnc}:${message.uid_validity ?? ""}:${message.uid}`}
            className="ws-view-enter flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-1"
          >
            <h1 className="text-[19px] font-semibold leading-[1.32] tracking-[-0.02em] text-[var(--um-ink-emphasis)] break-words min-w-0 flex-1">
              {message.subject || t("webmail_next.no_subject", "(No subject)")}
            </h1>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {folderDisplayName && (
                <span
                  data-testid="reading-folder-pill"
                  className="ws-mail-folder-pill"
                >
                  {folderDisplayName}
                </span>
              )}
              {labelChipsNode}
            </div>
          </div>

          {message.list_unsubscribe &&
            (message.list_unsubscribe.url ||
              message.list_unsubscribe.mailto) && (
              <div
                data-testid="list-unsubscribe-banner"
                className="px-3.5 py-2 rounded-xl border border-[var(--um-border)] bg-[var(--um-surface)] flex items-center justify-between gap-2 text-xs"
              >
                <span className="flex items-center gap-2 text-[var(--um-ink-secondary)]">
                  <BellOff className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {unsubscribedDone
                      ? t(
                          "webmail_next.unsubscribed_done",
                          "Unsubscribe request sent.",
                        )
                      : t(
                          "webmail_next.unsubscribe_hint",
                          "This message is from a mailing list.",
                        )}
                  </span>
                </span>
                {!unsubscribedDone &&
                  (message.list_unsubscribe.url ||
                    message.list_unsubscribe.mailto) && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={unsubscribing}
                      onClick={() => {
                        const targetUrl = message.list_unsubscribe?.url;
                        const targetMailto = message.list_unsubscribe?.mailto;
                        if (targetUrl) {
                          setUnsubscribing(true);
                          void unsubscribeMessage(targetUrl)
                            .then(() => setUnsubscribedDone(true))
                            .catch(() => {
                              window.open(targetUrl, "_blank", "noopener");
                            })
                            .finally(() => setUnsubscribing(false));
                        } else if (targetMailto) {
                          const href = targetMailto.startsWith("mailto:")
                            ? targetMailto
                            : `mailto:${targetMailto}`;
                          window.open(href, "_blank", "noopener");
                          setUnsubscribedDone(true);
                        }
                      }}
                      className={`${wsBtnSecondarySm} h-7 text-xs`}
                    >
                      {t("webmail_next.unsubscribe_btn", "Unsubscribe")}
                    </Button>
                  )}
              </div>
            )}

          {partialThreadNotice}
          {threadSummaryState === "error" && (
            <WebmailThreadSummaryBar
              earlierCount={0}
              state="error"
              step={THREAD_LOAD_STEP}
              onLoadEarlier={() => {}}
              onRetry={() => onRetryThreadSummary?.()}
            />
          )}

          {/* Elevated White Message Card */}
          <article
            data-testid="reading-message-card"
            className="ws-mail-card rounded-xl"
          >
            {/* Minimalist Collapsible Sender/Recipient Header */}
            <div className="px-4 sm:px-6 pt-4 pb-3.5 rounded-t-xl flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <div
                  aria-hidden="true"
                  className={`w-9 h-9 rounded-full font-semibold text-sm flex items-center justify-center shrink-0 ${senderAvatarTone}`}
                >
                  {avatarInitial(senderName, senderEmail)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="truncate text-[14px] font-semibold leading-5 text-[var(--um-ink-emphasis)]">
                      {senderName}
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="reading-header-details-toggle"
                    aria-expanded={headerDetailsOpen}
                    aria-label={
                      headerDetailsOpen
                        ? t("webmail_next.header_hide_details")
                        : t("webmail_next.header_show_details")
                    }
                    onClick={() => setHeaderDetailsOpen((prev) => !prev)}
                    className="mt-0.5 inline-flex items-center gap-1 max-w-full text-xs text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] rounded px-1 -ml-1 py-0.5 transition-colors"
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
              </div>

              <div className="shrink-0 flex items-center gap-1">
                <div className="mr-1">{messageDates}</div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-testid="reading-header-reply-button"
                  onClick={() => onReply?.(message)}
                  aria-label={t("page.webmail.compose_reply")}
                  title={t("page.webmail.compose_reply")}
                  className="ws-mail-toolbar-btn"
                >
                  <Reply className="w-4 h-4" />
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      data-testid="reading-card-menu-button"
                      aria-label={t("webmail_next.more_actions")}
                      title={t("webmail_next.more_actions")}
                      className="ws-mail-toolbar-btn"
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="w-48 ws-mail-glass rounded-xl"
                  >
                    <DropdownMenuItem onSelect={() => onReply?.(message)}>
                      <Reply className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
                      <span>{t("webmail_next.reply")}</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onReplyAll?.(message)}>
                      <ReplyAll className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
                      <span>{t("webmail_next.reply_all")}</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onForward?.(message)}>
                      <Forward className="w-3.5 h-3.5 text-[var(--um-ink-secondary)] shrink-0" />
                      <span>{t("webmail_next.forward")}</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            {/* Smooth CSS Grid Disclosure: Sender, Recipients, Security & Contact */}
            <div
              data-testid="reading-header-details-panel"
              data-open={headerDetailsOpen ? "true" : "false"}
              className="ws-disclosure"
            >
              <div className="ws-disclosure-inner">
                <div className="px-4 sm:px-6 py-3 border-t border-[var(--um-border-subtle)] bg-[var(--um-surface-subtle)]/60 text-xs space-y-1.5">
                  <div className="flex items-baseline gap-2">
                    <span className="text-[var(--um-ink-muted)] shrink-0">
                      {t("webmail_next.from_label", "From")}:
                    </span>
                    <span className="text-[var(--um-ink)] break-all">
                      {senderName}
                      {senderEmail && senderName !== senderEmail
                        ? ` <${senderEmail}>`
                        : ""}
                    </span>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-[var(--um-ink-muted)] shrink-0">
                      {t("webmail_next.header_to_prefix")}
                    </span>
                    <span className="text-[var(--um-ink-secondary)] break-all">
                      {message.to && message.to.length > 0
                        ? formatAddressList(message.to)
                        : t("webmail_next.to_me")}
                    </span>
                  </div>
                  {message.cc && message.cc.length > 0 && (
                    <div
                      data-testid="reading-cc-recipients"
                      className="flex items-baseline gap-2"
                    >
                      <span className="text-[var(--um-ink-muted)] shrink-0">
                        {t("page.webmail.compose_cc")}:
                      </span>
                      <span className="text-[var(--um-ink-secondary)] break-all">
                        {formatAddressList(message.cc)}
                      </span>
                    </div>
                  )}
                  {message.reply_to && message.reply_to.length > 0 && (
                    <div
                      data-testid="reading-reply-to-recipients"
                      className="flex items-baseline gap-2"
                    >
                      <span className="text-[var(--um-ink-muted)] shrink-0">
                        {t("webmail_next.header_reply_to")}
                      </span>
                      <span className="text-[var(--um-ink-secondary)] break-all">
                        {formatAddressList(message.reply_to)}
                      </span>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {securityDetails}
                    {contactActionSlot}
                  </div>
                </div>
              </div>
            </div>

            {/* Message Body + Attachments */}
            <div className="px-4 sm:px-6 py-4 rounded-b-xl border-t border-[var(--um-border-subtle)]">
              {bodySlot}

              {/* Docked Bottom Reply / Reply All / Forward Pill Bar */}
              {!inlineReplySlot && (
                <div
                  data-testid="reading-reply-bar"
                  className="mt-6 pt-4 border-t border-[var(--um-border-subtle)] flex flex-wrap items-center justify-center gap-2.5"
                >
                  <button
                    data-testid="reading-reply-button"
                    type="button"
                    onClick={() => onReply?.(message)}
                    className="ws-mail-reply-pill ws-press"
                  >
                    <Reply className="w-3.5 h-3.5" />
                    <span>{t("webmail_next.reply")}</span>
                  </button>
                  {hasMultipleRecipients && (
                    <button
                      data-testid="reading-reply-all-button"
                      type="button"
                      onClick={() => onReplyAll?.(message)}
                      className="ws-mail-reply-pill ws-press"
                    >
                      <ReplyAll className="w-3.5 h-3.5" />
                      <span>{t("webmail_next.reply_all")}</span>
                    </button>
                  )}
                  <button
                    data-testid="reading-forward-button"
                    type="button"
                    onClick={() => onForward?.(message)}
                    className="ws-mail-reply-pill ws-press"
                  >
                    <Forward className="w-3.5 h-3.5" />
                    <span>{t("webmail_next.forward")}</span>
                  </button>
                </div>
              )}
            </div>
          </article>

          {inlineReplySlot}
        </div>
      </div>
      {readingPluginSidebar}
      {rawHeadersDialog}

      {contactToastVisible && (
        <div
          data-testid="contact-saved-toast"
          role="status"
          className="fixed bottom-4 right-4 z-50 px-3.5 py-2.5 flex items-center gap-3 text-xs text-[var(--um-ink)] ws-popover-in ws-mail-glass rounded-xl"
        >
          <Check className="w-4 h-4 text-[var(--um-success-text)] shrink-0" />
          <span>{t("webmail_next.contacts_saved_edit")}</span>
          <Button
            type="button"
            variant="link"
            size="sm"
            data-testid="contact-saved-toast-link"
            onClick={() => navigateToContacts(senderEmail)}
            className="h-auto p-0 text-xs font-semibold text-[var(--um-ai-accent-strong)] hover:underline"
          >
            {t("contacts.title")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setContactToastVisible(false)}
            aria-label={t("action.close")}
            className="h-5 w-5 p-0.5 rounded text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)]"
          >
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
      )}
    </div>
  );
}
