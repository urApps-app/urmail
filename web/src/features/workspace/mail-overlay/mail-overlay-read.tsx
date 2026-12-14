/**
 * Message reader rendered inside the workspace shell overlay (residual R2).
 *
 * It reuses `MailReadSurface` — the same component the read popout renders —
 * in its `embedded` variant: no window/history handling, and replying hands a
 * prepared draft to the overlay composer instead of opening a window or
 * navigating to the compose route.
 */
import { useCallback } from "react";
import { MailReadSurface } from "@/features/mail/mail-popout-read";
import {
  openMailOverlayComposer,
  type MailComposeDraftRef,
  type MailOverlayMessageRequest,
} from "./overlay-service";

export function MailOverlayRead({
  request,
  onClose,
}: {
  request: MailOverlayMessageRequest;
  onClose: () => void;
}) {
  // Reply/forward stay inside the overlay: the reader saves the reply draft
  // (identity, saveDraft, reply_source) and the composer resumes that draft.
  const handleReplyRequest = useCallback((draft: MailComposeDraftRef) => {
    return openMailOverlayComposer({ draft });
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-[var(--um-surface)] text-[var(--um-ink)]">
      <MailReadSurface
        folder={request.folder}
        uid={request.uid}
        uidValidity={request.uidValidity}
        embedded
        onClose={onClose}
        onReplyRequest={handleReplyRequest}
      />
    </div>
  );
}
