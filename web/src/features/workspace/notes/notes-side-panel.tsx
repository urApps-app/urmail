import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw, Send, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { vellumTag } from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import {
  BTN_SECONDARY,
  FIELD,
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
        data-testid={`notes-panel-${sidePanel}`}
        className="fixed inset-y-0 right-0 z-40 flex w-80 max-w-[85vw] shrink-0 flex-col border-l border-[var(--um-border)] bg-[var(--um-surface)] shadow-[var(--elev-dock)] xl:static xl:z-auto xl:shadow-none"
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--um-border)] px-4 py-3">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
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
              <p className="py-3 text-xs text-[var(--um-ink-muted)]">
                {t("workspace.notes.revisions.loading")}
              </p>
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
                    <span className={cn(vellumTag, "tabular-nums")}>
                      v{rev.version}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid={`note-restore-revision-${rev.id}`}
                      onClick={() => void onRestore(rev.id)}
                      className={cn(BTN_SECONDARY, "h-7 px-2.5 text-[11px]")}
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
                <p className="py-3 text-xs text-[var(--um-ink-muted)]">
                  {t("workspace.notes.comments.loading")}
                </p>
              ) : comments.length === 0 ? (
                <p className="py-3 text-xs text-[var(--um-ink-muted)]">
                  {t("workspace.notes.comments.empty")}
                </p>
              ) : (
                comments.map((comment) => (
                  <div
                    key={comment.id}
                    data-testid={`note-comment-${comment.id}`}
                    className="space-y-1 border-b border-[var(--um-border)] py-3 last:border-b-0"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[11.5px] font-medium text-[var(--um-ink-muted)]">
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
              className="flex items-center gap-1.5 border-t border-[var(--um-border)] p-3"
            >
              <Input
                data-testid="note-comment-input"
                value={commentBody}
                onChange={(e) => onCommentBody(e.target.value)}
                placeholder={t("workspace.notes.comments.placeholder")}
                className={cn(FIELD, "h-8 flex-1 text-xs")}
              />
              <Button
                type="submit"
                size="icon"
                data-testid="note-comment-submit"
                aria-label={t("workspace.notes.comments.send")}
                className="h-8 w-8 shrink-0 rounded-lg bg-[var(--um-cta)] text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-hover)]"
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
