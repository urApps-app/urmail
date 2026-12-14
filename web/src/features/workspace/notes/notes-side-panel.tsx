import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw, Send, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  wsBadgeNeutral,
  wsSkeleton,
} from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import {
  BTN_PRIMARY,
  BTN_SECONDARY,
  DRAWER_SURFACE,
  FIELD_SM,
  ICON_GHOST,
  type SidePanel,
} from "./notes-chrome";
import type { NoteComment, NoteRevision } from "./types";

export interface NotesSidePanelProps {
  sidePanel: Exclude<SidePanel, "none">;
  revisions: NoteRevision[];
  loadingRevisions: boolean;
  comments: NoteComment[];
  loadingComments: boolean;
  commentBody: string;
  onCommentBody: (value: string) => void;
  onClose: () => void;
  onRestore: (revisionId: number) => void;
  onAddComment: (event: FormEvent) => void;
  onDeleteComment: (comment: NoteComment) => void;
}

export function NotesSidePanel({
  sidePanel,
  revisions,
  loadingRevisions,
  comments,
  loadingComments,
  commentBody,
  onCommentBody,
  onClose,
  onRestore,
  onAddComment,
  onDeleteComment,
}: NotesSidePanelProps) {
  const { t } = useTranslation();

  return (
    <>
      <div
        className="fixed inset-0 z-30 bg-black/20 xl:hidden"
        onClick={onClose}
      />
      <aside
        key={sidePanel}
        data-testid={`notes-panel-${sidePanel}`}
        className={cn(
          DRAWER_SURFACE,
          "ws-drawer-slide fixed inset-y-0 right-0 z-40 flex w-80 max-w-[85vw] shrink-0 flex-col border-l xl:static xl:z-auto xl:w-[280px] xl:shadow-none",
        )}
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--um-border)] px-4">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink-emphasis)]">
            {sidePanel === "revisions"
              ? t("workspace.notes.revisions.title")
              : t("workspace.notes.comments.title")}
          </span>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={t("action.close")}
            onClick={onClose}
            className={cn(ICON_GHOST, "h-7 w-7")}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        {sidePanel === "revisions" ? (
          <div className="flex-1 overflow-auto px-4 py-1">
            {loadingRevisions ? (
              <div
                aria-label={t("workspace.notes.revisions.loading")}
                className="space-y-3 py-3"
              >
                {[0, 1].map((idx) => (
                  <div key={idx} aria-hidden="true" className="space-y-1.5">
                    <div
                      className={cn(
                        wsSkeleton,
                        "h-4 w-12 rounded-[var(--um-radius-sm)]",
                      )}
                    />
                    <div
                      className={cn(
                        wsSkeleton,
                        "h-3.5 w-4/5 rounded-[var(--um-radius-sm)]",
                      )}
                    />
                  </div>
                ))}
              </div>
            ) : revisions.length === 0 ? (
              <p className="py-3 text-xs text-[var(--um-ink-muted)]">
                {t("workspace.notes.revisions.empty")}
              </p>
            ) : (
              revisions.map((rev) => (
                <div
                  key={rev.id}
                  data-testid={`note-revision-${rev.id}`}
                  className="space-y-1.5 border-b border-[var(--um-border)] py-3 last:border-b-0"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={wsBadgeNeutral}>v{rev.version}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid={`note-restore-revision-${rev.id}`}
                      onClick={() => void onRestore(rev.id)}
                      className={cn(BTN_SECONDARY, "h-7 px-2.5 text-[11.5px]")}
                    >
                      <RotateCcw className="h-3 w-3" />
                      {t("workspace.notes.revisions.restore")}
                    </Button>
                  </div>
                  <p className="truncate text-[13px] font-medium text-[var(--um-ink)]">
                    {rev.title}
                  </p>
                  {rev.editor_email && (
                    <p className="truncate text-[11.5px] text-[var(--um-ink-muted)]">
                      {rev.editor_email}
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex-1 overflow-auto px-4 py-1">
              {loadingComments ? (
                <div
                  aria-label={t("workspace.notes.comments.loading")}
                  className="space-y-3 py-3"
                >
                  {[0, 1].map((idx) => (
                    <div key={idx} aria-hidden="true" className="space-y-1.5">
                      <div
                        className={cn(
                          wsSkeleton,
                          "h-3 w-28 rounded-[var(--um-radius-sm)]",
                        )}
                      />
                      <div
                        className={cn(
                          wsSkeleton,
                          "h-3.5 w-full rounded-[var(--um-radius-sm)]",
                        )}
                      />
                    </div>
                  ))}
                </div>
              ) : comments.length === 0 ? (
                <p className="py-3 text-xs text-[var(--um-ink-muted)]">
                  {t("workspace.notes.comments.empty")}
                </p>
              ) : (
                comments.map((comment) => (
                  <div
                    key={comment.id}
                    data-testid={`note-comment-${comment.id}`}
                    className="group space-y-1 border-b border-[var(--um-border)] py-3 last:border-b-0"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[11.5px] font-medium text-[var(--um-ink-secondary)]">
                        {comment.author_email ||
                          t("workspace.notes.comments.anonymous")}
                      </span>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        data-testid={`note-comment-delete-${comment.id}`}
                        aria-label={t("action.delete")}
                        onClick={() => onDeleteComment(comment)}
                        className={cn(
                          ICON_GHOST,
                          "h-6 w-6 hover:text-[var(--um-danger-strong)]",
                        )}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                    <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--um-ink)]">
                      {comment.body}
                    </p>
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => void onAddComment(e)}
              className="flex items-center gap-1.5 border-t border-[var(--um-border)] bg-[var(--um-surface-subtle)] p-3"
            >
              <Input
                data-testid="note-comment-input"
                value={commentBody}
                onChange={(e) => onCommentBody(e.target.value)}
                placeholder={t("workspace.notes.comments.placeholder")}
                className={cn(FIELD_SM, "flex-1 text-xs")}
              />
              <Button
                type="submit"
                size="icon"
                data-testid="note-comment-submit"
                aria-label={t("workspace.notes.comments.send")}
                className={cn(BTN_PRIMARY, "h-8 w-8 shrink-0 px-0")}
              >
                <Send className="h-3.5 w-3.5" />
              </Button>
            </form>
          </div>
        )}
      </aside>
    </>
  );
}
