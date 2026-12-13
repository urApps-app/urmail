// web/src/features/mail/hooks/use-debounced-draft.ts
import { useState, useEffect, useRef, useCallback } from "react";
import { ApiRequestError } from "@/lib/api/client";
import {
  flushDraftOnPageHide,
  getExpiredMailboxSession,
  getMailboxAddress,
  saveDraft,
  serializeDraftForKeepalive,
  type MailboxAISource,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";

interface DraftPayload {
  from?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: OutgoingAttachment[];
  /**
   * Original Message-ID when this draft continues a reply/reply-all. Kept in
   * the persisted payload so resuming the draft still threads the message;
   * fresh and forward drafts never set it (v0.6.22 semantics).
   */
  in_reply_to?: string;
  reply_source?: MailboxAISource;
  folder_enc?: string;
  uid?: number;
  uid_validity?: number;
}

/**
 * Local draft stash durability (REVIEW-UX-002): `localStorage` so the only
 * copy of an unsent draft survives both page refreshes and full browser
 * restarts — the server copy is not guaranteed while the drafts endpoint is
 * gated. The mailbox address scopes the stash when a browser is shared.
 *
 * Review F13: one mailbox no longer shares a single slot between the main
 * workbench and every popout composer. Saved drafts are keyed by their IMAP
 * identity (`:draft:<uid>:<validity>`), fresh drafts by composer
 * (`:new` in the workbench, `:new:<composerId>` in a popout).
 */
const STORAGE_KEY = "urmail.webmail.active_draft";

/** Debounce between the last keystroke and the server draft save (Q4 A). */
export const DRAFT_SAVE_DEBOUNCE_MS = 800;

function mailboxPrefix(mailbox: string): string {
  return `${STORAGE_KEY}:${mailbox.toLowerCase()}`;
}

/** Key for one composer slot: a saved draft wins over the new-draft slot. */
export function draftStorageKey(
  prefix: string,
  draft: { uid?: number; uid_validity?: number },
  composerId?: string,
): string {
  if (draft.uid != null) {
    return draft.uid_validity != null
      ? `${prefix}:draft:${draft.uid}:${draft.uid_validity}`
      : `${prefix}:draft:${draft.uid}`;
  }
  return composerId ? `${prefix}:new:${composerId}` : `${prefix}:new`;
}

function parseKeyIdentity(key: string, prefix: string) {
  if (key === prefix) return { uid: undefined, validity: undefined };
  const rest = key.slice(prefix.length + 1);
  const parts = rest.split(":");
  if (parts[0] === "draft" && parts[1]) {
    const uid = Number(parts[1]);
    const validity = parts[2] != null ? Number(parts[2]) : undefined;
    return {
      uid: Number.isFinite(uid) ? uid : undefined,
      validity:
        validity != null && Number.isFinite(validity) ? validity : undefined,
    };
  }
  return { uid: undefined, validity: undefined };
}

/**
 * Remove every stashed slot that belongs to the given draft UIDs. The stash
 * now holds several slots per mailbox, so the prefix is scanned instead of
 * reading one fixed key (review F13).
 */
export function clearStoredDraftForUids(
  mailbox: string | null | undefined,
  uids: number[],
  validity?: number,
): void {
  if (typeof window === "undefined" || !mailbox || uids.length === 0) return;
  const prefix = mailboxPrefix(mailbox);
  const matches = (uid: number | undefined, keyValidity?: number) =>
    uid != null &&
    uids.includes(uid) &&
    (!validity || !keyValidity || keyValidity === validity);
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && (key === prefix || key.startsWith(`${prefix}:`))) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      const identity = parseKeyIdentity(key, prefix);
      if (identity.uid != null) {
        if (matches(identity.uid, identity.validity)) {
          window.localStorage.removeItem(key);
        }
        continue;
      }
      // Legacy/shared slots carry the identity in the payload instead.
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<DraftPayload>;
      if (matches(parsed.uid, parsed.uid_validity)) {
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // ignore unavailable storage
  }
}

