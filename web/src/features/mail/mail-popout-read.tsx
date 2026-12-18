/**
 * Mail reader shared by the read popout route and the workspace shell
 * overlay (residual R2).
 *
 * `MailPopoutRead` keeps the route behaviour (window mode closes the tab, a
 * reply opens a new compose window on desktop); `MailOverlayRead` renders the
 * same surface with `embedded` and hands the prepared reply draft to the
 * overlay composer instead of navigating.
 */
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { WebmailReadingPane } from "./components/webmail-reading-pane";
import {
  getMessage,
  saveDraft,
  type MessageDetail,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";
import { draftFromMessage } from "@/features/mailbox/mailbox-compose-dialog";
import { chooseMailboxIdentity, loadComposeIdentity } from "./identity";
import { loadOutgoingAttachments } from "./popout-draft";
import {
  isWorkspacePopoutWindowMode,
  popoutComposePath,
  splitComposeAddresses,
} from "./popout-url";
import {
  closeMailPopout,
  navigateMailPopout,
  newMailPopoutComposeTarget,
  openMailPopoutPlaceholder,
  shouldOpenPopout,
} from "./popout-window";
import type { MailComposeDraftRef } from "@/features/workspace/mail-overlay/overlay-service";

const POPOUT_BLOCKED_COMPOSE_DEFAULT =
  "Allow pop-up windows to open the composer in a new window";

export type MailReplyMode = "reply" | "reply-all" | "forward";

/** Why a reply could not be prepared; the surface maps it to a locale key. */
export type MailReplyErrorReason = "attachments" | "draft";

export class MailReplyError extends Error {
  readonly reason: MailReplyErrorReason;

  constructor(reason: MailReplyErrorReason) {
    super(reason);
    this.name = "MailReplyError";
    this.reason = reason;
  }
}

/**
 * Prepare and persist the reply/reply-all/forward draft for a message.
 *
 * Shared by the popout route and the shell overlay so both resolve the From
 * identity the same way (review F3) and keep `in_reply_to`/`reply_source`.
 * Throws `MailReplyError` with the failing step so the caller can show the
 * forward-attachments or draft-save notice.
 */
export async function saveReplyDraft(
  mode: MailReplyMode,
  message: MessageDetail,
  folder: string,
): Promise<MailComposeDraftRef> {
  let attachments: OutgoingAttachment[] | undefined;
  if (
    mode === "forward" &&
    (message.attachments?.length || message.attachments_capped)
  ) {
    try {
      attachments = await loadOutgoingAttachments(
        message.folder_enc || folder,
        message.uid,
        message,
      );
    } catch {
      throw new MailReplyError("attachments");
    }
  }
  const draft = draftFromMessage(mode, message);
  // Review F3: resolve the From identity before saving, otherwise the
  // resumed composer falls back to whatever default the window has.
  const { settings, identities } = await loadComposeIdentity();
  const from = settings
    ? chooseMailboxIdentity(settings, identities, draft) || undefined
    : undefined;
  try {
    const saved = await saveDraft({
      from,
      to: splitComposeAddresses(draft.to),
      cc: splitComposeAddresses(draft.cc),
      bcc: splitComposeAddresses(draft.bcc),
      subject: draft.subject ?? "",
      text: draft.text ?? "",
      html: draft.html,
      attachments,
      in_reply_to: draft.inReplyTo,
      reply_source: draft.aiSource,
    });
    if (!saved.saved || !saved.uid || !saved.name_enc) {
      throw new MailReplyError("draft");
    }
    return {
      folder: saved.name_enc,
      uid: saved.uid,
      uidValidity: saved.uid_validity,
    };
  } catch (error) {
    if (error instanceof MailReplyError) throw error;
    throw new MailReplyError("draft");
  }
}

export interface MailReadSurfaceProps {
  folder: string;
  uid: number;
  uidValidity?: number;
  sourceScope?: string;
  /** A real browser window (`window=1`): the reader fills the tab. */
  windowMode?: boolean;
  /** Overlay: fill the host dialog and never touch history or windows. */
  embedded?: boolean;
  onClose: () => void;
  /**
   * Overlay only: open the prepared draft in the host composer. Returns
   * `false` when nothing handled it (the surface then reports a save error).
   */
  onReplyRequest?: (draft: MailComposeDraftRef) => boolean;
}

export function MailReadSurface({
  folder,
  uid,
  uidValidity,
  sourceScope,
  windowMode = false,
  embedded = false,
  onClose,
  onReplyRequest,
}: MailReadSurfaceProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const valid =
    Boolean(folder) &&
    Number.isSafeInteger(uid) &&
    uid > 0 &&
    uid <= 0xffffffff &&
    Number.isSafeInteger(uidValidity) &&
    !!uidValidity &&
    uidValidity > 0 &&
    uidValidity <= 0xffffffff;

  const [message, setMessage] = useState<MessageDetail | null>(null);
  const [loading, setLoading] = useState(valid);
  const [error, setError] = useState<Error | null>(
    valid ? null : new Error("INVALID_PARAMS"),
  );
  const [replyError, setReplyError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Guards one reply click: a double click must not save two drafts (N5). */
  const replyPendingRef = useRef(false);

  useEffect(() => {
    if (!valid) {
      setMessage(null);
      setLoading(false);
      setError(new Error("INVALID_PARAMS"));
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    setMessage(null);
    const controller = new AbortController();
    getMessage(folder, uid, {
      uidValidity,
      loadImages: "auto",
      verify: "source",
      sourceScope,
      signal: controller.signal,
    })
      .then((msg) => {
        if (!active) return;
        if (
          msg.uid !== uid ||
          msg.uid_validity !== uidValidity ||
          (msg.folder_enc && msg.folder_enc !== folder)
        ) {
          setMessage(null);
          setError(new Error("MESSAGE_NOT_FOUND"));
          return;
        }
        setMessage(msg);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setMessage(null);
        setError(err instanceof Error ? err : new Error("MESSAGE_NOT_FOUND"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [attempt, folder, uid, uidValidity, valid, sourceScope]);

  const openReply = (mode: MailReplyMode) => {
    if (!message) return;
    if (replyPendingRef.current) return;
    replyPendingRef.current = true;
    setReplyError(null);
    const source = message;
    // Decision Q1 A: a reading window replies into a NEW compose window; the
    // reader never turns into a composer. The window is reserved synchronously
    // so the click gesture is still active (review F17/N5). The overlay never
    // opens a window: its composer lives in the shell dialog.
    const openWindow = !embedded && windowMode && shouldOpenPopout();
    let popup: Window | null = null;
    if (openWindow) {
      popup = openMailPopoutPlaceholder(
        newMailPopoutComposeTarget(),
        t("webmail_next.popout_loading", {
          defaultValue: "Opening compose window…",
        }),
      );
      if (!popup) {
        replyPendingRef.current = false;
        setReplyError(
          t("webmail_next.popout_blocked_compose", {
            defaultValue: POPOUT_BLOCKED_COMPOSE_DEFAULT,
          }),
        );
        return;
      }
    }
    void (async () => {
      try {
        const saved = await saveReplyDraft(mode, source, folder);
        const handled = !popup && onReplyRequest?.(saved);
        if (handled) return;
        if (!popup && onReplyRequest) {
          setReplyError(t("webmail_next.draft_save_failed"));
          return;
        }
        const path = popoutComposePath({
          folder: saved.folder,
          uid: saved.uid,
          uidValidity: saved.uidValidity,
          windowMode: openWindow,
        });
        if (popup) {
          if (!navigateMailPopout(popup, path)) {
            popup.close();
            setReplyError(
              t("webmail_next.popout_blocked_compose", {
                defaultValue: POPOUT_BLOCKED_COMPOSE_DEFAULT,
              }),
            );
          }
          return;
        }
        navigate(path);
      } catch (err) {
        popup?.close();
        setReplyError(
          err instanceof MailReplyError && err.reason === "attachments"
            ? t("page.webmail.forward_attachments_failed")
            : t("webmail_next.draft_save_failed"),
        );
      } finally {
        replyPendingRef.current = false;
      }
    })();
  };

  // Window mode fills the tab; in-app and overlay stay constrained inside the
  // shell (review N4 / decision Q3 A).
  const rootClass = !embedded && windowMode ? "h-dvh" : "h-full min-h-0";
  return (
    <div
      data-testid={embedded ? "mail-read-surface" : "mail-popout-read"}
      data-um-workspace=""
      data-window-mode={!embedded && windowMode ? "true" : "false"}
      data-embedded={embedded ? "true" : "false"}
      className={`flex ${rootClass} flex-col bg-[var(--um-surface)] text-[var(--um-ink)]`}
    >
      {!valid && (
        <div role="alert" className="p-4">
          {t("webmail_next.source_reselect")}{" "}
          <button type="button" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      )}
      {replyError ? (
        <p
          role="alert"
          data-testid="mail-popout-reply-error"
          className="shrink-0 border-b border-[var(--um-danger-border)] bg-[var(--um-danger-fill-soft)] px-4 py-2 text-xs text-[var(--um-danger-text)]"
        >
          {replyError}
        </p>
      ) : null}
      {valid && (
        <WebmailReadingPane
          message={message}
          folderEnc={folder}
          isLoading={loading}
          isError={Boolean(error)}
          loadError={error}
          onRetry={() => setAttempt((n) => n + 1)}
          onReply={() => openReply("reply")}
          onReplyAll={() => openReply("reply-all")}
          onForward={() => openReply("forward")}
          // Window mode closes the tab, the in-app route pops history, and the
          // overlay closes its dialog; all three land back where reading began.
          onBack={onClose}
        />
      )}
    </div>
  );
}

/** Route page: reads `/workspace/popout/read?folder=&uid=[&uid_validity=]`. */
export function MailPopoutRead() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const folder = params.get("folder")?.trim() ?? "";
  const uid = Number(params.get("uid"));
  const uidValidity = Number(params.get("uid_validity")) || undefined;
  const windowMode = isWorkspacePopoutWindowMode(location.search);
  return (
    <MailReadSurface
      folder={folder}
      uid={uid}
      uidValidity={uidValidity}
      sourceScope={params.get("source_scope") || undefined}
      windowMode={windowMode}
      // Window mode closes the tab; in-app pops history back to the source.
      onClose={() => closeMailPopout(navigate, { windowMode })}
    />
  );
}
