import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CheckSquare, Mail, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { useBuiltinAccess } from "@/features/workspace/builtin-access";
import {
  mailReadEntryPath,
  POPOUT_BLOCKED_READ_KEY,
  useMailEntry,
} from "@/features/workspace/popout-entry";
import { listTasks } from "@/features/workspace/tasks/api";
import {
  wsBadgeNeutral,
  wsPopoverContent,
} from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import { BTN_GHOST, BTN_SECONDARY, FIELD_SM, ICON_GHOST } from "./notes-chrome";
import type { LinkedMessageRef } from "./types";

export interface NoteLinksProps {
  mailboxScope: string;
  draftTaskIds: number[];
  draftMessageRefs: LinkedMessageRef[];
  setDraftTaskIds: (updater: (prev: number[]) => number[]) => void;
  setDraftMessageRefs: (
    updater: (prev: LinkedMessageRef[]) => LinkedMessageRef[],
  ) => void;
  /** When true, renders flush inside the unified full-width note header without a duplicate bottom divider. */
  embedded?: boolean;
}

export function NoteLinks({
  mailboxScope,
  draftTaskIds,
  draftMessageRefs,
  setDraftTaskIds,
  setDraftMessageRefs,
  embedded = false,
}: NoteLinksProps) {
  const { t } = useTranslation();
  const builtinAccess = useBuiltinAccess();
  const { openRead } = useMailEntry();
  const [linkTaskInput, setLinkTaskInput] = useState("");
  const [showLinkTaskInput, setShowLinkTaskInput] = useState(false);
  const [linkEmailSubject, setLinkEmailSubject] = useState("");
  const [showLinkEmailInput, setShowLinkEmailInput] = useState(false);

  const tasksQuery = useQuery({
    queryKey: workspaceKeys.tasks(mailboxScope),
    queryFn: () => listTasks(),
    enabled: builtinAccess.tasks && showLinkTaskInput,
    staleTime: 0,
    refetchOnWindowFocus: "always",
  });

  const filteredAvailableTasks = useMemo(() => {
    if (!tasksQuery.isSuccess || tasksQuery.isFetching) return [];
    const all = tasksQuery.data;
    const q = linkTaskInput.trim().toLowerCase();
    return all
      .filter((task) => !draftTaskIds.includes(task.id))
      .filter((task) => {
        if (!q) return true;
        return (
          String(task.id).includes(q) || task.title.toLowerCase().includes(q)
        );
      })
      .slice(0, 8);
  }, [
    tasksQuery.data,
    tasksQuery.isSuccess,
    tasksQuery.isFetching,
    draftTaskIds,
    linkTaskInput,
  ]);

  const handleAddLinkedTask = (taskIdOverride?: number) => {
    const num = taskIdOverride ?? Number(linkTaskInput.trim());
    if (!Number.isInteger(num) || num <= 0) return;
    if (!draftTaskIds.includes(num)) {
      setDraftTaskIds((prev) => [...prev, num]);
    }
    setLinkTaskInput("");
    setShowLinkTaskInput(false);
  };

  const handleAddLinkedEmail = () => {
    const subject = linkEmailSubject.trim();
    if (!subject) return;
    setDraftMessageRefs((prev) => [...prev, { subject }]);
    setLinkEmailSubject("");
    setShowLinkEmailInput(false);
  };

  return (
    <div
      data-testid="note-links-bar"
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-xs",
        !embedded && "border-b border-[var(--um-border)] px-4 py-2 md:px-6",
      )}
    >
      {builtinAccess.tasks &&
        draftTaskIds.map((taskId) => (
          <span
            key={`task-${taskId}`}
            data-testid={`note-linked-task-${taskId}`}
            className={cn(wsBadgeNeutral, "gap-1")}
          >
            <Link
              to={`/workspace/tasks?task=${taskId}`}
              className="inline-flex items-center gap-1 underline-offset-4 transition-colors hover:text-[var(--um-ink)] hover:underline"
            >
              <CheckSquare className="h-3 w-3 shrink-0" />
              <span>
                {t("workspace.notes.linked_task_prefix")}#{taskId}
              </span>
            </Link>
            <button
              type="button"
              aria-label={t("action.remove")}
              onClick={() =>
                setDraftTaskIds((prev) => prev.filter((id) => id !== taskId))
              }
              className="ml-0.5 rounded-[var(--um-radius-sm)] text-[var(--um-ink-muted)] transition-colors hover:text-[var(--um-danger-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}

      {draftMessageRefs.map((ref, idx) => (
        <span
          key={`msg-${idx}`}
          data-testid={`note-linked-email-${idx}`}
          className={cn(wsBadgeNeutral, "max-w-[260px] gap-1")}
        >
          {ref.folder && ref.uid ? (
            <a
              href={mailReadEntryPath(ref.folder, ref.uid)}
              className="inline-flex min-w-0 items-center gap-1 underline-offset-4 transition-colors hover:text-[var(--um-ink)] hover:underline"
              onClick={(event) => {
                if (openRead(event, ref.folder!, ref.uid!) === "blocked") {
                  toast({
                    title: t(POPOUT_BLOCKED_READ_KEY, {
                      defaultValue:
                        "Allow pop-up windows to open mail in a new window",
                    }),
                    variant: "warning",
                  });
                }
              }}
            >
              <Mail className="h-3 w-3 shrink-0" />
              <span className="truncate">{ref.subject}</span>
            </a>
          ) : (
            <>
              <Mail className="h-3 w-3 shrink-0" />
              <span className="truncate">{ref.subject}</span>
            </>
          )}
          <button
            type="button"
            aria-label={t("action.remove")}
            onClick={() =>
              setDraftMessageRefs((prev) => prev.filter((_, i) => i !== idx))
            }
            className="ml-0.5 shrink-0 rounded-[var(--um-radius-sm)] text-[var(--um-ink-muted)] transition-colors hover:text-[var(--um-danger-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}

      {builtinAccess.tasks &&
        (showLinkTaskInput ? (
          <div className="relative inline-flex items-center gap-1">
            <Input
              data-testid="note-link-task-input"
              value={linkTaskInput}
              onChange={(e) => setLinkTaskInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAddLinkedTask();
                } else if (e.key === "Escape") {
                  setShowLinkTaskInput(false);
                }
              }}
              placeholder={t("workspace.notes.link_task_placeholder")}
              className={cn(FIELD_SM, "h-7 w-40 px-2.5 text-xs")}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => handleAddLinkedTask()}
              className={cn(BTN_SECONDARY, "h-7 px-2.5 text-xs")}
            >
              {t("action.add")}
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={t("action.cancel")}
              onClick={() => setShowLinkTaskInput(false)}
              className={cn(ICON_GHOST, "h-7 w-7")}
            >
              <X className="h-3 w-3" />
            </Button>
            {filteredAvailableTasks.length > 0 && (
              <div
                data-testid="note-link-task-dropdown"
                className={cn(
                  wsPopoverContent,
                  "ws-popover-in absolute left-0 top-8 z-30 max-h-48 w-64 overflow-auto p-1",
                )}
              >
                {filteredAvailableTasks.map((task) => (
                  <button
                    key={task.id}
                    type="button"
                    data-testid={`note-link-task-option-${task.id}`}
                    onClick={() => handleAddLinkedTask(task.id)}
                    className="flex w-full items-center gap-2 rounded-[var(--um-radius-sm)] px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--um-row-hover)]"
                  >
                    <span className="shrink-0 font-mono tabular-nums text-[var(--um-ink-muted)]">
                      #{task.id}
                    </span>
                    <span className="truncate text-[var(--um-ink)]">
                      {task.title}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="note-add-task-link-btn"
            onClick={() => setShowLinkTaskInput(true)}
            className={cn(BTN_GHOST, "h-7 px-2 text-[11.5px]")}
          >
            <CheckSquare className="h-3 w-3" />
            {t("workspace.notes.action.link_task")}
          </Button>
        ))}

      {showLinkEmailInput ? (
        <div className="inline-flex items-center gap-1">
          <Input
            data-testid="note-link-email-input"
            value={linkEmailSubject}
            onChange={(e) => setLinkEmailSubject(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAddLinkedEmail();
              } else if (e.key === "Escape") {
                setLinkEmailSubject("");
                setShowLinkEmailInput(false);
              }
            }}
            placeholder={t("workspace.notes.link_email_placeholder")}
            className={cn(FIELD_SM, "h-7 w-40 px-2.5 text-xs")}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleAddLinkedEmail}
            className={cn(BTN_SECONDARY, "h-7 px-2.5 text-xs")}
          >
            {t("action.add")}
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            data-testid="note-link-email-cancel-btn"
            aria-label={t("action.cancel")}
            onClick={() => {
              setLinkEmailSubject("");
              setShowLinkEmailInput(false);
            }}
            className={cn(ICON_GHOST, "h-7 w-7")}
          >
            <X className="h-3 w-3" />
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="note-add-email-link-btn"
          onClick={() => setShowLinkEmailInput(true)}
          className={cn(BTN_GHOST, "h-7 px-2 text-[11.5px]")}
        >
          <Mail className="h-3 w-3" />
          {t("workspace.notes.action.link_email")}
        </Button>
      )}
    </div>
  );
}
