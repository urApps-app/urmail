import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { wsBtnSecondarySm } from "@/features/workspace/components/vellum";
import { ConnectedComposeDock } from "./components/connected-compose-dock";
import {
  getMessage,
  type MailboxAISource,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";
import { loadOutgoingAttachments } from "./popout-draft";
import { closeMailPopout } from "./popout-window";
import {
  isWorkspacePopoutWindowMode,
  splitComposeAddresses,
} from "./popout-url";

interface PopoutDraft {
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
  folderEnc?: string;
  inReplyTo?: string;
  aiSource?: MailboxAISource;
}

function newComposerId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function MailPopoutCompose() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const folder = params.get("folder")?.trim() ?? "";
  const uid = Number(params.get("uid"));
  const uidValidity = Number(params.get("uid_validity")) || undefined;
  const hasDraft = Boolean(folder) && Number.isSafeInteger(uid) && uid > 0;
  const windowMode = isWorkspacePopoutWindowMode(location.search);
  // One popout composer keeps its own local draft slot (review F13): it must
  // never restore or overwrite the workbench draft for the same mailbox.
  const composerIdRef = useRef<string>(newComposerId());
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
          // Review F3: a restored draft keeps the identity it was saved with;
          // losing it silently switched the From address on resume.
          from: detail.from?.[0]?.email || undefined,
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
          aiSource: detail.reply_source,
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

  // Sending and closing both return to where the composer came from (Q3 A):
  // window mode closes the tab, in-app pops history instead of resetting to Mail.
  const close = () => closeMailPopout(navigate, { windowMode });

  // Window mode fills the tab (no shell chrome); in-app keeps the shell and
  // must stay height-constrained inside it (review N4 / decision Q3 A).
  const rootClass = windowMode ? "h-dvh" : "h-full min-h-0";

  if (hasDraft && phase === "loading") {
    return (
      <div
        data-testid="mail-popout-compose"
        data-um-workspace=""
        data-window-mode={windowMode ? "true" : "false"}
        className={`flex ${rootClass} items-center justify-center bg-[var(--um-surface)] text-sm text-[var(--um-ink-secondary)]`}
      >
        {t("state.loading")}
      </div>
    );
  }

  if (hasDraft && (phase === "error" || !draft)) {
    return (
      <div
        data-testid="mail-popout-compose-error"
        data-um-workspace=""
        data-window-mode={windowMode ? "true" : "false"}
        role="alert"
        className={`flex ${rootClass} flex-col items-center justify-center gap-3 bg-[var(--um-surface)] px-6 text-center text-sm text-[var(--um-ink)]`}
      >
        <p>{t("page.webmail.compose_draft_restore_failed")}</p>
        <button
          type="button"
          data-testid="mail-popout-compose-retry"
          className={wsBtnSecondarySm}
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
    <div
      data-testid="mail-popout-compose"
      data-um-workspace=""
      data-window-mode={windowMode ? "true" : "false"}
      className={rootClass}
    >
      <ConnectedComposeDock
        isOpen
        presentation={windowMode ? "popout" : "page"}
        composerId={composerIdRef.current}
        onClose={close}
        initialFrom={ready.from}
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
        aiSource={ready.aiSource}
      />
    </div>
  );
}
