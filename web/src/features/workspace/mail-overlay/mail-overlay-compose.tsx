/**
 * Composer rendered inside the workspace shell overlay (residual R2).
 *
 * It renders the same `ConnectedComposeDock` the workbench and the compose
 * route use, so server-managed undo, external source accounts, draft
 * trashing and cache invalidation stay identical. `presentation="page"`
 * drops the floating-dock chrome and fills the overlay instead of the tab.
 *
 * A saved draft (bridge body or a reply prepared by the reader) is loaded by
 * its IMAP identity first, exactly like the compose popout restores one.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConnectedComposeDock } from "@/features/mail/components/connected-compose-dock";
import {
  getMessage,
  type MailboxAISource,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";
import { loadOutgoingAttachments } from "@/features/mail/popout-draft";
import { cn } from "@/lib/utils";
import { wsBtnSecondarySm, wsSkeleton } from "../components/vellum";
import type { MailOverlayComposeRequest } from "./overlay-service";

interface LoadedDraft {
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

function fieldsToDraft(request: MailOverlayComposeRequest): LoadedDraft {
  const fields = request.fields;
  return {
    to: fields?.to ?? [],
    cc: fields?.cc ?? [],
    bcc: fields?.bcc ?? [],
    subject: fields?.subject ?? "",
    html: "",
    text: "",
    attachments: [],
  };
}

export function MailOverlayCompose({
  request,
  onClose,
}: {
  request: MailOverlayComposeRequest;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  // One overlay composer owns its own local draft slot (review F13): it must
  // never restore or overwrite the workbench draft for the same mailbox.
  const composerIdRef = useRef<string>(newComposerId());
  const draftRef = request.draft;
  const [phase, setPhase] = useState<"loading" | "ready" | "error">(
    draftRef ? "loading" : "ready",
  );
  const [draft, setDraft] = useState<LoadedDraft | null>(
    draftRef ? null : fieldsToDraft(request),
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!draftRef) return;
    let active = true;
    setPhase("loading");
    setDraft(null);
    void (async () => {
      try {
        if (!draftRef.uidValidity) throw new Error("DRAFT_CHANGED");
        const detail = await getMessage(draftRef.folder, draftRef.uid, {
          uidValidity: draftRef.uidValidity,
          verify: "draft",
          loadImages: "auto",
        });
        if (!active) return;
        if (detail.uid !== draftRef.uid) throw new Error("MESSAGE_NOT_FOUND");
        if (
          (detail.folder_enc && detail.folder_enc !== draftRef.folder) ||
          detail.uid_validity !== draftRef.uidValidity
        ) {
          throw new Error("DRAFT_CHANGED");
        }
        const attachments = await loadOutgoingAttachments(
          draftRef.folder,
          draftRef.uid,
          detail,
        );
        if (!active) return;
        setDraft({
          // A restored draft keeps the identity it was saved with (review F3).
          from: detail.from?.[0]?.email || undefined,
          to: (detail.to ?? []).map((item) => item.email).filter(Boolean),
          cc: (detail.cc ?? []).map((item) => item.email).filter(Boolean),
          bcc: (detail.bcc ?? []).map((item) => item.email).filter(Boolean),
          subject: detail.subject ?? "",
          html: detail.html ?? "",
          text: detail.text ?? "",
          attachments,
          uid: detail.uid,
          uidValidity: detail.uid_validity ?? draftRef.uidValidity,
          folderEnc: detail.folder_enc || draftRef.folder,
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
  }, [attempt, draftRef]);

  if (draftRef && phase === "loading") {
    return (
      <div
        data-testid="workspace-mail-overlay-compose-loading"
        className="flex h-full min-h-0 flex-1 flex-col justify-center gap-4 bg-[var(--um-surface)] px-8 py-6 text-sm text-[var(--um-ink-muted)]"
      >
        <div className="mx-auto w-full max-w-lg space-y-3" aria-hidden="true">
          <div className={cn(wsSkeleton, "h-8 w-2/3")} />
          <div className={cn(wsSkeleton, "h-8 w-full")} />
          <div className={cn(wsSkeleton, "h-36 w-full")} />
        </div>
        <p className="text-center text-xs text-[var(--um-ink-muted)]">
          {t("state.loading")}
        </p>
      </div>
    );
  }

  if (!draft) {
    return (
      <div
        data-testid="workspace-mail-overlay-compose-error"
        role="alert"
        className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-[var(--um-surface)] px-6 text-center text-sm text-[var(--um-ink-secondary)]"
      >
        <p>{t("page.webmail.compose_draft_restore_failed")}</p>
        <button
          type="button"
          data-testid="workspace-mail-overlay-compose-retry"
          className={wsBtnSecondarySm}
          onClick={() => setAttempt((n) => n + 1)}
        >
          {t("action.retry")}
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-[var(--um-surface)] text-[var(--um-ink)]">
      <ConnectedComposeDock
        isOpen
        presentation="page"
        composerId={composerIdRef.current}
        onClose={onClose}
        initialFrom={draft.from}
        initialTo={draft.to}
        initialCc={draft.cc}
        initialBcc={draft.bcc}
        initialSubject={draft.subject}
        initialHtml={draft.html}
        initialText={draft.text}
        initialAttachments={draft.attachments}
        initialUid={draft.uid}
        initialUidValidity={draft.uidValidity}
        draftFolderEnc={draft.folderEnc}
        inReplyTo={draft.inReplyTo}
        aiSource={draft.aiSource}
      />
    </div>
  );
}
