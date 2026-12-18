import { ApiRequestError } from "@/lib/api/client";
import { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { wsBtnSecondarySm } from "@/features/workspace/components/vellum";
import { ConnectedComposeDock } from "./components/connected-compose-dock";
import {
  getMessage,
  listFolders,
  type MailboxAISource,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";
import { recoverComposerBranch } from "./hooks/use-debounced-draft";
import { composerWindow, persistComposerWindow } from "./lib/composer-branch";
import { resolveSpecialFolder } from "./lib/special-folders";
import { loadOutgoingAttachments } from "./popout-draft";
import { closeMailPopout } from "./popout-window";
import {
  isWorkspacePopoutWindowMode,
  popoutComposePath,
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

export function MailPopoutCompose() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const folder = params.get("folder")?.trim() ?? "";
  const uid = Number(params.get("uid"));
  const uidValidity = Number(params.get("uid_validity")) || undefined;
  const hasDraft =
    params.has("folder") || params.has("uid") || params.has("uid_validity");
  const validRef =
    Boolean(folder) &&
    Number.isSafeInteger(uid) &&
    uid > 0 &&
    uid <= 0xffffffff &&
    Number.isSafeInteger(uidValidity) &&
    !!uidValidity &&
    uidValidity > 0 &&
    uidValidity <= 0xffffffff;
  const windowMode = isWorkspacePopoutWindowMode(location.search);
  // One popout composer keeps its own local draft slot (review F13): it must
  // never restore or overwrite the workbench draft for the same mailbox.
  const composerId = `popout-${composerWindow()}-${location.key}`;
  useEffect(() => {
    persistComposerWindow();
  }, [composerId]);
  const [locked, setLocked] = useState(false);
  const [allowCopy, setAllowCopy] = useState(false);
  const [copy, setCopy] = useState(false);
  const [fallback, setFallback] = useState<PopoutDraft | null>(null);
  const versionChanged = (ref: {
    uid: number;
    uid_validity: number;
    folder_enc: string;
  }) => {
    const path = popoutComposePath({
      folder: ref.folder_enc,
      uid: ref.uid,
      uidValidity: ref.uid_validity,
      windowMode,
    });
    if (location.pathname === window.location.pathname)
      history.replaceState(history.state, "", path);
  };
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
    const controller = new AbortController();
    const { signal } = controller;
    setPhase("loading");
    setLocked(false);
    setDraft(null);
    void (async () => {
      try {
        if (!validRef) throw new Error("DRAFT_CHANGED");
        const folders = await listFolders({ signal });
        if (!active) return;
        const resolved = resolveSpecialFolder(
          folders.folders,
          "\\Drafts",
          "Drafts",
        );
        if (!copy && resolved?.name_enc !== folder) {
          setAllowCopy(
            folders.folders.some((item) => item.name_enc === folder),
          );
          throw new Error("DRAFT_CHANGED");
        }
        const detail = await getMessage(folder, uid, {
          verify: copy ? "source" : "draft",
          signal,
          uidValidity,
          loadImages: "auto",
        });
        if (!active) return;
        if (detail.uid !== uid) throw new Error("MESSAGE_NOT_FOUND");
        if (
          (detail.folder_enc && detail.folder_enc !== folder) ||
          detail.uid_validity !== uidValidity
        ) {
          throw new Error("DRAFT_CHANGED");
        }
        const attachments = await loadOutgoingAttachments(folder, uid, detail);
        if (!active) return;
        setDraft({
          // Review F3: a restored draft keeps the identity it was saved with;
          // losing it silently switched the From address on resume.
          from: copy ? undefined : detail.from?.[0]?.email || undefined,
          to: (detail.to ?? []).map((item) => item.email).filter(Boolean),
          cc: (detail.cc ?? []).map((item) => item.email).filter(Boolean),
          bcc: (detail.bcc ?? []).map((item) => item.email).filter(Boolean),
          subject: detail.subject ?? "",
          html: detail.html ?? "",
          text: detail.text ?? "",
          attachments,
          uid: copy ? undefined : detail.uid,
          uidValidity: copy ? undefined : detail.uid_validity,
          folderEnc: copy ? undefined : detail.folder_enc || folder,
          inReplyTo: copy ? undefined : detail.in_reply_to,
          aiSource: copy ? undefined : detail.reply_source,
        });
        setPhase("ready");
      } catch (error) {
        if (!active) return;
        setLocked(
          error instanceof ApiRequestError &&
            error.code === "DRAFT_SEND_LOCKED",
        );
        const local = recoverComposerBranch(composerId);
        if (
          local &&
          validRef &&
          local.uid === uid &&
          local.uid_validity === uidValidity &&
          local.folder_enc === folder
        ) {
          const restore = {
            ...local,
            folderEnc: local.folder_enc,
            uidValidity: local.uid_validity,
            inReplyTo: local.in_reply_to,
            aiSource: local.reply_source,
            cc: local.cc ?? [],
            bcc: local.bcc ?? [],
            attachments: local.attachments ?? [],
            html: local.html ?? "",
          };
          if (local._sync?.pending || local._sync?.conflict) {
            setDraft(restore);
            setPhase("ready");
            return;
          }
          setFallback(restore);
        }
        setDraft(null);
        setPhase("error");
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [attempt, folder, hasDraft, uid, uidValidity, copy, validRef, composerId]);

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
        <p>
          {t(
            locked
              ? "webmail_next.draft_source_gone"
              : validRef
                ? "page.webmail.compose_draft_restore_failed"
                : "webmail_next.source_reselect",
          )}
        </p>
        {allowCopy && !copy && (
          <button
            className={wsBtnSecondarySm}
            type="button"
            onClick={() => setCopy(true)}
          >
            {t("webmail_next.draft_copy_source")}
          </button>
        )}
        {fallback && (
          <button
            className={wsBtnSecondarySm}
            type="button"
            onClick={() => {
              setDraft(fallback);
              setPhase("ready");
            }}
          >
            {t("webmail_next.draft_local_restore")}
          </button>
        )}
        <button className={wsBtnSecondarySm} type="button" onClick={close}>
          {t("common.close")}
        </button>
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
        composerId={composerId}
        onDraftVersion={versionChanged}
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