function hasDraftContent(draft: DraftPayload | Partial<DraftPayload>): boolean {
  return Boolean(
    (draft.subject ?? "").trim() ||
    (draft.text ?? "").trim() ||
    (draft.html ?? "").trim() ||
    (draft.to ?? []).length > 0 ||
    (draft.cc ?? []).length > 0 ||
    (draft.bcc ?? []).length > 0 ||
    (draft.attachments ?? []).length > 0,
  );
}

function readStoredDraft(key: string | null): DraftPayload | null {
  if (!key) return null;
  try {
    const stored = localStorage.getItem(key);
    return stored ? (JSON.parse(stored) as DraftPayload) : null;
  } catch {
    return null;
  }
}

function writeStoredDraft(key: string | null, draft: DraftPayload): void {
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // ignore unavailable storage
  }
}

function removeStoredDraft(key: string | null): void {
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore unavailable storage
  }
}

const EMPTY_DRAFT: DraftPayload = {
  to: [],
  cc: [],
  bcc: [],
  subject: "",
  text: "",
  html: "",
  attachments: [],
};

export interface UseDebouncedDraftOptions {
  /**
   * Independent composer identity for fresh-draft slots. The workbench omits
   * it (one `:new` slot); each popout passes its own id.
   */
  composerId?: string;
  /**
   * R3 short-term strategy: an external source account is not a mailbox
   * identity (`source:<plugin>:<source>:<account>:` is not a valid From), so
   * the drafts endpoint rejects it and the composer must not autosave to the
   * server at all. When disabled the hook only writes the local stash, never
   * reports a save failure, and reports `localOnly`.
   *
   * The callback form lets the hook decide from its own current From — it
   * knows the restored draft before the caller can, so the very first
   * post-restore save attempt is already local-only.
   */
  serverDraftDisabled?: boolean | ((from: string | undefined) => boolean);
  /** The composer is open; page-lifecycle flushes stay inert while closed. */
  active?: boolean;
}

type InitialStash = {
  draft: DraftPayload | null;
  /** Slot that was read, or the slot this composer writes to. */
  key: string | null;
  legacy: boolean;
};

function readInitialStash(
  prefix: string | null,
  initialDraft: Partial<DraftPayload> | undefined,
  composerId: string | undefined,
): InitialStash {
  const writeKey = prefix
    ? draftStorageKey(prefix, initialDraft ?? {}, composerId)
    : null;
  if (!prefix || typeof window === "undefined") {
    return { draft: null, key: writeKey, legacy: false };
  }
  const candidates: { key: string; legacy: boolean }[] = [];
  candidates.push({ key: writeKey as string, legacy: false });
  // The pre-F13 shared slot is only claimed by the single workbench composer;
  // a popout must never adopt (and later overwrite) the workbench draft.
  if (!composerId) candidates.push({ key: prefix, legacy: true });
  for (const candidate of candidates) {
    const stored = readStoredDraft(candidate.key);
    if (stored && hasDraftContent(stored)) {
      return { draft: stored, key: candidate.key, legacy: candidate.legacy };
    }
  }
  return { draft: null, key: writeKey, legacy: false };
}

