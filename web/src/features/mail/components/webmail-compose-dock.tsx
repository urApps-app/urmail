import {
  MailboxAIPanel,
  plainToHTML,
} from "@/features/mailbox/mailbox-ai-panel";
import { useWorkspaceAITasks } from "@/features/mailbox/use-mailbox-ai";
import { useWorkspaceTheme } from "@/features/workspace/workspace-theme-context";
import { decodeFolderName } from "../lib/folder-names";
import { sourceAccountKey, type SourceAccount } from "../mail-sources";
import { WorkspaceUIActions } from "@/features/workspace/ui-actions";
import { createPortal } from "react-dom";
import React, { useState, useRef, useEffect, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  Minus,
  Maximize2,
  Minimize2,
  X,
  Send,
  Paperclip,
  Trash2,
  AlertCircle,
  RotateCcw,
  Clock,
  FileText,
  ExternalLink,
  Sparkles,
} from "lucide-react";
import {
  wsBtnPrimarySm,
  wsBtnSecondarySm,
} from "@/features/workspace/components/vellum";
import { recipientFields } from "../lib/recipient-address";
import {
  WebmailRecipientChips,
  type WebmailRecipientChipsHandle,
} from "./webmail-recipient-chips";
import {
  WebmailEditorTiptap,
  type WebmailEditorApi,
} from "./webmail-editor-tiptap";
import { useDismissable } from "../hooks/use-dismissable";
import {
  sendFailure,
  useScheduledDraft,
  useDirectDraftSend,
} from "../hooks/use-scheduled-draft";
import { useDebouncedDraft } from "../hooks/use-debounced-draft";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { ComposeTemplatePicker } from "./compose-template-picker";
import {
  listScheduledSends,
  cancelScheduledSend,
  hasMailboxSession,
  listMailboxIdentities,
  listMailboxSnippets,
  getMailboxSettings,
  MAX_SEND_ATTACHMENT_BYTES,
  MAX_SEND_TOTAL_ATTACHMENT_BYTES,
  type MailboxAISource,
  type MailboxIdentity,
  type MailboxSettingsView,
  type MailboxSnippet,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";
import { popoutComposePath } from "../popout-url";
import {
  navigateMailPopout,
  newMailPopoutComposeTarget,
  openMailPopoutPlaceholder,
} from "../popout-window";
import { defaultComposeFrom } from "../identity";

type ComposeOrigin = { element: HTMLElement; href: string };

function restoreComposeFocus(origin: ComposeOrigin | null) {
  if (
    !origin?.element.isConnected ||
    origin.href !== window.location.href ||
    document.activeElement !== document.body ||
    document.querySelector('[aria-modal="true"], [data-compose-dock="true"]')
  )
    return;
  origin.element.focus({ preventScroll: true });
}

function formatLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Composer keys for external source accounts are namespaced `source:…`
 * (mail-sources.ts `sourceAccountKey`). A mailbox identity is always an email
 * address, so this prefix alone proves the sender cannot own a server draft
 * (R3 short-term strategy).
 */
const EXTERNAL_ACCOUNT_KEY_PREFIX = "source:";

/** Anything the composer would be asked to persist (mirrors the hook). */
function hasComposeContent(draft: {
  subject: string;
  text: string;
  html?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  attachments?: OutgoingAttachment[];
}): boolean {
  return Boolean(
    draft.subject.trim() ||
    draft.text.trim() ||
    (draft.html ?? "").trim() ||
    draft.to.length ||
    (draft.cc ?? []).length ||
    (draft.bcc ?? []).length ||
    (draft.attachments ?? []).length,
  );
}

export interface WebmailComposeDockProps {
  isOpen: boolean;
  onClose: () => void;
  /** Dock floats over the workbench. Popout fills the window and has no shell. */
  presentation?: "dock" | "popout" | "page";
  initialFrom?: string;
  initialTo?: string[];
  initialCc?: string[];
  initialBcc?: string[];
  initialSubject?: string;
  initialHtml?: string;
  initialText?: string;
  initialAttachments?: OutgoingAttachment[];
  initialUid?: number;
  initialUidValidity?: number;
  draftFolderEnc?: string;
  /**
   * Local draft slot identity (review F13). The workbench omits it and keeps
   * the single `:new` slot; every popout passes its own id so two composers
   * in one mailbox never restore or overwrite each other.
   */
  composerId?: string;
  onDraftVersion?: (ref: {
    uid: number;
    uid_validity: number;
    folder_enc: string;
  }) => void;
  /**
   * Connection data supplied by ConnectedComposeDock. When absent the dock
   * loads identities/settings/snippets itself, so it stays usable standalone.
   */
  identities?: MailboxIdentity[];
  mailboxSettings?: MailboxSettingsView | null;
  snippets?: MailboxSnippet[];
  onMailChanged?: () => void;
  /** Original Message-ID for reply/forward; sent as in_reply_to. */
  inReplyTo?: string;
  aiSource?: MailboxAISource;
  closeNonce?: number;
  sendNonce?: number;
  minimizeNonce?: number;
  undoDelaySeconds?: number;
  serverManagedUndo?: boolean;
  onMinimizeToTray?: (draft: {
    from?: string;
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    html: string;
    text: string;
    attachments: OutgoingAttachment[];
    uid?: number;
    uidValidity?: number;
    inReplyTo?: string;
    aiSource?: MailboxAISource;
  }) => void;
  onTrashDraft?: (
    uid: number,
    validity: number,
    folder?: string,
  ) => Promise<boolean>;
  composeToolbarSlot?: React.ReactNode;
  insertTextRef?: React.MutableRefObject<((text: string) => void) | null>;
  externalAccounts?: SourceAccount[];
  defaultExternalAccountKey?: string;
  onSendExternal?: (
    account: SourceAccount,
    payload: {
      to: string[];
      cc: string[];
      bcc: string[];
      subject: string;
      html: string;
      text: string;
      inReplyTo?: string;
      attachments: OutgoingAttachment[];
    },
  ) => Promise<void>;
}

export function WebmailComposeDock({
  isOpen,
  onClose,
  presentation = "dock",
  initialFrom = "",
  initialTo = [],
  initialCc = [],
  initialBcc = [],
  initialSubject = "",
  initialHtml = "",
  initialText = "",
  initialAttachments = [],
  initialUid,
  initialUidValidity,
  draftFolderEnc,
  composerId,
  onDraftVersion,
  identities: identitiesProp,
  mailboxSettings: mailboxSettingsProp,
  snippets: snippetsProp,
  onMailChanged,
  inReplyTo,
  aiSource,
  closeNonce = 0,
  sendNonce = 0,
  minimizeNonce = 0,
  undoDelaySeconds = 10,
  serverManagedUndo = false,
  onMinimizeToTray,
  onTrashDraft,
  composeToolbarSlot,
  insertTextRef,
  externalAccounts = [],
  defaultExternalAccountKey,
  onSendExternal,
}: WebmailComposeDockProps) {
  const { t } = useTranslation();
  const [isMinimized, setIsMinimized] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [showCc, setShowCc] = useState(initialCc.length > 0);
  const [showBcc, setShowBcc] = useState(initialBcc.length > 0);
  const [isPlainText, setIsPlainText] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [defaultFrom, setDefaultFrom] = useState(
    defaultExternalAccountKey || initialFrom,
  );
  const [readingAttachments, setReadingAttachments] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [loadedIdentities, setLoadedIdentities] = useState<MailboxIdentity[]>(
    [],
  );
  const [loadedSettings, setLoadedSettings] =
    useState<MailboxSettingsView | null>(null);
  const [loadedSnippets, setLoadedSnippets] = useState<MailboxSnippet[]>([]);
  const identities = identitiesProp ?? loadedIdentities;
  const settings =
    mailboxSettingsProp !== undefined ? mailboxSettingsProp : loadedSettings;
  const snippets = snippetsProp ?? loadedSnippets;
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [aiPanelMounted, setAiPanelMounted] = useState(false);
  const safeMode = Boolean(useWorkspaceTheme()?.safeMode?.active);
  const toRef = useRef<WebmailRecipientChipsHandle>(null);
  const ccRef = useRef<WebmailRecipientChipsHandle>(null);
  const bccRef = useRef<WebmailRecipientChipsHandle>(null);
  const [cancelState, setCancelState] = useState("");
  const aiTasks = useWorkspaceAITasks(
    !safeMode && isOpen && hasMailboxSession(),
  );
  const canShowAI = !safeMode && aiTasks.hasComposeTasks;
  const [customScheduleAt, setCustomScheduleAt] = useState("");
  const [isDragOverFiles, setIsDragOverFiles] = useState(false);
  const editorApiRef = useRef<WebmailEditorApi | null>(null);
  const scheduleMenuRef = useRef<HTMLDivElement>(null);
  const scheduleButtonRef = useRef<HTMLButtonElement>(null);
  const snippetsMenuRef = useRef<HTMLDivElement>(null);
  const snippetsButtonRef = useRef<HTMLButtonElement>(null);
  useDismissable(
    scheduleOpen,
    scheduleMenuRef,
    () => setScheduleOpen(false),
    scheduleButtonRef,
  );
  useDismissable(
    snippetsOpen,
    snippetsMenuRef,
    () => setSnippetsOpen(false),
    snippetsButtonRef,
  );

  // Undo Toast State
  type SendPhase =
    | "sending"
    | "sent"
    | "failed"
    | "unconfirmed"
    | "submissionUnconfirmed"
    | "cancelFailed";
  const scheduling = useScheduledDraft(
    composerId,
    initialUid,
    initialUidValidity,
  );
  const direct = useDirectDraftSend();
  const submitting = useRef(false);
  const timedRetry = useRef<string | null>(
    scheduling.restored?.body.send_at ?? null,
  );
  const [preparing, setPreparing] = useState(false);
  const [undoToast, setUndoToast] = useState<{
    visible: boolean;
    countdown: number;
    phase: SendPhase;
    failure?: string;
    requestKey?: string;
    scheduledId?: number;
  }>(
    scheduling.restored
      ? { visible: true, countdown: 0, phase: "unconfirmed" }
      : { visible: false, countdown: undoDelaySeconds, phase: "sending" },
  );

  // ConnectedComposeDock already resolved settings/identities/snippets for
  // this mailbox; only a standalone dock (tests, legacy callers) fetches them.
  useEffect(() => {
    if (!isOpen || !hasMailboxSession()) return;
    if (
      identitiesProp !== undefined &&
      mailboxSettingsProp !== undefined &&
      snippetsProp !== undefined
    ) {
      return;
    }
    let active = true;
    void Promise.all([
      listMailboxIdentities().catch(() => ({ identities: [] })),
      getMailboxSettings().catch(() => null),
      listMailboxSnippets().catch(() => ({ snippets: [] })),
    ]).then(([idRes, setRes, snipRes]) => {
      if (!active) return;
      setLoadedIdentities(idRes.identities ?? []);
      setLoadedSettings(setRes);
      setLoadedSnippets(snipRes.snippets ?? []);
    });
    return () => {
      active = false;
    };
  }, [isOpen, identitiesProp, mailboxSettingsProp, snippetsProp]);

  useEffect(() => {
    if (!isOpen || initialFrom || defaultExternalAccountKey) return;
    const preferred = defaultComposeFrom(settings, identities);
    if (preferred) setDefaultFrom(preferred);
  }, [isOpen, initialFrom, defaultExternalAccountKey, settings, identities]);

  const undoTimerRef = useRef<NodeJS.Timeout | null>(null);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (undoTimerRef.current) clearInterval(undoTimerRef.current);
    };
  }, []);

  const initialDraftProp =
    initialTo.length > 0 ||
    initialCc.length > 0 ||
    initialBcc.length > 0 ||
    Boolean(initialSubject) ||
    Boolean(initialHtml) ||
    Boolean(initialText) ||
    initialAttachments.length > 0 ||
    initialUid != null
      ? {
          from: initialFrom || undefined,
          to: initialTo,
          cc: initialCc,
          bcc: initialBcc,
          subject: initialSubject,
          html: initialHtml,
          text: initialText,
          attachments: initialAttachments,
          folder_enc: draftFolderEnc,
          uid: initialUid,
          uid_validity: initialUidValidity,
          in_reply_to: inReplyTo,
          reply_source: aiSource,
        }
      : undefined;

  const {
    draft,
    conflict,
    freezeConflict,
    latestSummary,
    sourceUnavailable,
    recheckSource,
    loadingLatest,
    loadFailed,
    resolveConflict,
    cleanupPending,
    recovery,
    localBranches,
    copyLocalBranch,
    chooseRecovery,
    updateDraft,
    clearDraft,
    discardDraft,
    discardError,
    isSaving,
    isDirty,
    lastSavedAt,
    lastSaveFailed,
    saveErrorCode,
    retrySave,
    flushPending,
    localOnly,
    savedForSend,
    restoredFromStash,
  } = useDebouncedDraft(
    initialDraftProp,
    defaultFrom,
    onTrashDraft,
    onMailChanged,
    {
      composerId,
      onVersion: onDraftVersion,
      submissionActive:
        preparing ||
        Boolean(
          undoToast.scheduledId ||
          scheduling.attempt.current ||
          direct.attempt.current,
        ),
      // Lifecycle flushes stay inert while the dock is closed.
      active: isOpen,
      // R3: external source accounts have no server-side draft. Deciding from
      // the hook's own From (not a prop) means a draft restored into this
      // composer is already local-only on its first save attempt.
      serverDraftDisabled: (candidate) => {
        if (!candidate) return false;
        if (candidate.startsWith(EXTERNAL_ACCOUNT_KEY_PREFIX)) return true;
        // A draft saved before this strategy can still carry the external
        // account's address as its From; it maps to a composer key below.
        // A real mailbox identity with that address must keep server drafts.
        const address = candidate.toLowerCase();
        if (identities.some((id) => id.address.toLowerCase() === address))
          return false;
        return externalAccounts.some(
          (account) => account.email?.toLowerCase() === address,
        );
      },
    },
  );
  const from = draft.from || defaultFrom;
  const selectedExternalAccount = externalAccounts.find(
    (account) => sourceAccountKey(account) === from,
  );
  // R3: a draft resumed from the server (or from an older stash) can still
  // carry the external account's address as its From. Once the source accounts
  // are known, map it back to the composer key so the selector selects that
  // account and the draft stays local-only. A From that already is a source
  // key, or that is a real mailbox identity, is left untouched (no loop).
  useEffect(() => {
    if (!isOpen || !draft.from || externalAccounts.length === 0) return;
    if (draft.from.startsWith(EXTERNAL_ACCOUNT_KEY_PREFIX)) return;
    const address = draft.from.toLowerCase();
    if (identities.some((id) => id.address.toLowerCase() === address)) return;
    const matches = externalAccounts.filter(
      (account) => account.email?.toLowerCase() === address,
    );
    if (matches.length === 1)
      updateDraft({ from: sourceAccountKey(matches[0]) });
  }, [draft.from, externalAccounts, identities, isOpen, updateDraft]);
  const draftTextRef = useRef(draft.text);
  draftTextRef.current = draft.text;
  const updateDraftRef = useRef(updateDraft);
  updateDraftRef.current = updateDraft;
  useEffect(() => {
    if (!insertTextRef) return;
    insertTextRef.current = (text: string) => {
      if (editorApiRef.current) {
        editorApiRef.current.insertContent(text);
      } else {
        const cur = draftTextRef.current || "";
        updateDraftRef.current({
          text: `${cur}${cur ? "\n" : ""}${text}`,
        });
      }
    };
    return () => {
      insertTextRef.current = null;
    };
  }, [insertTextRef]);
  const origin = useRef<ComposeOrigin | null>(null);
  const dismissed = useRef(false);
  useLayoutEffect(() => {
    if (!isOpen) {
      // Some hosts keep a closed dock mounted.
      restoreComposeFocus(origin.current);
      origin.current = null;
      return;
    }
    if (presentation !== "dock") return;
    const element = document.activeElement;
    if (element instanceof HTMLElement && element !== document.body) {
      origin.current = { element, href: window.location.href };
    }
    dismissed.current = false;
    return () => {
      // The workbench unmounts on close. Only a successful explicit
      // dismissal may restore focus, never a send, minimize or route exit.
      if (!dismissed.current) return;
      const previous = origin.current;
      origin.current = null;
      queueMicrotask(() => restoreComposeFocus(previous));
    };
  }, [isOpen, presentation]);

  const handleClose = useRef<() => void>(() => {});
  handleClose.current = () => {
    if (
      readingAttachments ||
      discarding ||
      preparing ||
      undoToast.scheduledId ||
      scheduling.attempt.current ||
      direct.attempt.current ||
      conflict ||
      recovery
    )
      return;
    const dismiss = () => {
      if (!mounted.current) return;
      dismissed.current = true;
      onClose();
    };
    const save = flushPending();
    if (!save) dismiss();
    else
      void save.then((saved) => {
        if (saved) dismiss();
      });
  };
  const sendAction = useRef<() => void>(() => {});
  const seenSend = useRef(sendNonce);
  const seenClose = useRef(closeNonce);
  useEffect(() => {
    if (isOpen && closeNonce !== seenClose.current) {
      seenClose.current = closeNonce;
      handleClose.current();
    }
  }, [isOpen, closeNonce]);
  const seenMinimize = useRef(0);
  // N5: a double click on "open in a new window" must not reserve two windows
  // and save the same draft twice.
  const popoutPendingRef = useRef(false);

  // REVIEW-UX-002: a composer restored from the local stash represents the
  // user's only copy — push one save attempt up immediately so the draft
  // reaches the server as soon as the endpoint answers, without waiting for
  // the next keystroke.
  const didRestoreFlush = useRef(false);
  useEffect(() => {
    if (!isOpen || didRestoreFlush.current) return;
    if (!restoredFromStash || conflict) return;
    didRestoreFlush.current = true;
    void retrySave();
    // Runs once per dock instance (remounted per open via composeKey).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Review F4 / decision Q4 A: an unsaved draft survives closing the tab only
  // through the local stash; the browser must still ask before unloading.
  useEffect(() => {
    if (!isOpen || !isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      try {
        // Legacy browsers/WebViews still read `returnValue`.
        event.returnValue = "";
      } catch {
        // Read-only in strict environments; preventDefault already warns.
      }
      return "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty, isOpen]);

  useEffect(() => {
    if (!isOpen || !sendNonce || sendNonce === seenSend.current) return;
    seenSend.current = sendNonce;
    sendAction.current();
  }, [sendNonce, isOpen]);

  useEffect(() => {
    if (!isOpen || !minimizeNonce || minimizeNonce === seenMinimize.current) {
      return;
    }
    seenMinimize.current = minimizeNonce;
    setIsMinimized(true);
  }, [minimizeNonce, isOpen]);

  const popoverOpenRef = useRef(false);
  popoverOpenRef.current = scheduleOpen || snippetsOpen;

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.defaultPrevented ||
        event.keyCode === 229
      )
        return;
      const dock = document.querySelector('[data-compose-dock="true"]');
      const layers = document.querySelectorAll(
        '[role="alertdialog"],[role="dialog"][data-state="open"]',
      );
      if (
        Array.from(layers).some((layer) => !layer.contains(dock)) ||
        dock?.querySelector('[data-testid="corporate-autocomplete-dropdown"]')
      )
        return;
      if (popoverOpenRef.current) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      event.stopPropagation();
      handleClose.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || isMinimized) return;
    const frame = requestAnimationFrame(() => {
      document
        // REVIEW-UIUX-016 ①: target the dock's actual To field test id — the
        // generic "recipient-input" id was renamed per-field, so focus never
        // moved into the panel on open.
        .querySelector<HTMLInputElement>('[data-testid="compose-to-input"]')
        ?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, isMinimized]);

  const [viewport, setViewport] = useState<{
    height: number;
    bottom: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (!isOpen || presentation !== "dock") return;
    const vv = window.visualViewport;
    const sync = () =>
      setViewport({
        height: vv?.height || window.innerHeight,
        bottom: vv
          ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
          : 0,
      });
    sync();
    vv?.addEventListener("resize", sync);
    vv?.addEventListener("scroll", sync);
    window.addEventListener("resize", sync);
    return () => {
      vv?.removeEventListener("resize", sync);
      vv?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
    };
  }, [isOpen, presentation]);
  if (!isOpen) return null;
  const ccVisible = showCc || Boolean(draft.cc?.length);
  const bccVisible = showBcc || Boolean(draft.bcc?.length);

  const addAttachmentFiles = async (files: File[]) => {
    if (files.length === 0 || readingAttachments || discarding) return;
    if (files.some((file) => file.size > MAX_SEND_ATTACHMENT_BYTES)) {
      setAttachmentError(t("webmail_next.attachment_too_large"));
      return;
    }
    const existing = draft.attachments ?? [];
    const total =
      existing.reduce(
        (bytes, part) => bytes + (part.content_base64.length * 3) / 4,
        0,
      ) + files.reduce((bytes, file) => bytes + file.size, 0);
    if (total > MAX_SEND_TOTAL_ATTACHMENT_BYTES) {
      setAttachmentError(t("webmail_next.total_attachments_too_large"));
      return;
    }
    setAttachmentError(null);
    setReadingAttachments(true);
    try {
      const parts = await Promise.all(
        files.map(
          (file) =>
            new Promise<OutgoingAttachment>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () =>
                resolve({
                  filename: file.name || "attachment",
                  content_type: file.type || "application/octet-stream",
                  content_base64: String(reader.result).split(",")[1] ?? "",
                });
              reader.onerror = reject;
              reader.onabort = reject;
              reader.readAsDataURL(file);
            }),
        ),
      );
      updateDraft({
        attachments: [...existing, ...parts],
        from: from || undefined,
      });
    } catch {
      setAttachmentError(t("page.webmail.compose_attachment_read_failed"));
    } finally {
      setReadingAttachments(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    await addAttachmentFiles(files);
  };

  const handleRemoveAttachment = (idx: number) => {
    const updated = (draft.attachments || []).filter((_, i) => i !== idx);
    updateDraft({ attachments: updated });
    setAttachmentError(null);
  };

  const handleSelectIdentity = (nextAddr: string) => {
    updateDraft({ from: nextAddr });
    if (
      externalAccounts.some((account) => sourceAccountKey(account) === nextAddr)
    ) {
      return;
    }
    if (!settings) return;
    const prof = settings.identity_profiles?.[nextAddr];
    const sigHtml = prof?.signature_html || settings.signature_html || "";
    const sigText = prof?.signature_text || settings.signature_text || "";
    if (sigHtml && !(draft.html || "").includes(sigHtml)) {
      updateDraft({
        html: `${draft.html || ""}<div class="urmail-sig">${sigHtml}</div>`,
      });
    }
    if (sigText && !(draft.text || "").includes(sigText)) {
      updateDraft({
        text: `${draft.text || ""}\n\n-- \n${sigText}`,
      });
    }
  };

  const scheduleSource = async () => {
    const saved = await savedForSend();
    return {
      draft_uid: saved.uid,
      draft_folder_enc: saved.folder_enc,
      draft_uidvalidity: saved.uid_validity,
    };
  };

  const commitRecipients = () => {
    const fields = recipientFields({
      to: toRef.current?.commitPending() ?? draft.to,
      cc: ccRef.current?.commitPending() ?? draft.cc,
      bcc: bccRef.current?.commitPending() ?? draft.bcc,
    });
    if (!fields) {
      toast({
        description: t("error.INVALID_RECIPIENT"),
        variant: "destructive",
      });
      return null;
    }
    return fields;
  };
  const finishScheduled = () => {
    // A restored intention can coexist with a newer, divergent local draft.
    if (!(
      scheduling.restored &&
      (isDirty || conflict || recovery || sourceUnavailable || localOnly)
    ))
      clearDraft();
    onClose();
  };
  const receiptSessionLost = () => {
    setCancelState("");
    setUndoToast((prev) => ({
      ...prev,
      visible: true,
      countdown: 0,
      phase: "cancelFailed",
      failure: "webmail_next.send_login",
    }));
  };
  const handleScheduleAt = async (isoDate: string) => {
    if (
      !scheduling.attempt.current &&
      (localOnly ||
        conflict ||
        sourceUnavailable ||
        recovery ||
        !isoDate ||
        !commitRecipients()?.to.length)
    )
      return;
    setScheduleOpen(false);
    if (submitting.current) return;
    timedRetry.current = isoDate;
    submitting.current = true;
    setPreparing(true);
    try {
      await scheduling.submit(async () => ({
        ...(await scheduleSource()),
        send_at: new Date(isoDate).toISOString(),
      }));
      onMailChanged?.();
      if (!mounted.current) return;
      timedRetry.current = null;
      finishScheduled();
    } catch (err) {
      if (freezeConflict(err)) {
        setUndoToast({ visible: false, countdown: 0, phase: "failed" });
        return;
      }
      setUndoToast({
        visible: true,
        countdown: 0,
        failure: sendFailure(err),
        phase: scheduling.attempt.current ? "unconfirmed" : "failed",
      });
    } finally {
      submitting.current = false;
      setPreparing(false);
    }
  };

  const handleSend = async () => {
    const checking = !!scheduling.attempt.current;
    if (
      !checking &&
      (readingAttachments ||
        discarding ||
        conflict ||
        sourceUnavailable ||
        recovery)
    )
      return;
    const recipients = checking
      ? { to: [], cc: [], bcc: [] }
      : commitRecipients();
    if (!recipients || (!checking && !recipients.to.length)) return;
    if (
      !checking &&
      localOnly &&
      (!selectedExternalAccount || !onSendExternal)
    ) {
      toast({
        description: t("webmail_next.source_unavailable"),
        variant: "destructive",
      });
      return;
    }

    if (submitting.current || undoTimerRef.current) return;

    if (!checking && selectedExternalAccount && onSendExternal) {
      submitting.current = true;
      setPreparing(true);
      setUndoToast({ visible: true, countdown: 0, phase: "sending" });
      try {
        await onSendExternal(selectedExternalAccount, {
          ...recipients,
          subject: draft.subject,
          html: draft.html || "",
          text: draft.text,
          inReplyTo: inReplyTo || draft.in_reply_to || undefined,
          attachments: draft.attachments || [],
        });
        onMailChanged?.();
        if (!mounted.current) return;
        setUndoToast({ visible: true, countdown: 0, phase: "sent" });
        setTimeout(() => {
          setUndoToast((prev) =>
            prev.phase === "sent" ? { ...prev, visible: false } : prev,
          );
        }, 3000);
        clearDraft();
        onClose();
      } catch {
        setUndoToast({ visible: true, countdown: 0, phase: "failed" });
      } finally {
        submitting.current = false;
        setPreparing(false);
      }
      return;
    }

    if (checking || (serverManagedUndo && !direct.attempt.current)) {
      if (submitting.current || undoToast.scheduledId) return;
      submitting.current = true;
      setPreparing(true);
      try {
        const sched = await scheduling.submit(async () => ({
          ...(await scheduleSource()),
          ...(undoDelaySeconds
            ? { undo_seconds: undoDelaySeconds }
            : { immediate: true as const }),
        }));
        onMailChanged?.();
        if (!mounted.current) return;
        if (
          sched.status !== "pending" ||
          !Number.isFinite(Date.parse(sched.send_at))
        ) {
          finishScheduled();
          return;
        }
        // The server owns the accepted draft. Expiry of its undo window
        // confirms scheduling only; SMTP delivery is tracked in Scheduled.
        const due = Date.parse(sched.send_at);
        const tick = () => {
          if (!scheduling.receiptSessionActive()) {
            if (undoTimerRef.current) clearInterval(undoTimerRef.current);
            undoTimerRef.current = null;
            receiptSessionLost();
            return;
          }
          const remaining = Math.max(0, Math.ceil((due - Date.now()) / 1000));
          if (remaining === 0) {
            if (undoTimerRef.current) clearInterval(undoTimerRef.current);
            undoTimerRef.current = null;
            setUndoToast({ visible: false, countdown: 0, phase: "sending" });
            finishScheduled();
            return;
          }
          setUndoToast({
            visible: true,
            countdown: remaining,
            phase: "sending",
            scheduledId: sched.id,
          });
        };
        undoTimerRef.current = setInterval(tick, 1000);
        tick();
      } catch (err) {
        if (freezeConflict(err)) {
          setUndoToast({ visible: false, countdown: 0, phase: "failed" });
          return;
        }
        setUndoToast({
          visible: true,
          countdown: 0,
          failure: sendFailure(err),
          phase: scheduling.attempt.current ? "unconfirmed" : "failed",
        });
      } finally {
        submitting.current = false;
        setPreparing(false);
      }
      return;
    }

    // Strict terminal-state toast (global-review 追加①): the "sent" surface
    // only appears after POST /mailbox/send resolves successfully. The
    // countdown window below is a cancel window BEFORE the send fires; undo
    // during it cancels the send entirely (Undo semantics preserved).
    setUndoToast({
      visible: true,
      countdown: undoDelaySeconds,
      phase: "sending",
    });

    let remaining = direct.attempt.current ? 0 : undoDelaySeconds;
    const finishSend = async () => {
      if (undoTimerRef.current) {
        clearInterval(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      setUndoToast((prev) => ({ ...prev, countdown: 0, phase: "sending" }));
      submitting.current = true;
      setPreparing(true);
      try {
        await direct.submit(async () => {
          const saved = serverManagedUndo ? await savedForSend() : undefined;
          const folder = saved?.folder_enc || draftFolderEnc;
          if (saved && !folder) throw new Error("Missing draft folder");
          return {
            draft_source:
              saved && folder
                ? {
                    uid: saved.uid,
                    uid_validity: saved.uid_validity,
                    folder_enc: folder,
                  }
                : undefined,
            from: from || undefined,
            ...recipients,
            subject: draft.subject,
            // Reply/forward flows pass the original Message-ID so the SMTP
            // layer writes In-Reply-To/References and the reply threads.
            // Resumed drafts carry their own original Message-ID; fall back
            // to the prop for a dock that was opened for this reply.
            in_reply_to: inReplyTo || draft.in_reply_to || undefined,
            text: draft.text,
            html: draft.html || undefined,
            attachments: draft.attachments,
          };
        });

        onMailChanged?.();
        if (!mounted.current) return;
        setUndoToast({ visible: true, countdown: 0, phase: "sent" });
        setTimeout(() => {
          setUndoToast((prev) =>
            prev.phase === "sent" ? { ...prev, visible: false } : prev,
          );
        }, 3000);
        clearDraft();
        onClose();
      } catch (err) {
        if (freezeConflict(err)) {
          setUndoToast({ visible: false, countdown: 0, phase: "failed" });
          return;
        }
        // Send failed: the toast must not claim success. Keep the draft and
        // the dock open, surface the failure with an explicit retry entry.
        setUndoToast({
          visible: true,
          countdown: 0,
          failure: sendFailure(err),
          phase: direct.attempt.current ? "submissionUnconfirmed" : "failed",
        });
      } finally {
        submitting.current = false;
        setPreparing(false);
      }
    };

    if (remaining <= 0) {
      void finishSend();
      return;
    }

    undoTimerRef.current = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        void finishSend();
      } else {
        setUndoToast((prev) => ({ ...prev, countdown: remaining }));
      }
    }, 1000);
  };
  sendAction.current = () => {
    void handleSend();
  };

  const handleUndo = async () => {
    if (undoTimerRef.current) {
      clearInterval(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    if (undoToast.scheduledId != null) {
      if (submitting.current) return;
      if (!scheduling.receiptSessionActive()) return receiptSessionLost();
      submitting.current = true;
      try {
        const result = await cancelScheduledSend(undoToast.scheduledId);
        if (!result.cancelled) throw new Error("Cancellation not confirmed");
        if (!scheduling.receiptSessionActive()) return receiptSessionLost();
        onMailChanged?.();
      } catch {
        if (!scheduling.receiptSessionActive()) return receiptSessionLost();
        const id = undoToast.scheduledId;
        let status = "";
        try {
          status =
            (await listScheduledSends(undefined, { id })).items.find(
              (item) => item.id === id,
            )?.status ?? "";
        } catch {
          /* Keep the original schedule locked until confirmed. */
        }
        if (!scheduling.receiptSessionActive()) return receiptSessionLost();
        onMailChanged?.();
        if (status !== "cancelled") {
          setCancelState(status);
          setUndoToast((previous) => ({
            ...previous,
            countdown: 0,
            phase: "cancelFailed",
          }));
          return;
        }
      } finally {
        submitting.current = false;
      }
    }
    setUndoToast({
      visible: false,
      countdown: undoDelaySeconds,
      phase: "sending",
    });
    // Keep draft intact for modification
  };

  const popout = presentation === "popout";
  // In-app popouts keep the workspace shell, so the composer fills the content
  // area instead of the whole viewport (decision Q3 A).
  const page = presentation === "page";
  const chromeLess = popout || page;
  const openPopoutWindow = () => {
    if (
      popoutPendingRef.current ||
      conflict ||
      recovery ||
      (localOnly && hasComposeContent(draft))
    )
      return;
    if (readingAttachments || discarding || preparing) return;
    // Open synchronously so the browser keeps the click gesture; async
    // window.open after draft flush would navigate the current tab or get blocked.
    // Compose windows get a unique target (N1) and a loading page (F17).
    const popup = openMailPopoutPlaceholder(
      newMailPopoutComposeTarget(),
      t("webmail_next.popout_loading", {
        defaultValue: "Opening compose window…",
      }),
    );
    if (!popup) {
      toast({
        title: t("webmail_next.popout_blocked_compose", {
          defaultValue:
            "Allow pop-up windows to open the composer in a new window",
        }),
        variant: "warning",
      });
      return;
    }
    const hasContent = hasComposeContent(draft);
    popoutPendingRef.current = true;
    void (async () => {
      try {
        let path = popoutComposePath({ windowMode: true });
        if (hasContent) {
          const saved = await savedForSend();
          if (!saved.folder_enc || !saved.uid) {
            popup.close();
            toast({
              title: t("webmail_next.draft_save_failed"),
              variant: "destructive",
            });
            return;
          }
          path = popoutComposePath({
            folder: saved.folder_enc,
            uid: saved.uid,
            uidValidity: saved.uid_validity,
            windowMode: true,
          });
        }
        if (!navigateMailPopout(popup, path)) {
          // The reserved window was closed (or blocked from navigating): keep
          // the dock and its draft instead of silently dropping the composer.
          popup.close();
          toast({
            title: t("webmail_next.popout_blocked_compose", {
              defaultValue:
                "Allow pop-up windows to open the composer in a new window",
            }),
            variant: "warning",
          });
          return;
        }
        onClose();
      } catch {
        popup.close();
        toast({
          title: t("webmail_next.draft_save_failed"),
          variant: "destructive",
        });
      } finally {
        popoutPendingRef.current = false;
      }
    })();
  };

  const surface = (
    <>
      {sourceUnavailable && !conflict && (
        <div
          className="fixed z-[80] inset-x-2 top-8 mx-auto max-w-sm rounded-xl p-4 bg-[var(--um-surface)] text-sm shadow-lg"
          role="alert"
        >
          {t("page.webmail.compose_draft_restore_failed")}{" "}
          <Button onClick={recheckSource}>{t("action.retry")}</Button>
        </div>
      )}
      {conflict && (
        <div
          role="alertdialog"
          aria-modal="true"
          data-testid="draft-version-conflict"
          aria-label={t("webmail_next.draft_collision")}
          className="fixed z-[80] inset-x-2 top-8 mx-auto max-w-md max-h-[80dvh] overflow-auto rounded-xl p-4 bg-[var(--um-surface)] text-sm shadow-lg"
        >
          <p>
            {t(
              conflict === "DRAFT_SEND_LOCKED"
                ? "webmail_next.draft_source_gone"
                : "webmail_next.draft_collision",
            )}
          </p>
          <div className="my-3 space-y-1 border-y p-2 [overflow-wrap:anywhere]">
            <p>{draft.subject}</p>
            <p>
              {[...draft.to, ...(draft.cc ?? []), ...(draft.bcc ?? [])].join(
                ", ",
              )}
            </p>
            <p className="max-h-28 overflow-auto whitespace-pre-wrap">
              {draft.text}
            </p>
            <p>{draft.attachments?.map((a) => a.filename).join(", ")}</p>
          </div>
          {latestSummary && (
            <div
              data-testid="draft-latest-summary"
              className="my-3 max-h-36 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              <strong>{t("webmail_next.keep_server")}</strong>
              <p>{latestSummary}</p>
            </div>
          )}
          {loadFailed && (
            <p role="alert">{t("page.webmail.compose_draft_restore_failed")}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {conflict !== "DRAFT_SEND_LOCKED" && (
              <Button
                type="button"
                data-testid="draft-save-copy"
                disabled={loadingLatest}
                onClick={() => void resolveConflict(true)}
              >
                {t("webmail_next.draft_fork")}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={loadingLatest}
              data-testid="draft-load-latest"
              onClick={() => void resolveConflict(false)}
            >
              {t("webmail_next.draft_load_latest")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={loadingLatest}
              autoFocus
              onClick={onClose}
            >
              {t("common.close")}
            </Button>
          </div>
        </div>
      )}
      {recovery && (
        <div
          role="alertdialog"
          aria-label={t("webmail_next.recover_local")}
          className="fixed z-[60] inset-x-2 top-8 mx-auto max-w-sm max-h-[80dvh] overflow-auto rounded-xl p-4 bg-[var(--um-surface)] text-sm shadow-lg"
        >
          <p>{t("webmail_next.recover_local")}</p>
          {[recovery, draft].map((choice, i) => (
            <div key={i} className="mt-3 border-t p-1 break-words">
              <p>{choice.subject}</p>
              <p>
                {[
                  ...choice.to,
                  ...(choice.cc ?? []),
                  ...(choice.bcc ?? []),
                ].join(", ")}
              </p>
              <p className="max-h-28 overflow-auto whitespace-pre-wrap">
                {choice.text}
              </p>
              <Button type="button" onClick={() => chooseRecovery(i === 0)}>
                {t(
                  i === 0
                    ? "webmail_next.keep_local"
                    : "webmail_next.keep_server",
                )}
              </Button>
            </div>
          ))}
        </div>
      )}
      {/* 1. Floating Docked Compose Window */}
      <div
        data-testid="webmail-compose-dock"
        data-compose-dock="true"
        data-presentation={presentation}
        style={
          chromeLess || !viewport
            ? undefined
            : {
                ...(isMinimized
                  ? {}
                  : {
                      maxHeight: `calc(${viewport.height}px - 1rem - env(safe-area-inset-top) - env(safe-area-inset-bottom))`,
                    }),
                top: "auto",
                bottom: `calc(${viewport.bottom}px + env(safe-area-inset-bottom) + ${isMinimized ? "0px" : "0.5rem"})`,
              }
        }
        inert={
          Boolean(recovery || conflict) ||
          discarding ||
          preparing ||
          Boolean(
            undoToast.scheduledId ||
            scheduling.attempt.current ||
            direct.attempt.current,
          ) ||
          undefined
        }
        aria-busy={discarding || preparing || undefined}
        data-minimized={isMinimized ? "true" : "false"}
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes("Files")) {
            e.preventDefault();
            setIsDragOverFiles(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setIsDragOverFiles(false);
          }
        }}
        onDrop={(e) => {
          setIsDragOverFiles(false);
          const files = Array.from(e.dataTransfer?.files ?? []);
          if (files.length > 0) {
            e.preventDefault();
            void addAttachmentFiles(files);
          }
        }}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData?.files ?? []);
          if (files.length > 0) {
            e.preventDefault();
            void addAttachmentFiles(files);
          }
        }}
        className={`um-compose-surface ws-mail-card fixed z-50 transition-shadow duration-[220ms] ease-[var(--ws-ease-out)] bg-[var(--um-surface)] border shadow-[var(--elev-dock)] flex flex-col ${
          isDragOverFiles
            ? "border-[var(--um-cta)] ring-2 ring-[var(--um-cta)]/25"
            : "border-[var(--ws-mail-card-border,var(--um-border-strong))]"
        } ${
          page
            ? "!relative !inset-auto !h-full !w-full !max-w-none rounded-none border-0 shadow-none"
            : popout
              ? "inset-0 h-dvh w-full max-w-none rounded-none border-0 shadow-none"
              : isMaximized
                ? "inset-x-4 h-dvh rounded-xl"
                : isMinimized
                  ? "bottom-0 right-8 w-72 h-10 rounded-t-xl overflow-hidden"
                  : "inset-x-2 bottom-2 h-[calc(100dvh-1rem)] w-auto sm:inset-x-auto sm:right-6 sm:h-[min(640px,calc(100dvh-1rem))] sm:w-[580px] max-w-full rounded-t-xl"
        }`}
      >
        {/* Dock Header */}
        <div className="h-11 px-4 bg-[var(--um-surface-subtle)]/80 text-[var(--um-ink-emphasis)] border-b border-[var(--um-border-subtle)] flex items-center justify-between shrink-0 select-none rounded-t-xl">
          <span className="text-[13px] font-semibold tracking-[-0.015em] truncate">
            {draft.subject || t("webmail_next.compose")}
          </span>
          <div className="flex items-center gap-1">
            {!chromeLess && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    if (readingAttachments || discarding) return;
                    if (onMinimizeToTray && !isMinimized) {
                      onMinimizeToTray({
                        from: from || undefined,
                        to: draft.to,
                        cc: draft.cc || [],
                        bcc: draft.bcc || [],
                        subject: draft.subject,
                        html: draft.html || "",
                        text: draft.text,
                        attachments: draft.attachments || [],
                        uid: draft.uid,
                        uidValidity: draft.uid_validity,
                        inReplyTo: inReplyTo || draft.in_reply_to,
                        aiSource: draft.reply_source,
                      });
                      return;
                    }
                    setIsMinimized((p) => !p);
                  }}
                  className="ws-mail-toolbar-btn !h-7 !w-7"
                  aria-label={
                    isMinimized
                      ? t("webmail_next.expand")
                      : t("webmail_next.minimize")
                  }
                  title={
                    isMinimized
                      ? t("webmail_next.expand")
                      : t("webmail_next.minimize")
                  }
                >
                  <Minus className="w-3.5 h-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-testid="compose-popout-button"
                  disabled={localOnly && hasComposeContent(draft)}
                  onClick={openPopoutWindow}
                  className="ws-mail-toolbar-btn !h-7 !w-7"
                  aria-label={t(
                    "webmail_next.popout_window",
                    "Open in new window",
                  )}
                  title={
                    localOnly && hasComposeContent(draft)
                      ? t("webmail_next.popout_external_disabled")
                      : t("webmail_next.popout_window", "Open in new window")
                  }
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setIsMaximized((p) => !p)}
                  className="ws-mail-toolbar-btn !h-7 !w-7"
                  aria-label={
                    isMaximized
                      ? t("webmail_next.restore")
                      : t("webmail_next.maximize")
                  }
                  title={
                    isMaximized
                      ? t("webmail_next.restore")
                      : t("webmail_next.maximize")
                  }
                >
                  {isMaximized ? (
                    <Minimize2 className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" />
                  )}
                </Button>
              </>
            )}
            <Button
              data-testid="compose-close-button"
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => handleClose.current()}
              className="ws-mail-toolbar-btn !h-7 !w-7"
              aria-label={t("webmail_next.close")}
              title={t("webmail_next.close")}
            >
              <X className="w-3.5 h-3.5" />
            </Button>
          </div>
        </div>

        {/* Dock Body (Hidden when minimized) */}
        {!isMinimized && (
          <div className="flex-1 min-h-0 flex bg-[var(--um-surface)] rounded-b-xl">
            {/* Left Column: Editor & Form Controls */}
            <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[var(--um-surface)] rounded-b-xl">
              <div className="min-h-0 max-h-[55%] overflow-y-auto overscroll-contain shrink-0">
                {localBranches.length > 0 && (
                  <details
                    className="px-4 py-2 text-sm text-[var(--um-ink-secondary)]"
                    data-testid="draft-local-branches"
                  >
                    <summary className="cursor-pointer">
                      {t("webmail_next.local_branches")}
                    </summary>
                    <p className="my-2">
                      {t("webmail_next.local_branches_hint")}
                    </p>
                    {localBranches.map(({ key, preview }) => (
                      <div
                        className="flex items-center gap-2 border-t py-1"
                        key={key}
                      >
                        <span className="min-w-0 flex-1 break-words">
                          {preview}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => copyLocalBranch(key)}
                        >
                          {t("webmail_next.draft_copy_source")}
                        </Button>
                      </div>
                    ))}
                  </details>
                )}
                {/* Header Form: From identity, Recipient chips & Cc/Bcc */}
                <div className="px-4 pt-2 border-b border-[var(--um-border-subtle)] space-y-0.5 bg-[var(--um-surface)] shrink-0">
                  {(identities.length > 0 || externalAccounts.length > 0) && (
                    <div className="flex items-center gap-2 py-1 border-b border-[var(--um-border-subtle)]">
                      <span className="w-12 text-[13px] text-[var(--um-ink-muted)] shrink-0">
                        {t("webmail_next.from_label", "From")}:
                      </span>
                      <div className="relative flex items-center min-w-0">
                        <select
                          data-testid="compose-from-select"
                          value={from}
                          onChange={(e) => handleSelectIdentity(e.target.value)}
                          className="ws-select h-7 w-auto max-w-full rounded-[var(--um-radius-sm)] border border-[var(--um-border)] bg-[var(--um-surface-subtle)] pl-2 pr-7 text-xs font-medium text-[var(--um-ink)] hover:border-[var(--um-border-strong)] hover:bg-[var(--um-row-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                        >
                          {identities.map((id) => (
                            <option key={id.address} value={id.address}>
                              {id.address}
                            </option>
                          ))}
                          {externalAccounts.map((acc) => {
                            const key = sourceAccountKey(acc);
                            return (
                              <option key={key} value={key}>
                                {acc.email || acc.displayName || acc.id}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    </div>
                  )}
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-1">
                    <WebmailRecipientChips
                      ref={toRef}
                      label={t("page.webmail.compose_to")}
                      recipients={draft.to}
                      onChange={(to) => updateDraft({ to })}
                      testId="compose-to-input"
                    />
                    <div className="flex shrink-0 items-center gap-1 py-1.5 text-xs text-[var(--um-ink-secondary)]">
                      {!ccVisible && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setShowCc(true)}
                          className="h-auto px-1 py-0 text-xs font-normal hover:bg-transparent hover:text-[var(--um-ink)]"
                        >
                          {t("page.webmail.compose_cc")}
                        </Button>
                      )}
                      {!bccVisible && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setShowBcc(true)}
                          className="h-auto px-1 py-0 text-xs font-normal hover:bg-transparent hover:text-[var(--um-ink)]"
                        >
                          {t("page.webmail.compose_bcc")}
                        </Button>
                      )}
                    </div>
                  </div>

                  {ccVisible && (
                    <WebmailRecipientChips
                      ref={ccRef}
                      label={t("page.webmail.compose_cc")}
                      recipients={draft.cc || []}
                      onChange={(cc) => {
                        setShowCc(true);
                        updateDraft({ cc });
                      }}
                      testId="compose-cc-input"
                    />
                  )}

                  {bccVisible && (
                    <WebmailRecipientChips
                      ref={bccRef}
                      label={t("page.webmail.compose_bcc")}
                      recipients={draft.bcc || []}
                      onChange={(bcc) => {
                        setShowBcc(true);
                        updateDraft({ bcc });
                      }}
                      testId="compose-bcc-input"
                    />
                  )}

                  <div className="flex items-center py-1">
                    <Input
                      data-testid="compose-subject-input"
                      type="text"
                      value={draft.subject}
                      onChange={(e) => updateDraft({ subject: e.target.value })}
                      placeholder={t("compose.subject_placeholder")}
                      className="w-full h-auto border-0 shadow-none px-0 bg-transparent text-sm text-[var(--um-ink)] font-medium placeholder:text-[var(--um-ink-muted)] focus-visible:ring-0 py-1.5"
                    />
                  </div>
                </div>

                {/* Attachment Error Notice */}
                {attachmentError && (
                  <div
                    data-testid="attachment-error-notice"
                    className="px-4 py-1.5 bg-[var(--um-danger-fill)] border-b border-[var(--um-danger-border)] flex items-center gap-2 text-xs text-[var(--um-danger-strong)]"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{attachmentError}</span>
                  </div>
                )}

                {/* Attachments Pill List */}
                {draft.attachments && draft.attachments.length > 0 && (
                  <div className="px-4 py-1.5 border-b border-[var(--um-border-subtle)] flex flex-wrap gap-1.5 max-h-24 overflow-y-auto bg-[var(--um-surface-subtle)]/40">
                    {draft.attachments.map((att, idx) => (
                      <div
                        key={att.filename + idx}
                        className="flex items-center gap-1.5 px-2.5 py-1 bg-[var(--um-surface)] border border-[var(--um-border)] rounded-full text-[12.5px] text-[var(--um-ink-secondary)]"
                      >
                        <Paperclip className="w-3 h-3 text-[var(--um-ink-secondary)]" />
                        <span className="truncate max-w-[140px]">
                          {att.filename}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => handleRemoveAttachment(idx)}
                          className="h-4 w-4 p-0.5 hover:bg-transparent hover:text-[var(--um-danger-strong)]"
                        >
                          <X className="w-3 h-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                {canShowAI && (
                  <div
                    data-testid="compose-ai-panel-disclosure"
                    data-open={aiPanelOpen ? "true" : "false"}
                    className="ws-disclosure shrink-0"
                  >
                    <div className="ws-disclosure-inner">
                      {(aiPanelOpen || aiPanelMounted) && (
                        <div className="px-4 pt-2.5 pb-1">
                          <MailboxAIPanel
                            embedded
                            draft={draft.text}
                            locked={Boolean(
                              discarding ||
                              preparing ||
                              undoToast.scheduledId ||
                              scheduling.attempt.current ||
                              direct.attempt.current,
                            )}
                            message={
                              draft.reply_source
                                ? {
                                    folder: decodeFolderName(
                                      draft.reply_source.folder_enc,
                                    ),
                                    uid: draft.reply_source.uid,
                                    uid_validity:
                                      draft.reply_source.uid_validity,
                                  }
                                : undefined
                            }
                            onAdopt={(value, subject) =>
                              updateDraft({
                                text: value,
                                html: plainToHTML(value),
                                ...(subject ? { subject } : {}),
                              })
                            }
                          />
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
              {/* TipTap Rich Text Editor */}
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                <WebmailEditorTiptap
                  content={isPlainText ? draft.text : draft.html || draft.text}
                  isPlainText={isPlainText}
                  onChange={(html, text) => updateDraft({ html, text })}
                  onTogglePlainText={() => setIsPlainText((p) => !p)}
                  snippets={snippets}
                  editorApiRef={editorApiRef}
                />
              </div>

              {/* Dock Bottom Footer Bar */}
              <div className="h-12 px-4 border-t border-[var(--um-border-subtle)] bg-[var(--um-surface-subtle)]/60 rounded-b-xl flex items-center justify-between shrink-0 select-none">
                <div className="flex items-center gap-2">
                  <div
                    className="relative flex items-center"
                    ref={scheduleMenuRef}
                  >
                    <Button
                      data-testid="compose-send-button"
                      type="button"
                      size="sm"
                      onClick={handleSend}
                      disabled={
                        Boolean(conflict || sourceUnavailable) ||
                        draft.to.length === 0 ||
                        Boolean(attachmentError) ||
                        (undoToast.visible && undoToast.phase === "sending")
                      }
                      className={`${wsBtnPrimarySm} px-4`}
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{t("webmail_next.send")}</span>
                    </Button>
                    {!localOnly && (
                      <button
                        ref={scheduleButtonRef}
                        data-testid="compose-schedule-toggle"
                        type="button"
                        disabled={
                          Boolean(conflict || sourceUnavailable) ||
                          draft.to.length === 0 ||
                          Boolean(attachmentError)
                        }
                        onClick={() => setScheduleOpen((o) => !o)}
                        className={`ml-1.5 ${wsBtnSecondarySm} px-2`}
                        title={t("webmail_next.schedule_send", "Schedule send")}
                        aria-label={t(
                          "webmail_next.schedule_send",
                          "Schedule send",
                        )}
                      >
                        <Clock className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {scheduleOpen && (
                      <div className="ws-popover-in ws-mail-glass rounded-xl absolute bottom-10 left-0 z-40 w-60 p-2 space-y-1.5 text-xs">
                        {[
                          {
                            label: t(
                              "webmail_next.schedule_tomorrow_morning",
                              "Tomorrow 09:00",
                            ),
                            at: () => {
                              const d = new Date();
                              d.setDate(d.getDate() + 1);
                              d.setHours(9, 0, 0, 0);
                              return d.toISOString();
                            },
                          },
                          {
                            label: t(
                              "webmail_next.schedule_tomorrow_afternoon",
                              "Tomorrow 14:00",
                            ),
                            at: () => {
                              const d = new Date();
                              d.setDate(d.getDate() + 1);
                              d.setHours(14, 0, 0, 0);
                              return d.toISOString();
                            },
                          },
                        ].map((preset) => (
                          <Button
                            key={preset.label}
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleScheduleAt(preset.at())}
                            className="w-full h-auto justify-start text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--um-row-hover)] text-xs font-normal text-[var(--um-ink)]"
                          >
                            {preset.label}
                          </Button>
                        ))}
                        <div className="pt-1 border-t border-[var(--um-border)] flex items-center gap-1">
                          <Input
                            type="datetime-local"
                            min={formatLocalDateTimeInput(
                              new Date(Date.now() + 60_000),
                            )}
                            value={customScheduleAt}
                            onChange={(e) =>
                              setCustomScheduleAt(e.target.value)
                            }
                            className="flex-1 h-8 px-1.5 rounded-lg border-[var(--um-border-strong)] bg-[var(--um-ground)] text-xs text-[var(--um-ink)] shadow-none"
                          />
                          <Button
                            type="button"
                            size="sm"
                            disabled={!customScheduleAt}
                            onClick={() =>
                              void handleScheduleAt(customScheduleAt)
                            }
                            className="px-2.5 h-8 rounded-lg bg-[var(--um-cta)] hover:bg-[var(--um-cta-hover)] text-[var(--um-cta-foreground)] text-xs font-medium disabled:opacity-50"
                          >
                            {t("webmail_next.schedule_go", "Set")}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>

                  <ComposeTemplatePicker
                    active={isOpen}
                    onInsert={(rendered) => {
                      if (rendered.subject && !draft.subject.trim()) {
                        updateDraft({ subject: rendered.subject });
                      }
                      if (editorApiRef.current) {
                        editorApiRef.current.insertContent(rendered.body_html);
                      } else {
                        updateDraft({
                          text: `${draft.text || ""}${draft.text ? "\n" : ""}${rendered.body_text}`,
                        });
                      }
                    }}
                  />

                  {snippets.length > 0 && (
                    <div className="relative" ref={snippetsMenuRef}>
                      <button
                        ref={snippetsButtonRef}
                        type="button"
                        onClick={() => setSnippetsOpen((o) => !o)}
                        className="p-1.5 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] hover:bg-[var(--um-row-hover)] rounded-md transition-colors"
                        title={t("webmail_next.snippets", "Snippets")}
                        aria-label={t("webmail_next.snippets", "Snippets")}
                      >
                        <FileText className="w-4 h-4" />
                      </button>
                      {snippetsOpen && (
                        <div className="ws-popover-in ws-mail-glass rounded-xl absolute bottom-10 left-0 z-40 w-56 p-1">
                          {snippets.map((s) => (
                            <Button
                              key={s.id}
                              type="button"
                              variant="ghost"
                              onClick={() => {
                                setSnippetsOpen(false);
                                if (editorApiRef.current) {
                                  editorApiRef.current.insertContent(s.content);
                                } else {
                                  updateDraft({
                                    text: `${draft.text || ""}${draft.text ? "\n" : ""}${s.content}`,
                                  });
                                }
                              }}
                              className="w-full h-auto rounded-lg flex-col items-start text-left px-2.5 py-1.5 text-xs font-normal hover:bg-[var(--um-row-hover)]"
                            >
                              <div className="font-medium text-[var(--um-ink)] truncate">
                                {s.title}
                              </div>
                              <div className="text-[var(--um-ink-secondary)] truncate">
                                /{s.shortcut}
                              </div>
                            </Button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <label
                    className="p-1.5 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] hover:bg-[var(--um-row-hover)] rounded-md cursor-pointer transition-colors"
                    title={t(
                      "webmail_next.attach_file_limit",
                      "Attach file (max 5MB single, 10MB total)",
                    )}
                  >
                    <Paperclip className="w-4 h-4" />
                    <input
                      data-testid="compose-file-input"
                      type="file"
                      multiple
                      disabled={readingAttachments || discarding}
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                  </label>

                  {aiTasks.canRetry && (
                    <button
                      type="button"
                      className="px-1 text-xs underline"
                      disabled={aiTasks.retrying}
                      onClick={() => void aiTasks.refetch()}
                    >
                      {t("webmail_next.ai_tasks_retry")}
                    </button>
                  )}
                  {canShowAI && (
                    <button
                      type="button"
                      data-testid="compose-ai-toggle"
                      aria-pressed={aiPanelOpen}
                      aria-label={t("webmail_next.ai_toggle")}
                      title={t("webmail_next.ai_toggle")}
                      onClick={() => {
                        setAiPanelMounted(true);
                        setAiPanelOpen((open) => !open);
                      }}
                      className={`ws-mail-toolbar-btn !h-7 !w-7 ${
                        aiPanelOpen ? "text-[var(--um-ai-accent-strong)]" : ""
                      }`}
                    >
                      <Sparkles className="w-4 h-4" />
                    </button>
                  )}

                  <WorkspaceUIActions
                    point="mail.compose.toolbar"
                    context={{}}
                  />

                  {composeToolbarSlot}
                </div>

                <div className="flex items-center gap-3 text-xs text-[var(--um-ink-secondary)]">
                  {readingAttachments ? (
                    <span role="status">
                      {t("page.webmail.compose_reading_attachments")}
                    </span>
                  ) : discardError ? (
                    <span role="alert">{t(discardError)}</span>
                  ) : cleanupPending && !lastSaveFailed && !isSaving ? (
                    <span role="status">
                      {t("page.webmail.compose_cleanup_pending")}
                    </span>
                  ) : !lastSaveFailed &&
                    localOnly &&
                    hasComposeContent(draft) ? (
                    // R3: external source accounts never reach the server
                    // draft endpoint, so this draft is deliberately local.
                    <span data-testid="draft-local-only-notice" role="status">
                      {t("webmail_next.draft_external_local_only")}
                    </span>
                  ) : isSaving ? (
                    <span data-testid="draft-status-indicator">
                      {t("webmail_next.saving_draft", "Saving draft...")}
                    </span>
                  ) : lastSaveFailed ? (
                    <span
                      data-testid="draft-save-error-notice"
                      role="status"
                      className="flex items-center gap-2 text-[var(--um-danger-strong)]"
                    >
                      {saveErrorCode
                        ? t(`error.${saveErrorCode}`)
                        : t("webmail_next.draft_save_failed")}
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        data-testid="draft-save-retry"
                        onClick={() => void retrySave()}
                        className="h-auto p-0 text-xs text-[var(--um-danger-strong)] underline underline-offset-2 font-medium hover:opacity-80"
                      >
                        {t("webmail_next.draft_retry_save")}
                      </Button>
                    </span>
                  ) : (
                    <span data-testid="draft-status-indicator">
                      {lastSavedAt
                        ? `${t("webmail_next.draft_saved")} ${lastSavedAt}`
                        : !draft.uid &&
                            (draft.subject.trim() ||
                              draft.text.trim() ||
                              draft.to.length > 0)
                          ? t("webmail_next.draft_unsaved")
                          : ""}
                    </span>
                  )}

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={readingAttachments || discarding}
                    onClick={async () => {
                      setDiscarding(true);
                      try {
                        if (await discardDraft()) {
                          onClose();
                        }
                      } finally {
                        setDiscarding(false);
                      }
                    }}
                    className="ws-mail-toolbar-btn !h-7 !w-7 hover:text-[var(--um-danger-strong)]"
                    title={t("page.webmail.compose_discard")}
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 2. Send Toast — strictly reflects the send API terminal state:
          countdown/cancel window while "sending", success only after the
          POST resolves, failure keeps the draft with an explicit retry. */}
      {undoToast.visible && (
        <div
          data-testid="undo-send-toast"
          className="ws-popover-in fixed bottom-6 left-1/2 -translate-x-1/2 z-[100] overflow-hidden px-4 py-2.5 bg-[var(--um-cta)] text-[var(--um-cta-foreground)] rounded-[var(--um-radius-md)] shadow-[var(--ws-elev-modal)] flex items-center gap-4 text-xs font-medium tabular-nums"
        >
          {undoToast.phase === "sending" &&
            undoToast.countdown > 0 &&
            undoDelaySeconds > 0 && (
              <span
                aria-hidden="true"
                data-testid="undo-send-progress"
                className="ws-undo-progress absolute inset-x-0 bottom-0 h-[2px] bg-[var(--um-cta-foreground)]/60"
                style={{
                  ["--ws-undo-duration" as string]: `${undoDelaySeconds * 1000}ms`,
                }}
              />
            )}
          {undoToast.failure ? (
            <span role="alert">{t(undoToast.failure)}</span>
          ) : undoToast.phase === "submissionUnconfirmed" ? (
            <span data-testid="send-unconfirmed-toast" role="alert">
              {t("error.MAILBOX_SEND_UNCERTAIN")}
            </span>
          ) : undoToast.phase === "unconfirmed" ||
            undoToast.phase === "cancelFailed" ? (
            <span role="alert">
              {t(
                undoToast.phase === "unconfirmed"
                  ? scheduling.attempt.current?.retry
                    ? "webmail_next.schedule_no_receipt"
                    : "page.webmail.compose_schedule_uncertain"
                  : "page.webmail.scheduled_cancel_failed",
              )}
            </span>
          ) : undoToast.phase === "failed" ? (
            <span
              data-testid="send-failed-toast"
              role="status"
              className="text-[var(--um-danger-strong)]"
            >
              {t("webmail_next.send_failed")}
            </span>
          ) : undoToast.phase === "sent" ? (
            <span data-testid="send-sent-toast">
              {t("webmail_next.mail_sent")}
            </span>
          ) : (
            <span data-testid="send-pending-toast">
              {t("webmail_next.send_pending")} ({undoToast.countdown}s)
            </span>
          )}
          {((undoToast.phase === "sending" && undoToast.countdown > 0) ||
            (undoToast.phase === "cancelFailed" &&
              !undoToast.failure &&
              (!cancelState ||
                cancelState === "preparing" ||
                cancelState === "pending"))) && (
            <Button
              data-testid="undo-send-button"
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleUndo}
              className="h-auto flex items-center gap-1 px-2 py-0.5 bg-[var(--um-cta-foreground)]/20 hover:bg-[var(--um-cta-foreground)]/30 hover:text-[var(--um-cta-foreground)] text-[var(--um-cta-foreground)] rounded text-xs font-bold transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              <span>{t("webmail_next.undo_send")}</span>
            </Button>
          )}
          {undoToast.phase === "cancelFailed" && (
            <>
              {cancelState && (
                <span>
                  {t(
                    `webmail_next.scheduled_status_${cancelState}`,
                    cancelState,
                  )}
                </span>
              )}
              <button type="button" onClick={onClose}>
                {t("action.close")}
              </button>
            </>
          )}
          {scheduling.attempt.current?.receiptId && (
            <button type="button" onClick={onClose}>
              {t("action.close")}
            </button>
          )}
          {((!undoToast.failure && undoToast.phase === "failed") ||
            undoToast.phase === "unconfirmed" ||
            undoToast.phase === "submissionUnconfirmed") && (
            <Button
              data-testid="send-retry-button"
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                void (timedRetry.current
                  ? handleScheduleAt(timedRetry.current)
                  : handleSend())
              }
              className="h-auto flex items-center gap-1 px-2 py-0.5 bg-[var(--um-cta-foreground)]/20 hover:bg-[var(--um-cta-foreground)]/30 hover:text-[var(--um-cta-foreground)] text-[var(--um-cta-foreground)] rounded text-xs font-bold transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              <span>
                {t(
                  undoToast.phase === "unconfirmed" &&
                    !scheduling.attempt.current?.retry
                    ? "webmail_next.verify_send"
                    : "webmail_next.send_retry",
                )}
              </span>
            </Button>
          )}
        </div>
      )}
    </>
  );

  const host =
    !chromeLess && typeof document !== "undefined"
      ? document.querySelector(".um-shell[data-um-workspace]")
      : null;
  return host ? createPortal(surface, host) : surface;
}
