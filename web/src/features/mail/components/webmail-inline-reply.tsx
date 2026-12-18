import { useEffect, useRef, useState } from "react";
import {
  sendFailure,
  useScheduledDraft,
  useDirectDraftSend,
} from "../hooks/use-scheduled-draft";
import { useTranslation } from "react-i18next";
import {
  Send,
  Maximize2,
  ExternalLink,
  Trash2,
  FileText,
  Paperclip,
  Sparkles,
  X,
} from "lucide-react";
import {
  MailboxAIPanel,
  plainToHTML,
} from "@/features/mailbox/mailbox-ai-panel";
import { useWorkspaceAITasks } from "@/features/mailbox/use-mailbox-ai";
import { useWorkspaceTheme } from "@/features/workspace/workspace-theme-context";
import {
  wsBtnPrimarySm,
  wsSelectSm,
} from "@/features/workspace/components/vellum";
import { recipientFields } from "../lib/recipient-address";
import {
  WebmailRecipientChips,
  type WebmailRecipientChipsHandle,
} from "./webmail-recipient-chips";
import {
  WebmailEditorTiptap,
  type WebmailEditorApi,
} from "./webmail-editor-tiptap";
import { useDismissable } from "../hooks/use-dismissable";
import { Button } from "@/components/ui/button";
import { popoutComposePath } from "../popout-url";
import {
  navigateMailPopout,
  newMailPopoutComposeTarget,
  openMailPopoutPlaceholder,
} from "../popout-window";
import { defaultComposeFrom, loadComposeIdentity } from "../identity";
import {
  hasMailboxSession,
  listMailboxSnippets,
  MAX_SEND_ATTACHMENT_BYTES,
  MAX_SEND_TOTAL_ATTACHMENT_BYTES,
  type MessageRef,
  saveDraft,
  listScheduledSends,
  cancelScheduledSend,
  type MailboxIdentity,
  type MailboxSettingsView,
  type MailboxSnippet,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";

export interface InlineReplyDraftTransfer {
  from?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  text: string;
  attachments?: OutgoingAttachment[];
  inReplyTo?: string;
  draftSource?: MessageRef;
}

interface WebmailInlineReplyProps {
  initialFrom?: string;
  initialTo: string[];
  initialCc?: string[];
  initialSubject: string;
  initialHtml?: string;
  initialText?: string;
  inReplyTo?: string;
  undoDelaySeconds?: number;
  onSent: () => void;
  onDiscard: () => void;
  onTrashSaved?: (ref: MessageRef) => Promise<boolean>;
  onPopOutDock: (draft: InlineReplyDraftTransfer) => void;
}

export function WebmailInlineReply({
  initialFrom = "",
  initialTo,
  initialCc = [],
  initialSubject,
  initialHtml = "",
  initialText = "",
  inReplyTo,
  undoDelaySeconds = 5,
  onSent,
  onDiscard,
  onTrashSaved,
  onPopOutDock,
}: WebmailInlineReplyProps) {
  const { t } = useTranslation();
  const [to, setTo] = useState<string[]>(initialTo);
  const [cc, setCc] = useState<string[]>(initialCc);
  const [bcc, setBcc] = useState<string[]>([]);
  const [showCc, setShowCc] = useState(initialCc.length > 0);
  const [showBcc, setShowBcc] = useState(false);
  const [subject] = useState(initialSubject);
  const [html, setHtml] = useState(initialHtml);
  const [text, setText] = useState(initialText);
  const [isPlainText, setIsPlainText] = useState(false);
  const [from, setFrom] = useState(initialFrom);
  const [identities, setIdentities] = useState<MailboxIdentity[]>([]);
  const [settings, setSettings] = useState<MailboxSettingsView | null>(null);
  const [snippets, setSnippets] = useState<MailboxSnippet[]>([]);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [aiPanelMounted, setAiPanelMounted] = useState(false);
  const safeMode = Boolean(useWorkspaceTheme()?.safeMode?.active);
  const toRef = useRef<WebmailRecipientChipsHandle>(null);
  const ccRef = useRef<WebmailRecipientChipsHandle>(null);
  const bccRef = useRef<WebmailRecipientChipsHandle>(null);
  const [cancelState, setCancelState] = useState("");
  const aiTasks = useWorkspaceAITasks(!safeMode && hasMailboxSession());
  const canShowAI = !safeMode && aiTasks.hasComposeTasks;
  const [attachments, setAttachments] = useState<OutgoingAttachment[]>([]);
  const [readingAttachments, setReadingAttachments] = useState(false);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [sending, setSending] = useState(false);
  const editorApiRef = useRef<WebmailEditorApi | null>(null);
  const snippetsMenuRef = useRef<HTMLDivElement>(null);
  const snippetsButtonRef = useRef<HTMLButtonElement>(null);
  useDismissable(
    snippetsOpen,
    snippetsMenuRef,
    () => setSnippetsOpen(false),
    snippetsButtonRef,
  );
  const [pendingScheduleId, setPendingScheduleId] = useState<number | null>(
    null,
  );
  const scheduling = useScheduledDraft(
    inReplyTo ? "inline:" + inReplyTo : undefined,
  );
  const { receiptSessionActive } = scheduling;
  const direct = useDirectDraftSend();
  const savedDraft = useRef<MessageRef | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [countdown, setCountdown] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasMailboxSession()) return;
    let active = true;
    // One identity resolution shared with the composer and popouts (F3/Q5).
    void Promise.all([
      loadComposeIdentity(),
      listMailboxSnippets().catch(() => ({ snippets: [] })),
    ]).then(([identity, snipRes]) => {
      if (!active) return;
      setIdentities(identity.identities);
      setSettings(identity.settings);
      setSnippets(snipRes.snippets ?? []);
      const preferred = defaultComposeFrom(
        identity.settings,
        identity.identities,
      );
      if (!initialFrom && preferred) setFrom(preferred);
    });
    return () => {
      active = false;
    };
  }, [initialFrom]);

  useEffect(() => {
    if (pendingScheduleId == null || countdown <= 0) return;
    const timer = window.setTimeout(() => {
      if (!receiptSessionActive()) {
        setCountdown(0);
        setError(t("webmail_next.send_login"));
        return;
      }
      if (countdown === 1) {
        setPendingScheduleId(null);
        setCountdown(0);
        onSent();
      } else setCountdown(countdown - 1);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [pendingScheduleId, countdown, onSent, receiptSessionActive, t]);

  const handleSelectIdentity = (nextAddr: string) => {
    setFrom(nextAddr);
    if (!settings) return;
    const prof = settings.identity_profiles?.[nextAddr];
    const sigHtml = prof?.signature_html || settings.signature_html || "";
    const sigText = prof?.signature_text || settings.signature_text || "";
    if (sigHtml && !html.includes(sigHtml)) {
      setHtml((prev) => `${prev}<div class="urmail-sig">${sigHtml}</div>`);
    }
    if (sigText && !text.includes(sigText)) {
      setText((prev) => `${prev}\n\n-- \n${sigText}`);
    }
  };

  const insertSnippet = (snip: MailboxSnippet) => {
    setSnippetsOpen(false);
    if (editorApiRef.current) {
      editorApiRef.current.insertContent(snip.content);
    } else {
      setText((prev) => `${prev}${prev ? "\n" : ""}${snip.content}`);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0 || readingAttachments) return;
    if (files.some((file) => file.size > MAX_SEND_ATTACHMENT_BYTES)) {
      setError(t("webmail_next.attachment_too_large"));
      return;
    }
    const total =
      attachments.reduce(
        (bytes, part) => bytes + (part.content_base64.length * 3) / 4,
        0,
      ) + files.reduce((bytes, file) => bytes + file.size, 0);
    if (total > MAX_SEND_TOTAL_ATTACHMENT_BYTES) {
      setError(t("webmail_next.total_attachments_too_large"));
      return;
    }
    setError(null);
    setReadingAttachments(true);
    try {
      const parts = await Promise.all(
        files.map(
          (file) =>
            new Promise<OutgoingAttachment>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () =>
                resolve({
                  filename: file.name || "attachment",
                  content_type: file.type || "application/octet-stream",
                  content_base64: String(reader.result).split(",")[1] ?? "",
                });
              reader.onerror = reject;
              reader.onabort = reject;
              reader.readAsDataURL(file);
            }),
        ),
      );
      setAttachments((prev) => [...prev, ...parts]);
    } catch {
      setError(t("page.webmail.compose_attachment_read_failed"));
    } finally {
      setReadingAttachments(false);
    }
  };

  const submissionLocked = Boolean(
    sending ||
    pendingScheduleId ||
    scheduling.attempt.current ||
    direct.attempt.current,
  );
  const outgoing = {
    from: from || undefined,
    ...(recipientFields({ to, cc, bcc }) ?? { to, cc, bcc }),
    subject,
    text,
    html: html || undefined,
    attachments: attachments.length > 0 ? attachments : undefined,
    in_reply_to: inReplyTo,
  };
  const outgoingRef = useRef(outgoing);
  outgoingRef.current = outgoing;

  const inFlightSaveRef = useRef<Promise<unknown>>(Promise.resolve());

  const enqueueSave = <T,>(task: () => Promise<T>): Promise<T> => {
    const next = inFlightSaveRef.current.then(
      () => task(),
      () => task(),
    );
    inFlightSaveRef.current = next.catch(() => undefined);
    return next;
  };

  const hasDirtyBody =
    text !== initialText || html !== initialHtml || attachments.length > 0;
  useEffect(() => {
    if (!hasMailboxSession() || submissionLocked || !hasDirtyBody) return;
    const timer = window.setTimeout(() => {
      setIsSavingDraft(true);
      void enqueueSave(async () => {
        const fields = recipientFields({ to, cc, bcc });
        if (!fields) {
          setError(t("error.INVALID_RECIPIENT"));
          return;
        }
        const saved = await saveDraft({
          from: from || undefined,
          ...fields,
          subject,
          text,
          html: html || undefined,
          attachments: attachments.length > 0 ? attachments : undefined,
          in_reply_to: inReplyTo,
          uid: savedDraft.current?.uid,
          folder_enc: savedDraft.current?.folder_enc,
          uid_validity: savedDraft.current?.uid_validity,
        });
        if (saved.saved && saved.uid && saved.uid_validity && saved.name_enc) {
          savedDraft.current = {
            uid: saved.uid,
            uid_validity: saved.uid_validity,
            folder_enc: saved.name_enc,
          };
        }
      })
        .catch(() => {
          // silent autosave failure; explicit send/save still surfaces errors
        })
        .finally(() => {
          if (mounted.current) setIsSavingDraft(false);
        });
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [
    from,
    to,
    cc,
    bcc,
    subject,
    text,
    html,
    attachments,
    inReplyTo,
    submissionLocked,
    hasDirtyBody,
    t,
  ]);
  const persistDraft = (): Promise<MessageRef> =>
    enqueueSave(async () => {
      // Read refs so mid-flight keystrokes are not frozen into a stale closure.
      if (!recipientFields(outgoingRef.current))
        throw new Error(t("error.INVALID_RECIPIENT"));
      const saved = await saveDraft({
        ...outgoingRef.current,
        uid: savedDraft.current?.uid,
        folder_enc: savedDraft.current?.folder_enc,
        uid_validity: savedDraft.current?.uid_validity,
      });
      if (!saved.saved || !saved.uid || !saved.uid_validity || !saved.name_enc)
        throw new Error(t("webmail_next.send_failed"));
      savedDraft.current = {
        uid: saved.uid,
        uid_validity: saved.uid_validity,
        folder_enc: saved.name_enc,
      };
      return savedDraft.current;
    });

  const handleSend = async () => {
    if (sending || pendingScheduleId != null) return;
    const checking = !!scheduling.attempt.current;
    const fields = checking
      ? { to: [], cc: [], bcc: [] }
      : recipientFields({
          to: toRef.current?.commitPending() ?? to,
          cc: ccRef.current?.commitPending() ?? cc,
          bcc: bccRef.current?.commitPending() ?? bcc,
        });
    if (!fields) {
      setError(t("error.INVALID_RECIPIENT"));
      return;
    }
    if (!checking && !fields.to.length) return;
    if (!checking) outgoingRef.current = { ...outgoing, ...fields };
    setSending(true);
    setError(null);
    try {
      if (
        scheduling.attempt.current ||
        (!direct.attempt.current && hasMailboxSession())
      ) {
        const scheduled = await scheduling.submit(async () => {
          const saved = await persistDraft();
          return {
            draft_uid: saved.uid,
            draft_folder_enc: saved.folder_enc,
            draft_uidvalidity: saved.uid_validity,
            ...(undoDelaySeconds
              ? { undo_seconds: undoDelaySeconds }
              : { immediate: true as const }),
          };
        });
        if (!mounted.current) return;
        if (
          scheduled.status !== "pending" ||
          Date.parse(scheduled.send_at) <= Date.now()
        ) {
          onSent();
          return;
        }
        setPendingScheduleId(scheduled.id);
        setCountdown(
          Math.max(
            1,
            Math.ceil((Date.parse(scheduled.send_at) - Date.now()) / 1000),
          ),
        );
        return;
      }
      await direct.submit(async () => ({
        ...outgoing,
        ...fields,
        draft_source: hasMailboxSession() ? await persistDraft() : undefined,
      }));
      if (mounted.current) onSent();
    } catch (err) {
      setError(
        sendFailure(err)
          ? t(sendFailure(err)!)
          : direct.attempt.current
            ? t("error.MAILBOX_SEND_UNCERTAIN")
            : scheduling.attempt.current
              ? t(
                  scheduling.attempt.current.retry
                    ? "webmail_next.schedule_no_receipt"
                    : "page.webmail.compose_schedule_uncertain",
                )
              : err instanceof Error
                ? err.message
                : t("webmail_next.send_failed", "Failed to send message"),
      );
    } finally {
      setSending(false);
    }
  };

  const handleUndo = async () => {
    if (pendingScheduleId == null) return;
    if (!receiptSessionActive()) return setError(t("webmail_next.send_login"));
    try {
      setCountdown(0);
      if (!(await cancelScheduledSend(pendingScheduleId)).cancelled)
        throw new Error("Cancellation not confirmed");
    } catch {
      if (!receiptSessionActive())
        return setError(t("webmail_next.send_login"));
      let status = "";
      try {
        status =
          (
            await listScheduledSends(undefined, { id: pendingScheduleId })
          ).items.find((item) => item.id === pendingScheduleId)?.status ?? "";
      } catch {
        /* Keep the schedule locked. */
      }
      if (!receiptSessionActive())
        return setError(t("webmail_next.send_login"));
      if (status !== "cancelled") {
        setCancelState(status);
        setError(t("page.webmail.scheduled_cancel_failed"));
        return;
      }
    }
    if (!receiptSessionActive()) return setError(t("webmail_next.send_login"));
    setError(null);
    setPendingScheduleId(null);
    setCountdown(0);
  };

  // N5: guard the pop-out click so a double click cannot save/navigate twice.
  const popoutPendingRef = useRef(false);
  const handlePopOutWindow = () => {
    if (popoutPendingRef.current) return;
    // Reserve the window on the click gesture before any await (F17).
    const popup = openMailPopoutPlaceholder(
      newMailPopoutComposeTarget(),
      t("webmail_next.popout_loading", {
        defaultValue: "Opening compose window…",
      }),
    );
    if (!popup) {
      setError(
        t("webmail_next.popout_blocked_compose", {
          defaultValue:
            "Allow pop-up windows to open the composer in a new window",
        }),
      );
      return;
    }
    popoutPendingRef.current = true;
    void (async () => {
      try {
        // Double persist covers edits typed while the first save was in flight.
        await persistDraft();
        const saved = await persistDraft();
        const navigated = navigateMailPopout(
          popup,
          popoutComposePath({
            folder: saved.folder_enc,
            uid: saved.uid,
            uidValidity: saved.uid_validity,
            windowMode: true,
          }),
        );
        if (!navigated) {
          // Keep the inline reply (and its draft) instead of dropping it.
          popup.close();
          setError(
            t("webmail_next.popout_blocked_compose", {
              defaultValue:
                "Allow pop-up windows to open the composer in a new window",
            }),
          );
          return;
        }
        onDiscard();
      } catch {
        popup.close();
        setError(t("webmail_next.draft_save_failed"));
      } finally {
        popoutPendingRef.current = false;
      }
    })();
  };

  return (
    <div
      data-testid="webmail-inline-reply"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          void handleSend();
        }
      }}
      className="ws-view-enter ws-mail-card mt-4 rounded-xl"
    >
      <div
        inert={submissionLocked || undefined}
        className="px-4 py-2.5 rounded-t-xl border-b border-[var(--um-border-subtle)] flex items-center justify-between gap-2 bg-[var(--um-surface-subtle)]/70"
      >
        <div className="flex items-center gap-2 min-w-0">
          {identities.length > 0 && (
            <div className="relative flex items-center">
              <select
                data-testid="inline-reply-from-select"
                value={from}
                onChange={(e) => handleSelectIdentity(e.target.value)}
                className={`${wsSelectSm} !h-7 text-xs`}
              >
                {identities.map((id) => (
                  <option key={id.address} value={id.address}>
                    {id.address}
                  </option>
                ))}
              </select>
            </div>
          )}
          <span className="text-xs font-medium text-[var(--um-ink-secondary)] truncate">
            {subject}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-testid="inline-reply-popout-dock"
            disabled={isSavingDraft || submissionLocked}
            onClick={() =>
              onPopOutDock({
                from: from || undefined,
                to,
                cc,
                bcc,
                subject,
                html,
                text,
                attachments: attachments.length > 0 ? attachments : undefined,
                inReplyTo,
                draftSource: savedDraft.current ?? undefined,
              })
            }
            className="ws-mail-toolbar-btn !h-7 !w-7"
            title={t("webmail_next.popout_dock", "Pop out to dock")}
            aria-label={t("webmail_next.popout_dock", "Pop out to dock")}
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={handlePopOutWindow}
            className="ws-mail-toolbar-btn !h-7 !w-7"
            title={t("webmail_next.popout_window", "Open in new window")}
            aria-label={t("webmail_next.popout_window", "Open in new window")}
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      <div
        inert={submissionLocked || undefined}
        className="px-4 pt-2 border-b border-[var(--um-border-subtle)] space-y-0.5"
      >
        <div className="relative">
          <WebmailRecipientChips
            ref={toRef}
            label={t("page.webmail.compose_to")}
            recipients={to}
            onChange={setTo}
            testId="inline-reply-to-input"
          />
          <div className="absolute right-0 top-1.5 flex items-center gap-2 text-xs text-[var(--um-ink-secondary)]">
            {!showCc && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowCc(true)}
                className="h-auto px-1 py-0 text-xs font-normal hover:bg-transparent hover:text-[var(--um-ink)]"
              >
                Cc
              </Button>
            )}
            {!showBcc && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowBcc(true)}
                className="h-auto px-1 py-0 text-xs font-normal hover:bg-transparent hover:text-[var(--um-ink)]"
              >
                Bcc
              </Button>
            )}
          </div>
        </div>
        {showCc && (
          <WebmailRecipientChips
            ref={ccRef}
            label={t("page.webmail.compose_cc")}
            recipients={cc}
            onChange={setCc}
            testId="inline-reply-cc-input"
          />
        )}
        {showBcc && (
          <WebmailRecipientChips
            ref={bccRef}
            label={t("page.webmail.compose_bcc")}
            recipients={bcc}
            onChange={setBcc}
            testId="inline-reply-bcc-input"
          />
        )}
      </div>

      {canShowAI && (
        <div
          data-testid="inline-reply-ai-panel-disclosure"
          data-open={aiPanelOpen ? "true" : "false"}
          className="ws-disclosure"
        >
          <div className="ws-disclosure-inner">
            {(aiPanelOpen || aiPanelMounted) && (
              <div className="px-4 pt-2.5 pb-1">
                <MailboxAIPanel
                  embedded
                  draft={text}
                  locked={submissionLocked}
                  onAdopt={(value) => {
                    setText(value);
                    setHtml(plainToHTML(value));
                  }}
                />
              </div>
            )}
          </div>
        </div>
      )}

      <div
        inert={submissionLocked || undefined}
        className="min-h-[160px] flex flex-col"
      >
        <WebmailEditorTiptap
          content={html || text}
          isPlainText={isPlainText}
          onChange={(nextHtml, nextText) => {
            setHtml(nextHtml);
            setText(nextText);
          }}
          onTogglePlainText={() => setIsPlainText((p) => !p)}
          snippets={snippets}
          editorApiRef={editorApiRef}
        />
      </div>

      {attachments.length > 0 && (
        <div className="px-4 py-2 border-t border-[var(--um-border-subtle)] flex flex-wrap gap-1.5 bg-[var(--um-surface-subtle)]/50">
          {attachments.map((att, idx) => (
            <span
              key={`${att.filename}-${idx}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-[var(--um-border)] bg-[var(--um-surface)] text-xs text-[var(--um-ink)]"
            >
              <span className="truncate max-w-[160px]">{att.filename}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() =>
                  setAttachments((prev) => prev.filter((_, i) => i !== idx))
                }
                className="h-4 w-4 p-0 hover:bg-transparent hover:text-[var(--um-danger-strong)]"
                aria-label={t(
                  "webmail_next.remove_attachment",
                  "Remove attachment",
                )}
              >
                <X className="w-3 h-3" />
              </Button>
            </span>
          ))}
        </div>
      )}

      {error && (
        <div className="px-4 py-1.5 text-xs text-[var(--um-danger-text)] bg-[var(--um-danger-fill-soft)] border-t border-[var(--um-danger-border)]">
          {error}
        </div>
      )}

      <div className="px-4 py-2.5 rounded-b-xl border-t border-[var(--um-border-subtle)] bg-[var(--um-surface-subtle)]/60 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 relative">
          {pendingScheduleId != null && error && (
            <>
              {cancelState && (
                <span>
                  {t(
                    `webmail_next.scheduled_status_${cancelState}`,
                    cancelState,
                  )}
                </span>
              )}
              <button type="button" onClick={onSent}>
                {t("action.close")}
              </button>
            </>
          )}
          {pendingScheduleId != null ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="inline-reply-undo-button"
              disabled={Boolean(
                cancelState &&
                cancelState !== "preparing" &&
                cancelState !== "pending",
              )}
              onClick={() => void handleUndo()}
              className="relative overflow-hidden h-8 px-3 rounded-[var(--um-radius-md)] bg-[var(--um-warning-fill)] border-[var(--um-warning-border)] hover:bg-[var(--um-warning-fill)] text-xs font-medium text-[var(--um-warning-text)] tabular-nums ws-press"
            >
              <span>
                {t("webmail_next.undo_send", "Undo")} ({countdown}s)
              </span>
              {undoDelaySeconds > 0 && (
                <span
                  aria-hidden="true"
                  className="ws-undo-progress absolute inset-x-0 bottom-0 h-[2px] bg-[var(--um-warning-strong)]"
                  style={{
                    ["--ws-undo-duration" as string]: `${undoDelaySeconds * 1000}ms`,
                  }}
                />
              )}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              data-testid="inline-reply-send-button"
              disabled={
                sending || (!scheduling.attempt.current && to.length === 0)
              }
              onClick={() => void handleSend()}
              className={`${wsBtnPrimarySm} px-3.5 text-xs font-semibold`}
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {direct.attempt.current || scheduling.attempt.current
                  ? t(
                      scheduling.attempt.current &&
                        !scheduling.attempt.current.retry
                        ? "webmail_next.verify_send"
                        : "webmail_next.send_retry",
                    )
                  : t("webmail_next.send", "Send")}
              </span>
            </Button>
          )}

          {snippets.length > 0 && (
            <div className="relative" ref={snippetsMenuRef}>
              <button
                ref={snippetsButtonRef}
                type="button"
                disabled={submissionLocked}
                onClick={() => setSnippetsOpen((o) => !o)}
                className="flex items-center gap-1 px-2 py-1 rounded text-xs text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>{t("webmail_next.snippets", "Snippets")}</span>
              </button>
              {snippetsOpen && (
                <div className="ws-popover-in ws-mail-glass rounded-xl absolute bottom-9 left-0 z-30 w-56 py-1">
                  {snippets.map((s) => (
                    <Button
                      key={s.id}
                      type="button"
                      variant="ghost"
                      onClick={() => insertSnippet(s)}
                      className="w-full h-auto rounded-none flex-col items-start text-left px-3 py-1.5 text-xs font-normal hover:bg-[var(--um-row-hover)]"
                    >
                      <div className="font-medium text-[var(--um-ink)] truncate">
                        {s.title}
                      </div>
                      <div className="text-[var(--um-ink-secondary)] truncate">
                        /{s.shortcut}
                      </div>
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}

          <label
            className="p-1.5 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] hover:bg-[var(--um-row-hover)] rounded cursor-pointer transition-colors"
            title={t(
              "webmail_next.attach_file_limit",
              "Attach file (max 5MB single, 10MB total)",
            )}
          >
            <Paperclip className="w-3.5 h-3.5" />
            <input
              data-testid="inline-reply-file-input"
              type="file"
              multiple
              disabled={submissionLocked || readingAttachments}
              onChange={(e) => void handleFileUpload(e)}
              className="hidden"
            />
          </label>

          {aiTasks.canRetry && (
            <button
              type="button"
              className="px-1 text-xs underline"
              disabled={aiTasks.retrying}
              onClick={() => void aiTasks.refetch()}
            >
              {t("webmail_next.ai_tasks_retry")}
            </button>
          )}
          {canShowAI && (
            <button
              type="button"
              data-testid="inline-reply-ai-toggle"
              disabled={submissionLocked}
              aria-pressed={aiPanelOpen}
              aria-label={t("webmail_next.ai_toggle")}
              title={t("webmail_next.ai_toggle")}
              onClick={() => {
                setAiPanelMounted(true);
                setAiPanelOpen((open) => !open);
              }}
              className={`ws-mail-toolbar-btn !h-7 !w-7 ${
                aiPanelOpen ? "text-[var(--um-ai-accent-strong)]" : ""
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
            </button>
          )}

          {isSavingDraft && (
            <span className="text-xs text-[var(--um-ink-secondary)]">
              {t("webmail_next.saving_draft", "Saving draft...")}
            </span>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-testid="inline-reply-discard-button"
          disabled={submissionLocked}
          onClick={async () => {
            const saved = savedDraft.current;
            if (saved) {
              setSending(true);
              try {
                if (!onTrashSaved || !(await onTrashSaved(saved)))
                  throw new Error();
              } catch {
                setError(t("page.webmail.draft_trash_failed"));
                return;
              } finally {
                setSending(false);
              }
            }
            if (mounted.current) onDiscard();
          }}
          className="ws-mail-toolbar-btn !h-7 !w-7 hover:text-[var(--um-danger-strong)]"
          title={t("webmail_next.discard_draft", "Discard")}
          aria-label={t("webmail_next.discard_draft", "Discard")}
        >
          <Trash2 className="w-4 h-4" />
        </Button>
      </div>
    </div>
  );
}