export function useDebouncedDraft(
  initialDraft?: Partial<DraftPayload>,
  defaultFrom?: string,
  trashSavedDraft?: (uid: number, validity: number) => Promise<boolean>,
  onDraftSaved?: () => void,
  options?: UseDebouncedDraftOptions,
) {
  const composerId = options?.composerId;
  const mailbox = (
    getExpiredMailboxSession()?.address || getMailboxAddress()
  )?.toLowerCase();
  const prefix = mailbox ? mailboxPrefix(mailbox) : null;
  const initialStashRef = useRef<InitialStash | null>(null);
  if (initialStashRef.current === null) {
    initialStashRef.current = readInitialStash(
      prefix,
      initialDraft,
      composerId,
    );
  }
  const initialStash = initialStashRef.current;
  const storageKeyRef = useRef<string | null>(initialStash.key);
  const legacyKeyRef = useRef<string | null>(
    initialStash.legacy && prefix ? prefix : null,
  );
  // A composer opened with explicit startup data (a saved draft being resumed)
  // is already backed by the server; only a stash-restored one is unsaved.
  const restoredFromStashRef = useRef(
    Boolean(initialStash.draft) && !initialDraft,
  );
  const [draft, setDraftState] = useState<DraftPayload>(() => {
    if (initialDraft) {
      return {
        from: initialDraft.from,
        to: initialDraft.to || [],
        cc: initialDraft.cc || [],
        bcc: initialDraft.bcc || [],
        subject: initialDraft.subject || "",
        text: initialDraft.text || "",
        html: initialDraft.html || "",
        attachments: initialDraft.attachments || [],
        in_reply_to: initialDraft.in_reply_to,
        reply_source: initialDraft.reply_source,
        folder_enc: initialDraft.folder_enc,
        uid: initialDraft.uid,
        uid_validity: initialDraft.uid_validity,
      };
    }
    const stored = initialStash.draft;
    if (stored) {
      return {
        ...EMPTY_DRAFT,
        ...stored,
      };
    }
    return { ...EMPTY_DRAFT };
  });
  /** True when this composer mounted from the local stash, not fresh input. */
  const restoredFromStash = restoredFromStashRef.current;

  const draftRef = useRef(draft);
  draftRef.current = draft;

  const [isSaving, setIsSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [lastSaveFailed, setLastSaveFailed] = useState(false);
  const [saveErrorCode, setSaveErrorCode] = useState<string | null>(null);
  const [discardError, setDiscardError] = useState<string | null>(null);
  /**
   * Unsaved edits. Cleared only by a save that covered every edit, so the
   * composer can warn before unload (review F4/Q4 A).
   */
  const [isDirty, setIsDirty] = useState(restoredFromStash);
  /** Mirror of `isDirty` for callbacks that must not depend on a render. */
  const dirtyRef = useRef(restoredFromStash);
  const editVersionRef = useRef(0);
  const discarding = useRef(false);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);

  // --- R3: local-only (external source account) drafts ---------------------
  // Resolved from the live From so a restored draft is covered on first save.
  const serverDraftDisabledOption = options?.serverDraftDisabled;
  const composeFrom = draft.from || defaultFrom;
  const serverDraftDisabled =
    typeof serverDraftDisabledOption === "function"
      ? serverDraftDisabledOption(composeFrom || undefined)
      : serverDraftDisabledOption === true;
  const serverDraftDisabledRef = useRef(serverDraftDisabled);
  serverDraftDisabledRef.current = serverDraftDisabled;
  /** `pagehide` fires once per document; a bfcache restore re-arms the save. */
  const pageHideFlushedRef = useRef(false);
  const active = options?.active !== false;

  /** Move the stash to the slot that matches the current draft identity. */
  const syncStorageKey = useCallback(
    (next: DraftPayload) => {
      if (!prefix) return;
      const nextKey = draftStorageKey(prefix, next, composerId);
      if (nextKey !== storageKeyRef.current) {
        removeStoredDraft(storageKeyRef.current);
        storageKeyRef.current = nextKey;
      }
      if (legacyKeyRef.current && legacyKeyRef.current !== nextKey) {
        removeStoredDraft(legacyKeyRef.current);
        legacyKeyRef.current = null;
      }
    },
    [composerId, prefix],
  );

  const saveToServer = useCallback(
    async (currentDraft: DraftPayload): Promise<boolean> => {
      // Only save if there is content to save
      if (!hasDraftContent(currentDraft)) {
        dirtyRef.current = false;
        setIsDirty(false);
        return true;
      }
      const editVersion = editVersionRef.current;

      // R3: external source accounts have no server-side draft. The stash
      // write in `updateDraft` is already durable, so this is a complete save:
      // no request, no failure state, nothing left pending.
      if (serverDraftDisabledRef.current) {
        writeStoredDraft(storageKeyRef.current, currentDraft);
        if (editVersionRef.current === editVersion) {
          dirtyRef.current = false;
          setIsDirty(false);
        }
        return true;
      }

      setIsSaving(true);
      // A new attempt supersedes the previous failure indication; there is
      // deliberately no silent automatic retry loop — explicit retry and the
      // post-restore attempt are the recovery paths.
      setLastSaveFailed(false);
      setSaveErrorCode(null);
      try {
        // 1. Local durable backup (localStorage, survives refresh+restart)
        writeStoredDraft(storageKeyRef.current, currentDraft);

        // 2. Server IMAP APPEND
        const res = await saveDraft({
          from: currentDraft.from || defaultFrom || undefined,
          to: currentDraft.to,
          cc: currentDraft.cc,
          bcc: currentDraft.bcc,
          subject: currentDraft.subject,
          text: currentDraft.text,
          html: currentDraft.html,
          attachments: currentDraft.attachments,
          in_reply_to: currentDraft.in_reply_to,
          reply_source: currentDraft.reply_source,
          uid: currentDraft.uid,
          uid_validity: currentDraft.uid_validity,
        });

        if (res.saved) {
          const saved = {
            ...draftRef.current,
            from: draftRef.current.from || defaultFrom || undefined,
            folder_enc: res.name_enc || currentDraft.folder_enc,
            uid: res.uid,
            uid_validity: res.uid_validity,
          };
          draftRef.current = saved;
          setDraftState(saved);
          syncStorageKey(saved);
          writeStoredDraft(storageKeyRef.current, saved);
          // A save that covered every edit clears the dirty flag; edits that
          // landed during the flight keep it set for the next save.
          if (editVersionRef.current === editVersion) {
            dirtyRef.current = false;
            setIsDirty(false);
          }
          // REVIEW-UIUX-014 (QA pr164 single point): same-source h23 clock
          // as the list/reading panes — never the locale-default 12h form.
          setLastSavedAt(
            new Intl.DateTimeFormat(undefined, {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
              hour12: false,
              hourCycle: "h23",
            }).format(new Date()),
          );
          onDraftSaved?.();
          return true;
        }
        // The server answered without confirming the save: the draft exists
        // locally only, and the UI must not present it as saved.
        setLastSaveFailed(true);
        return false;
      } catch (error) {
        if (error instanceof ApiRequestError) {
          setSaveErrorCode(error.code);
        }
        // Surface the failure instead of failing silently; the local
        // durable backup keeps the current input and attachments intact.
        setLastSaveFailed(true);
        return false;
      } finally {
        setIsSaving(false);
      }
    },
    [defaultFrom, onDraftSaved, syncStorageKey],
  );

  const saveLatest = useCallback(async (): Promise<boolean> => {
    if (inFlight.current) await inFlight.current;
    if (discarding.current) return false;
    if (inFlight.current) return inFlight.current;
    const attempt = saveToServer(draftRef.current);
    inFlight.current = attempt;
    try {
      return await attempt;
    } finally {
      if (inFlight.current === attempt) inFlight.current = null;
    }
  }, [saveToServer]);

  const cancelDebounce = useCallback(() => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = null;
  }, []);

  const updateDraft = useCallback(
    (updates: Partial<DraftPayload>) => {
      if (discarding.current) return;
      setDiscardError(null);
      const next = { ...draftRef.current, ...updates };
      draftRef.current = next;
      setDraftState(next);
      editVersionRef.current += 1;
      dirtyRef.current = true;
      setIsDirty(true);
      syncStorageKey(next);
      writeStoredDraft(storageKeyRef.current, next);
      cancelDebounce();
      if (serverDraftDisabledRef.current) {
        // Local-only draft: the stash write above is the whole save, so there
        // is no server round-trip to debounce (R3).
        dirtyRef.current = false;
        setIsDirty(false);
        return;
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        void saveLatest();
      }, DRAFT_SAVE_DEBOUNCE_MS);
    },
    [cancelDebounce, saveLatest, syncStorageKey],
  );

  const retrySave = useCallback((): Promise<boolean> => {
    cancelDebounce();
    return saveLatest();
  }, [cancelDebounce, saveLatest]);

  const flushPending = useCallback(() => {
    if (debounceTimerRef.current) return retrySave();
    if (inFlight.current) return inFlight.current;
    if (dirtyRef.current && hasDraftContent(draftRef.current)) {
      return retrySave();
    }
    return null;
  }, [retrySave]);

  /**
   * Q4 zero-loss last chance: `pagehide` runs when the document is going away
   * (tab close, navigation, mobile background kill), too late for a normal
   * retryable `saveDraft`. One `keepalive` PUT is attempted when all of these
   * hold: content exists, edits are pending, no save is in flight (a second
   * PUT would race into a duplicate draft), the payload fits the browser's
   * keepalive body cap, and this is not a local-only external-account draft.
   * Returns true when the request was dispatched.
   */
  const flushOnPageHide = useCallback((): boolean => {
    if (pageHideFlushedRef.current) return false;
    if (serverDraftDisabledRef.current) return false;
    const current = draftRef.current;
    if (!hasDraftContent(current)) return false;
    if (!dirtyRef.current || inFlight.current) return false;
    const serialized = serializeDraftForKeepalive({
      from: current.from || defaultFrom || undefined,
      to: current.to,
      cc: current.cc,
      bcc: current.bcc,
      subject: current.subject,
      text: current.text,
      html: current.html,
      attachments: current.attachments,
      in_reply_to: current.in_reply_to,
      reply_source: current.reply_source,
      // Reusing the saved identity updates that draft instead of appending a
      // second copy (the response cannot be read while the page unloads).
      uid: current.uid,
      uid_validity: current.uid_validity,
    });
    // Oversized payloads (attachments are base64) cannot ride a keepalive
    // request; the beforeunload prompt and the stash remain the safety net.
    if (!serialized) return false;
    if (!flushDraftOnPageHide(serialized, crypto.randomUUID())) return false;
    pageHideFlushedRef.current = true;
    return true;
  }, [defaultFrom]);

  // Page lifecycle: a hidden page is still alive, so the ordinary (retryable,
  // error-surfacing) save path runs; `pagehide` is the last chance and falls
  // back to the keepalive PUT. `pageshow` re-arms the guard after a bfcache
  // restore. beforeunload stays as the user-facing warning (see the dock).
  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") void flushPending();
    };
    const onPageHide = () => {
      flushOnPageHide();
    };
    const onPageShow = () => {
      pageHideFlushedRef.current = false;
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [active, flushOnPageHide, flushPending]);

  // Popout/send: always persist the latest ref, then save once more so
  // keystrokes that landed during the first flight are not left local-only.
  const flushLatest = useCallback(async (): Promise<boolean> => {
    cancelDebounce();
    if (!(await saveLatest())) return false;
    return saveLatest();
  }, [cancelDebounce, saveLatest]);

  const clearDraft = useCallback(() => {
    cancelDebounce();
    removeStoredDraft(storageKeyRef.current);
    removeStoredDraft(legacyKeyRef.current);
    legacyKeyRef.current = null;
    draftRef.current = EMPTY_DRAFT;
    setDraftState(EMPTY_DRAFT);
    editVersionRef.current += 1;
    dirtyRef.current = false;
    setIsDirty(false);
    setLastSavedAt(null);
    setLastSaveFailed(false);
    setSaveErrorCode(null);
  }, [cancelDebounce]);

  const discardDraft = useCallback(async (): Promise<boolean> => {
    if (discarding.current) return false;
    discarding.current = true;
    setDiscardError(null);
    cancelDebounce();
    try {
      if (inFlight.current) await inFlight.current;
      const { uid, uid_validity: validity } = draftRef.current;
      if (
        // R3: a local-only external-account draft has no server copy, so
        // discarding it must never move anything in the Drafts folder.
        !serverDraftDisabledRef.current &&
        uid &&
        (!validity ||
          !trashSavedDraft ||
          !(await trashSavedDraft(uid, validity)))
      ) {
        setDiscardError("page.webmail.draft_trash_failed");
        return false;
      }
      clearDraft();
      return true;
    } catch (error) {
      setDiscardError(
        error instanceof ApiRequestError
          ? `error.${error.code}`
          : "page.webmail.draft_trash_failed",
      );
      return false;
    } finally {
      discarding.current = false;
    }
  }, [cancelDebounce, clearDraft, trashSavedDraft]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  return {
    draft,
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
    flushOnPageHide,
    flushLatest,
    /** True while this composer keeps its draft in the browser only (R3). */
    localOnly: serverDraftDisabled,
    savedForSend: async () => {
      if (!(await flushLatest())) throw new Error("Draft save failed");
      const saved = draftRef.current;
      if (!saved.uid || !saved.uid_validity)
        throw new Error("Draft identity unavailable");
      return {
        uid: saved.uid,
        uid_validity: saved.uid_validity,
        folder_enc: saved.folder_enc,
      };
    },
    restoredFromStash,
  };
}
