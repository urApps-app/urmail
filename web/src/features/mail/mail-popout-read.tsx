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

const POPOUT_BLOCKED_COMPOSE_DEFAULT =
  "Allow pop-up windows to open the composer in a new window";

export function MailPopoutRead() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const folder = params.get("folder")?.trim() ?? "";
  const uid = Number(params.get("uid"));
  const uidValidity = Number(params.get("uid_validity")) || undefined;
  const valid = Boolean(folder) && Number.isSafeInteger(uid) && uid > 0;
  const windowMode = isWorkspacePopoutWindowMode(location.search);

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
    getMessage(folder, uid, { uidValidity, loadImages: "auto" })
      .then((msg) => {
        if (!active) return;
        if (msg.uid !== uid) {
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
    };
  }, [attempt, folder, uid, uidValidity, valid]);

  const openReply = (mode: "reply" | "reply-all" | "forward") => {
    if (!message) return;
    if (replyPendingRef.current) return;
    replyPendingRef.current = true;
    setReplyError(null);
    const source = message;
    // Decision Q1 A: replying from a reading window opens a NEW compose
    // window; the reader never turns into a composer. The window is reserved
    // synchronously so the click gesture is still active (review F17/N5).
    const openWindow = windowMode && shouldOpenPopout();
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
        let attachments: OutgoingAttachment[] | undefined;
        if (
          mode === "forward" &&
          (source.attachments?.length || source.attachments_capped)
        ) {
          try {
            attachments = await loadOutgoingAttachments(
              source.folder_enc || folder,
              source.uid,
              source,
            );
          } catch {
            popup?.close();
            setReplyError(t("page.webmail.forward_attachments_failed"));
            return;
          }
        }
        const draft = draftFromMessage(mode, source);
        // Review F3: resolve the From identity before saving, otherwise the
        // resumed composer falls back to whatever default the window has.
        const { settings, identities } = await loadComposeIdentity();
        const from = settings
          ? chooseMailboxIdentity(settings, identities, draft) || undefined
          : undefined;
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
          popup?.close();
          setReplyError(t("webmail_next.draft_save_failed"));
          return;
        }
        const path = popoutComposePath({
          folder: saved.name_enc,
          uid: saved.uid,
          uidValidity: saved.uid_validity,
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
      } catch {
        popup?.close();
        setReplyError(t("webmail_next.draft_save_failed"));
      } finally {
        replyPendingRef.current = false;
      }
    })();
  };

  // Window mode fills the tab; in-app keeps the shell and stays constrained
  // inside it (review N4 / decision Q3 A).
  const rootClass = windowMode ? "h-dvh" : "h-full min-h-0";
  return (
    <div
      data-testid="mail-popout-read"
      data-um-workspace=""
      data-window-mode={windowMode ? "true" : "false"}
      className={`flex ${rootClass} flex-col bg-background`}
    >
      {replyError ? (
        <p
          role="alert"
          data-testid="mail-popout-reply-error"
          className="shrink-0 border-b border-[var(--um-danger-border)] bg-[var(--um-danger-fill-soft)] px-4 py-2 text-xs text-[var(--um-danger-text)]"
        >
          {replyError}
        </p>
      ) : null}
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
        // Window mode closes the tab; in-app pops history back to the source.
        onBack={() => closeMailPopout(navigate, { windowMode })}
      />
    </div>
  );
}
