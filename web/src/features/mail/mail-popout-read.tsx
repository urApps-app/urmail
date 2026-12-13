import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { WebmailReadingPane } from "./components/webmail-reading-pane";
import {
  getMessage,
  saveDraft,
  type MessageDetail,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";
import { draftFromMessage } from "@/features/mailbox/mailbox-compose-dialog";
import { loadOutgoingAttachments } from "./popout-draft";
import { popoutComposePath, splitComposeAddresses } from "./popout-url";

export function MailPopoutRead() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const folder = params.get("folder")?.trim() ?? "";
  const uid = Number(params.get("uid"));
  const uidValidity = Number(params.get("uid_validity")) || undefined;
  const valid = Boolean(folder) && Number.isSafeInteger(uid) && uid > 0;

  const [message, setMessage] = useState<MessageDetail | null>(null);
  const [loading, setLoading] = useState(valid);
  const [error, setError] = useState<Error | null>(
    valid ? null : new Error("INVALID_PARAMS"),
  );
  const [replyError, setReplyError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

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
    setReplyError(null);
    const source = message;
    const draft = draftFromMessage(mode, source);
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
            setReplyError(t("page.webmail.forward_attachments_failed"));
            return;
          }
        }
        const saved = await saveDraft({
          to: splitComposeAddresses(draft.to),
          cc: splitComposeAddresses(draft.cc),
          subject: draft.subject ?? "",
          text: draft.text ?? "",
          html: draft.html,
          attachments,
          in_reply_to: draft.inReplyTo,
          reply_source: draft.aiSource,
        });
        if (!saved.saved || !saved.uid || !saved.name_enc) {
          setReplyError(t("webmail_next.draft_save_failed"));
          return;
        }
        navigate(
          popoutComposePath({
            folder: saved.name_enc,
            uid: saved.uid,
            uidValidity: saved.uid_validity,
          }),
        );
      } catch {
        setReplyError(t("webmail_next.draft_save_failed"));
      }
    })();
  };

  return (
    <div
      data-testid="mail-popout-read"
      data-um-workspace=""
      className="flex h-dvh min-h-0 flex-col bg-background"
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
        onBack={() => {
          // Prefer closing the tab. `noopener` clears `window.opener`, so do
          // not gate on it — fall back to the workspace mail route if still open.
          window.close();
          window.setTimeout(() => {
            if (!window.closed) navigate("/workspace/mail");
          }, 0);
        }}
      />
    </div>
  );
}
