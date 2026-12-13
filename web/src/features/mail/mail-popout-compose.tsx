import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { WebmailComposeDock } from "./components/webmail-compose-dock";
import {
  getMessage,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";
import { loadOutgoingAttachments } from "./popout-draft";
import { splitComposeAddresses } from "./popout-url";

interface PopoutDraft {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  text: string;
  attachments: OutgoingAttachment[];
  uid?: number;
  uidValidity?: number;
  folderEnc?: string;
  inReplyTo?: string;
}

export function MailPopoutCompose() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const folder = params.get("folder")?.trim() ?? "";
  const uid = Number(params.get("uid"));
  const uidValidity = Number(params.get("uid_validity")) || undefined;
  const hasDraft = Boolean(folder) && Number.isSafeInteger(uid) && uid > 0;
  const startup: PopoutDraft = {
    to: splitComposeAddresses(params.get("to")),
    cc: splitComposeAddresses(params.get("cc")),
    bcc: splitComposeAddresses(params.get("bcc")),
    subject: params.get("subject") ?? "",
    html: "",
    text: "",
    attachments: [],
  };

  const [phase, setPhase] = useState<"loading" | "ready" | "error">(
    hasDraft ? "loading" : "ready",
  );
  const [draft, setDraft] = useState<PopoutDraft | null>(
    hasDraft ? null : startup,
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!hasDraft) return;
    let active = true;
    setPhase("loading");
    setDraft(null);
    void (async () => {
      try {
        const detail = await getMessage(folder, uid, {
          uidValidity,
          loadImages: "auto",
        });
        if (!active) return;
        if (detail.uid !== uid) throw new Error("MESSAGE_NOT_FOUND");
        if (
          uidValidity &&
          detail.uid_validity &&
          detail.uid_validity !== uidValidity
        ) {
          throw new Error("DRAFT_CHANGED");
        }
        const attachments = await loadOutgoingAttachments(folder, uid, detail);
        if (!active) return;
        setDraft({
          to: (detail.to ?? []).map((item) => item.email).filter(Boolean),
          cc: (detail.cc ?? []).map((item) => item.email).filter(Boolean),
          bcc: (detail.bcc ?? []).map((item) => item.email).filter(Boolean),
          subject: detail.subject ?? "",
          html: detail.html ?? "",
          text: detail.text ?? "",
          attachments,
          uid: detail.uid,
          uidValidity: detail.uid_validity ?? uidValidity,
          folderEnc: detail.folder_enc || folder,
          inReplyTo: detail.in_reply_to,
        });
        setPhase("ready");
      } catch {
        if (!active) return;
        setDraft(null);
        setPhase("error");
      }
    })();
    return () => {
      active = false;
    };
  }, [attempt, folder, hasDraft, uid, uidValidity]);

  const close = () => {
    // Prefer closing the tab. `noopener` clears `window.opener`, so do not
    // gate on it — fall back to the workspace mail route if still open.
    window.close();
    window.setTimeout(() => {
      if (!window.closed) navigate("/workspace/mail");
    }, 0);
  };

  if (hasDraft && phase === "loading") {
    return (
      <div
        data-testid="mail-popout-compose"
        className="flex h-dvh items-center justify-center text-sm text-muted-foreground"
      >
        {t("state.loading")}
      </div>
    );
  }

  if (hasDraft && (phase === "error" || !draft)) {
    return (
      <div
        data-testid="mail-popout-compose-error"
        role="alert"
        className="flex h-dvh flex-col items-center justify-center gap-3 px-6 text-center text-sm"
      >
        <p>{t("page.webmail.compose_draft_restore_failed")}</p>
        <button
          type="button"
          data-testid="mail-popout-compose-retry"
          className="underline"
          onClick={() => setAttempt((n) => n + 1)}
        >
          {t("action.retry")}
        </button>
      </div>
    );
  }

  const ready = hasDraft ? draft : startup;
  if (!ready) return null;
  return (
    <div data-testid="mail-popout-compose" className="h-dvh">
      <WebmailComposeDock
        isOpen
        presentation="popout"
        onClose={close}
        initialTo={ready.to}
        initialCc={ready.cc}
        initialBcc={ready.bcc}
        initialSubject={ready.subject}
        initialHtml={ready.html}
        initialText={ready.text}
        initialAttachments={ready.attachments}
        initialUid={ready.uid}
        initialUidValidity={ready.uidValidity}
        draftFolderEnc={ready.folderEnc}
        inReplyTo={ready.inReplyTo}
      />
    </div>
  );
}
