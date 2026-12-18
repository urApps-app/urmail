// web/src/features/mail/hooks/use-debounced-draft.ts
import { useState, useEffect, useRef, useCallback } from "react";
import { observeDraft } from "../lib/draft-events";
import { loadOutgoingAttachments } from "../popout-draft";
import { recipientFields } from "../lib/recipient-address";
import { ApiRequestError } from "@/lib/api/client";
import {
  flushDraftOnPageHide,
  getExpiredMailboxSession,
  getMailboxAddress,
  getMessage,
  saveDraft,
  serializeDraftForKeepalive,
  type DraftSaveBody,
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
  if (composerId && !composerId.startsWith("main-"))
    return `${prefix}:new:${composerId}`;
  if (draft.uid != null) {
    if (composerId)
      return `${prefix}:draft:${draft.uid}:${draft.uid_validity}:${composerId}`;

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
      const sync = readStoredDraft(key)?._sync;
      if (
        sync &&
        (sync.conflict || sync.pending || sync.version > sync.confirmed)
      )
        continue;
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

type DraftAttempt = { key: string; version: number; body: DraftSaveBody };
type StoredDraft = DraftPayload & {
  _sync?: {
    version: number;
    confirmed: number;
    pending?: DraftAttempt;
    conflict?: string;
  };
};
function readStoredDraft(key: string | null): StoredDraft | null {
  if (!key) return null;
  try {
    const stored = localStorage.getItem(key);
    return stored ? (JSON.parse(stored) as DraftPayload) : null;
  } catch {
    return null;
  }
}

// Other windows can still own these slots. Offer an explicit detached copy
// only, never adopt their pending request key or remove their local edits.
function listLocalBranches(prefix: string) {
  const branches: { key: string; preview: string }[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (
        !key ||
        !(
          key.startsWith(prefix + ":new:") || key.startsWith(prefix + ":draft:")
        )
      )
        continue;
      const item = readStoredDraft(key);
      if (!item || !Array.isArray(item.to) || !hasDraftContent(item)) continue;
      const sync = item._sync;
      if (
        sync &&
        !sync.pending &&
        !sync.conflict &&
        sync.version <= sync.confirmed
      )
        continue;
      branches.push({
        key,
        preview: [
          item.subject,
          item.to.join(", "),
          item.text,
          item.attachments?.map((a) => a.filename).join(", "),
        ]
          .filter(Boolean)
          .join(" · ")
          .slice(0, 180),
      });
    }
  } catch {
    // A blocked storage area must not prevent composing.
  }
  return branches;
}

export function recoverComposerBranch(composerId: string) {
  const address = getExpiredMailboxSession()?.address || getMailboxAddress();
  if (!address) return null;
  const local = readStoredDraft(
    draftStorageKey(mailboxPrefix(address), {}, composerId),
  );
  return local &&
    local._sync &&
    (local._sync.pending ||
      local._sync.conflict ||
      local._sync.version > local._sync.confirmed)
    ? local
    : null;
}

function writeStoredDraft(key: string | null, draft: StoredDraft): boolean {
  if (!key) return false;
  try {
    localStorage.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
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
  onVersion?: (ref: {
    uid: number;
    uid_validity: number;
    folder_enc: string;
  }) => void;
  /**
   * R3 short-term strategy: an external source account is not a mailbox
   * identity (`source:<plugin>:<source>:<account>:` is not a valid From), so
   * the drafts endpoint rejects it and the composer must not autosave to the
   * server at all. When disabled the hook writes to the local stash and reports `localOnly`.
   *
   * The callback form lets the hook decide from its own current From — it
   * knows the restored draft before the caller can, so the very first
   * post-restore save attempt is already local-only.
   */
  serverDraftDisabled?: boolean | ((from: string | undefined) => boolean);
  /** The composer is open; page-lifecycle flushes stay inert while closed. */
  active?: boolean;
  submissionActive?: boolean;
}

type InitialStash = {
  draft: StoredDraft | null;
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
  if (!composerId || composerId.startsWith("main-")) {
    if (composerId)
      candidates.push({
        key: draftStorageKey(prefix, initialDraft ?? {}),
        legacy: true,
      });
    candidates.push({ key: prefix, legacy: true });
  }
  for (const candidate of candidates) {
    const stored = readStoredDraft(candidate.key);
    if (
      stored &&
      hasDraftContent(stored) &&
      initialDraft?.uid === stored.uid &&
      initialDraft?.uid_validity === stored.uid_validity &&
      (!initialDraft?.folder_enc ||
        !stored.folder_enc ||
        initialDraft.folder_enc === stored.folder_enc)
    ) {
      return { draft: stored, key: candidate.key, legacy: candidate.legacy };
    }
  }
  return { draft: null, key: writeKey, legacy: false };
}

export function useDebouncedDraft(
  initialDraft?: Partial<DraftPayload>,
  defaultFrom?: string,
  trashSavedDraft?: (
    uid: number,
    validity: number,
    folder?: string,
  ) => Promise<boolean>,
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
  const local = initialStash.draft;
  const independent = Boolean(composerId && !composerId.startsWith("main-"));
  const restoreOwn = Boolean(
    local &&
    (independent || !initialDraft || local._sync?.conflict) &&
    (!local._sync ||
      local._sync.pending ||
      local._sync.conflict ||
      local._sync.version > local._sync.confirmed),
  );
  const conflictRef = useRef(local?._sync?.conflict);
  const [conflict, setConflict] = useState(conflictRef.current);
  const [loadingLatest, setLoadingLatest] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [latestSummary, setLatestSummary] = useState<string>();
  const [sourceUnavailable, setSourceUnavailable] = useState(false);
  const [checkRevision, setCheckRevision] = useState(0);
  const [cleanupPending, setCleanupPending] = useState(false);
  const onVersion = useRef(options?.onVersion);
  onVersion.current = options?.onVersion;
  const [recovery, setRecovery] = useState<DraftPayload | null>(() => {
    if (!initialDraft?.uid || !local || restoreOwn || local._sync?.conflict)
      return null;
    const { _sync, ...copy } = local;
    if (_sync && _sync.version <= _sync.confirmed && !_sync.pending)
      return null;
    if (
      !_sync &&
      (Object.keys(copy) as (keyof DraftPayload)[]).every(
        (key) =>
          JSON.stringify(copy[key]) ===
          JSON.stringify(initialDraft[key] ?? EMPTY_DRAFT[key]),
      )
    )
      return null;
    return copy;
  });
  const storageKeyRef = useRef<string | null>(initialStash.key);
  const legacyKeyRef = useRef<string | null>(
    initialStash.legacy ? initialStash.key : null,
  );
  // A composer opened with explicit startup data (a saved draft being resumed)
  // is already backed by the server; only a stash-restored one is unsaved.
  const restoredFromStashRef = useRef(restoreOwn);
  const [draft, setDraftState] = useState<DraftPayload>(() => {
    if (initialDraft && !restoreOwn) {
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
      const copy = { ...EMPTY_DRAFT, ...stored };
      delete copy._sync;
      return copy;
    }
    return { ...EMPTY_DRAFT };
  });
  /** True when this composer mounted from the local stash, not fresh input. */
  const restoredFromStash = restoredFromStashRef.current;

  const [branches] = useState(() =>
    composerId?.startsWith("main-") &&
    prefix &&
    !draft.uid &&
    !hasDraftContent(draft)
      ? listLocalBranches(prefix)
      : [],
  );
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
  // Expanding an inline reply transfers content without an IMAP identity.
  // Closing it must flush the transfer even before the next keystroke.
  const needsInitialSave =
    restoredFromStash ||
    Boolean(
      initialDraft &&
      !draft.uid &&
      (draft.in_reply_to ||
        draft.subject ||
        draft.text ||
        draft.html ||
        draft.attachments?.length),
    );
  const [isDirty, setIsDirty] = useState(needsInitialSave);
  /** Mirror of `isDirty` for callbacks that must not depend on a render. */
  const dirtyRef = useRef(needsInitialSave);
  const editVersionRef = useRef(
    local?._sync?.version ?? (needsInitialSave ? 1 : 0),
  );
  const confirmed = useRef(local?._sync?.confirmed ?? 0);
  const pending = useRef<DraftAttempt | undefined>(
    restoreOwn ? local?._sync?.pending : undefined,
  );
  const generation = useRef(0);

  const owner = useRef(mailbox);
  const sameOwner = useCallback(
    () =>
      owner.current ===
      (
        getExpiredMailboxSession()?.address || getMailboxAddress()
      )?.toLowerCase(),
    [],
  );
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
      if (!prefix || !sameOwner()) return false;
      const nextKey = draftStorageKey(prefix, next, composerId);
      const ok = writeStoredDraft(nextKey, {
        ...next,
        _sync: {
          version: editVersionRef.current,
          confirmed: confirmed.current,
          pending: pending.current,
          conflict: conflictRef.current,
        },
      });

      if (!ok) return false;
      if (nextKey !== storageKeyRef.current) {
        removeStoredDraft(storageKeyRef.current);
        storageKeyRef.current = nextKey;
      }
      if (legacyKeyRef.current && legacyKeyRef.current !== nextKey) {
        removeStoredDraft(legacyKeyRef.current);
        legacyKeyRef.current = null;
      }
      return true;
    },
    [composerId, prefix, sameOwner],
  );

  const freezeConflict = useCallback(
    (cause: unknown) => {
      if (
        !(cause instanceof ApiRequestError) ||
        !sameOwner() ||
        !draftRef.current.uid
      )
        return false;
      if (
        ![
          "DRAFT_CHANGED",
          "AI_SOURCE_CHANGED",
          "MESSAGE_NOT_FOUND",
          "DRAFT_SEND_LOCKED",
        ].includes(cause.code)
      )
        return false;
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
      pending.current = undefined;
      conflictRef.current = cause.code;
      setConflict(cause.code);
      setLastSaveFailed(true);
      setSaveErrorCode(cause.code);
      syncStorageKey(draftRef.current);
      return true;
    },
    [sameOwner, syncStorageKey],
  );

  const { uid, uid_validity: validity, folder_enc: folder } = draft;
  const engaged = options?.submissionActive;
  useEffect(() => {
    if (
      !active ||
      !uid ||
      !validity ||
      !folder ||
      engaged ||
      serverDraftDisabled ||
      recovery
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    if (conflict) {
      setLatestSummary(undefined);
      void getMessage(folder, uid, {
        uidValidity: validity,
        verify: "draft",
        latest: true,
        signal,
      })
        .then((remote) => {
          if (
            signal.aborted ||
            !sameOwner() ||
            remote.uid_validity !== validity ||
            !remote.uid ||
            (remote.folder_enc && remote.folder_enc !== folder)
          )
            return;
          setLatestSummary(
            [
              remote.subject,
              [
                ...(remote.to ?? []),
                ...(remote.cc ?? []),
                ...(remote.bcc ?? []),
              ]
                .map((x) => x.email)
                .join(", "),
              remote.text?.slice(0, 240),
              remote.attachments?.map((x) => x.filename).join(", "),
            ]
              .filter(Boolean)
              .join("\n"),
          );
        })
        .catch(() => {});
      return () => controller.abort();
    }
    const recheck = () => {
      if (
        dirtyRef.current ||
        pending.current ||
        inFlight.current ||
        discarding.current ||
        !sameOwner()
      )
        return;
      void getMessage(folder, uid, {
        uidValidity: validity,
        verify: "presence",
        signal,
      })
        .then((ref) => {
          if (!signal.aborted)
            setSourceUnavailable(
              ref.uid !== uid || ref.uid_validity !== validity,
            );
        })
        .catch((error) => {
          if (
            signal.aborted ||
            dirtyRef.current ||
            pending.current ||
            inFlight.current ||
            discarding.current
          )
            return;
          if (!freezeConflict(error)) setSourceUnavailable(true);
        });
    };
    const unsubscribe = observeDraft(folder, uid, validity, recheck);
    if (checkRevision) recheck();
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [
    active,
    uid,
    validity,
    folder,
    engaged,
    conflict,
    sameOwner,
    freezeConflict,
    recovery,
    serverDraftDisabled,
    checkRevision,
  ]);
  const saveToServer = useCallback(
    async (currentDraft: DraftPayload): Promise<boolean> => {
      if (recovery || conflictRef.current || !sameOwner()) return false;
      const epoch = generation.current;
      // Only save if there is content to save
      if (
        !hasDraftContent(currentDraft) &&
        !pending.current &&
        !currentDraft.uid
      ) {
        dirtyRef.current = false;
        setIsDirty(false);
        return true;
      }
      const editVersion = editVersionRef.current;

      // The external stash is the only copy. Never report a failed write as saved.
      if (serverDraftDisabledRef.current) {
        const ok = syncStorageKey(currentDraft);
        setLastSaveFailed(!ok);
        setSaveErrorCode(ok ? null : "DRAFT_STORAGE_FAILURE");
        if (!ok) return false;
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
        const fields = recipientFields(currentDraft);
        if (!fields) {
          setLastSaveFailed(true);
          setSaveErrorCode("INVALID_RECIPIENT");
          return false;
        }
        // Replay exactly the request whose APPEND receipt may have been lost.
        // New edits follow against its replacement UID, never the old one.
        const attempt = pending.current ?? {
          key: crypto.randomUUID(),
          version: editVersion,
          body: {
            from: currentDraft.from || defaultFrom || undefined,
            ...fields,
            subject: currentDraft.subject,
            text: currentDraft.text,
            html: currentDraft.html,
            attachments: currentDraft.attachments,
            in_reply_to: currentDraft.in_reply_to,
            reply_source: currentDraft.reply_source,
            uid: currentDraft.uid,
            folder_enc: currentDraft.uid ? currentDraft.folder_enc : undefined,
            uid_validity: currentDraft.uid_validity,
          },
        };
        pending.current = attempt;
        syncStorageKey(currentDraft);
        const res = await saveDraft(attempt.body, attempt.key);
        if (epoch !== generation.current || !sameOwner()) return false;
        if (res.saved) {
          pending.current = undefined;
          confirmed.current = attempt.version;
          const saved = {
            ...draftRef.current,
            from: draftRef.current.from || defaultFrom || undefined,
            folder_enc: res.name_enc || currentDraft.folder_enc,
            uid: res.uid,
            uid_validity: res.uid_validity,
          };
          draftRef.current = saved;
          setDraftState(saved);
          setCleanupPending(Boolean(res.cleanup_pending));
          setSourceUnavailable(false);
          const durable = syncStorageKey(saved);
          if (saved.folder_enc)
            onVersion.current?.({ ...saved, folder_enc: saved.folder_enc });
          if (!durable && editVersionRef.current !== attempt.version) {
            setLastSaveFailed(true);
            setSaveErrorCode("DRAFT_STORAGE_FAILURE");
          }
          if (
            independent &&
            durable &&
            editVersionRef.current === attempt.version
          )
            removeStoredDraft(storageKeyRef.current);

          // A save that covered every edit clears the dirty flag; edits that
          // landed during the flight keep it set for the next save.
          if (editVersionRef.current === attempt.version) {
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
        if (epoch !== generation.current || !sameOwner()) return false;
        if (error instanceof ApiRequestError) {
          if (freezeConflict(error)) return false;
          if (
            error.status >= 400 &&
            error.status < 500 &&
            error.status !== 408 &&
            error.status !== 409
          ) {
            pending.current = undefined;
            syncStorageKey(draftRef.current);
          }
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
    [
      defaultFrom,
      onDraftSaved,
      syncStorageKey,
      recovery,
      sameOwner,
      independent,
      freezeConflict,
    ],
  );

  const saveLatest = useCallback(async (): Promise<boolean> => {
    if (inFlight.current) await inFlight.current;
    if (discarding.current) return false;
    if (inFlight.current) return inFlight.current;
    const attempt = (async () => {
      const replay =
        pending.current && pending.current.version !== editVersionRef.current;
      if (!(await saveToServer(draftRef.current))) return false;
      return replay && dirtyRef.current ? saveToServer(draftRef.current) : true;
    })();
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
      if (discarding.current || recovery || conflictRef.current || !sameOwner())
        return;
      setDiscardError(null);
      const next = { ...draftRef.current, ...updates };
      const disabled =
        typeof serverDraftDisabledOption === "function"
          ? serverDraftDisabledOption(next.from || defaultFrom || undefined)
          : serverDraftDisabledOption === true;
      const switching =
        disabled !== serverDraftDisabledRef.current ||
        (disabled && (next.uid != null || next.from !== draftRef.current.from));
      if (switching) {
        delete next.uid;
        delete next.uid_validity;
        delete next.folder_enc;
        generation.current++;
        pending.current = undefined;
        setLastSavedAt(null);
      }
      serverDraftDisabledRef.current = disabled;
      draftRef.current = next;
      setDraftState(next);
      editVersionRef.current += 1;
      dirtyRef.current = true;
      setIsDirty(true);
      const durable = syncStorageKey(next);
      cancelDebounce();
      setLastSaveFailed(!durable);
      setSaveErrorCode(durable ? null : "DRAFT_STORAGE_FAILURE");
      if (disabled) {
        dirtyRef.current = !durable;
        setIsDirty(!durable);
        return;
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        void saveLatest();
      }, DRAFT_SAVE_DEBOUNCE_MS);
    },
    [
      cancelDebounce,
      saveLatest,
      syncStorageKey,
      recovery,
      defaultFrom,
      serverDraftDisabledOption,
      sameOwner,
    ],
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
    if (
      pageHideFlushedRef.current ||
      conflictRef.current ||
      recovery ||
      !sameOwner() ||
      pending.current
    )
      return false;
    if (serverDraftDisabledRef.current) return false;
    const current = draftRef.current;
    if (!hasDraftContent(current)) return false;
    if (!dirtyRef.current || inFlight.current) return false;
    const fields = recipientFields(current);
    if (!fields) return false;
    const serialized = serializeDraftForKeepalive({
      from: current.from || defaultFrom || undefined,
      ...fields,
      subject: current.subject,
      text: current.text,
      html: current.html,
      attachments: current.attachments,
      in_reply_to: current.in_reply_to,
      reply_source: current.reply_source,
      // Reusing the saved identity updates that draft instead of appending a
      // second copy (the response cannot be read while the page unloads).
      uid: current.uid,
      folder_enc: current.uid ? current.folder_enc : undefined,
      uid_validity: current.uid_validity,
    });
    // Oversized payloads (attachments are base64) cannot ride a keepalive
    // request; the beforeunload prompt and the stash remain the safety net.
    if (!serialized) return false;
    const key = crypto.randomUUID();
    pending.current = {
      key,
      version: editVersionRef.current,
      body: JSON.parse(serialized),
    };
    if (!syncStorageKey(current) || !flushDraftOnPageHide(serialized, key)) {
      pending.current = undefined;
      return false;
    }
    pageHideFlushedRef.current = true;
    return true;
  }, [defaultFrom, sameOwner, recovery, syncStorageKey]);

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
      if (pageHideFlushedRef.current && pending.current) void flushPending();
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

  // Flush only unsaved edits, including input that landed during an APPEND.
  const flushLatest = useCallback(async (): Promise<boolean> => {
    cancelDebounce();
    if (recovery || conflictRef.current || !sameOwner()) return false;
    if (inFlight.current && !(await inFlight.current)) return false;
    if ((dirtyRef.current || !draftRef.current.uid) && !(await saveLatest()))
      return false;
    return !dirtyRef.current || ((await saveLatest()) && !dirtyRef.current);
  }, [cancelDebounce, saveLatest, recovery, sameOwner]);

  const clearDraft = useCallback(() => {
    cancelDebounce();
    generation.current++;
    pending.current = undefined;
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
    if (discarding.current || conflictRef.current) return false;
    discarding.current = true;
    setDiscardError(null);
    cancelDebounce();
    try {
      if (inFlight.current) await inFlight.current;
      if (conflictRef.current || pending.current) return false;
      const { uid, uid_validity: validity } = draftRef.current;
      if (
        // R3: a local-only external-account draft has no server copy, so
        // discarding it must never move anything in the Drafts folder.
        !serverDraftDisabledRef.current &&
        uid &&
        (!validity ||
          !trashSavedDraft ||
          !(await trashSavedDraft(uid, validity, draftRef.current.folder_enc)))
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

  const resolveConflict = async (fork: boolean) => {
    if (!conflictRef.current || loadingLatest || !sameOwner()) return;
    const local = draftRef.current;
    const epoch = generation.current;
    setLoadFailed(false);
    setLoadingLatest(true);
    try {
      let replacement: DraftPayload;
      if (fork) {
        replacement = {
          ...local,
          uid: undefined,
          uid_validity: undefined,
          folder_enc: undefined,
        };
      } else {
        const { uid, uid_validity: validity, folder_enc: folder } = local;
        if (!uid || !validity || !folder)
          throw new Error("Missing draft identity");
        const detail = await getMessage(folder, uid, {
          uidValidity: validity,
          verify: "draft",
          latest: true,
        });
        if (
          detail.uid_validity !== validity ||
          !detail.uid ||
          (detail.folder_enc && detail.folder_enc !== folder)
        )
          throw new Error("Draft identity changed");
        const attachments = await loadOutgoingAttachments(
          folder,
          detail.uid,
          detail,
        );
        if (epoch !== generation.current || !sameOwner()) return;
        replacement = {
          from: detail.from?.[0]?.email,
          to: (detail.to ?? []).map((x) => x.email),
          cc: (detail.cc ?? []).map((x) => x.email),
          bcc: (detail.bcc ?? []).map((x) => x.email),
          subject: detail.subject ?? "",
          html: detail.html ?? "",
          text: detail.text ?? "",
          attachments,
          uid: detail.uid,
          uid_validity: validity,
          folder_enc: folder,
          in_reply_to: detail.in_reply_to,
          reply_source: detail.reply_source,
        };
      }
      cancelDebounce();
      generation.current++;
      editVersionRef.current++;
      if (!fork) confirmed.current = editVersionRef.current;
      pending.current = undefined;
      conflictRef.current = undefined;
      setConflict(undefined);
      setSourceUnavailable(false);
      draftRef.current = replacement;
      setDraftState(replacement);
      dirtyRef.current = fork;
      setIsDirty(fork);
      setSaveErrorCode(null);
      setLastSaveFailed(false);
      setLastSavedAt(null);
      if (fork) {
        syncStorageKey(replacement);
        onVersion.current?.({ uid: 0, uid_validity: 0, folder_enc: "" });
        await saveLatest();
      } else {
        removeStoredDraft(storageKeyRef.current);
        if (
          replacement.uid &&
          replacement.uid_validity &&
          replacement.folder_enc
        )
          onVersion.current?.({
            uid: replacement.uid,
            uid_validity: replacement.uid_validity,
            folder_enc: replacement.folder_enc,
          });
      }
    } catch {
      setLoadFailed(true);
    } finally {
      setLoadingLatest(false);
    }
  };

  return {
    draft,
    conflict,
    freezeConflict,
    resolveConflict,
    loadingLatest,
    loadFailed,
    cleanupPending,
    sourceUnavailable,
    recheckSource: () => setCheckRevision((value) => value + 1),
    latestSummary,
    recovery,
    localBranches:
      !draft.uid && !hasDraftContent(draft) && sameOwner() ? branches : [],
    copyLocalBranch: (key: string) => {
      if (
        !sameOwner() ||
        !branches.some((b) => b.key === key) ||
        draftRef.current.uid ||
        hasDraftContent(draftRef.current)
      )
        return;
      const item = readStoredDraft(key);
      if (!item || !Array.isArray(item.to)) return;
      const copy = { ...EMPTY_DRAFT, ...item };
      delete copy._sync;
      delete copy.folder_enc;
      delete copy.uid;
      delete copy.uid_validity;
      updateDraft(copy);
    },
    chooseRecovery: (restore: boolean) => {
      if (!recovery || !sameOwner()) return;
      if (restore) {
        pending.current = local?._sync?.pending;
        draftRef.current = recovery;
        setDraftState(recovery);
        dirtyRef.current = true;
        setIsDirty(true);
      } else {
        removeStoredDraft(storageKeyRef.current);
      }
      setRecovery(null);
    },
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
