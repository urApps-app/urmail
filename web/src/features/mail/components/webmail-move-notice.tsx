import { useEffect } from "react";
import { useTranslation } from "react-i18next";

const NOTICE_MS = 8000;

/** Destination notice. Undo is offered only when the caller has an exact UID map. */
export function WebmailMoveNotice({
  message,
  token,
  onDone,
  onUndo,
  suggestRule,
  onSuggestRule,
}: {
  message: string | null;
  token: number;
  onDone: () => void;
  onUndo?: () => void;
  suggestRule?: { sender: string; folder: string } | null;
  onSuggestRule?: () => void;
}) {
  const { t } = useTranslation();

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(onDone, NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [message, token, onDone]);

  if (!message) return null;
  return (
    <div
      role="status"
      data-testid="webmail-move-notice"
      className="ws-popover-in fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 overflow-hidden rounded-[var(--um-radius-md)] bg-[var(--um-cta)] px-4 py-2.5 text-[13px] text-[var(--um-cta-foreground)] shadow-[var(--ws-elev-modal)]"
    >
      <span>{message}</span>
      {onUndo && (
        <button
          type="button"
          data-testid="webmail-move-undo"
          className="rounded-[var(--um-radius-sm)] bg-[var(--um-cta-foreground)]/15 px-2 py-0.5 text-xs font-semibold hover:bg-[var(--um-cta-foreground)]/25 transition-colors ws-press"
          onClick={onUndo}
        >
          {t("webmail_next.undo_move")}
        </button>
      )}
      {suggestRule && onSuggestRule && (
        <div className="flex items-center gap-2 border-l border-[var(--um-cta-foreground)]/25 pl-3">
          <span className="text-xs text-[var(--um-cta-foreground)]/80">
            {t("webmail_next.suggest_sieve_rule")}
          </span>
          <button
            type="button"
            data-testid="btn-create-sieve-rule"
            className="text-xs font-semibold text-[var(--um-cta-foreground)] hover:opacity-80 underline"
            onClick={onSuggestRule}
          >
            {t("webmail_next.create_sieve_rule_action")}
          </button>
        </div>
      )}
      <span
        key={token}
        aria-hidden="true"
        data-testid="move-notice-progress"
        className="ws-undo-progress absolute inset-x-0 bottom-0 h-[2px] bg-[var(--um-cta-foreground)]/55"
        style={{ ["--ws-undo-duration" as string]: `${NOTICE_MS}ms` }}
      />
    </div>
  );
}
