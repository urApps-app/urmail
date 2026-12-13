import { useDeferredValue, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { WorkspaceUIActions } from "@/features/workspace/ui-actions";
import { cn } from "@/lib/utils";
import { MarkdownPreview } from "./markdown-preview";
import type { EditorMode } from "./notes-chrome";

const PREVIEW_DEFER_MIN_CHARS = 8000;

export interface NoteEditorProps {
  editorMode: EditorMode;
  draftTitle: string;
  draftContent: string;
  selectedNoteId: number;
  spaceId: number;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onTitleChange: (value: string) => void;
  onContentChange: (value: string) => void;
}

export function NoteEditor({
  editorMode,
  draftTitle,
  draftContent,
  selectedNoteId,
  spaceId,
  textareaRef,
  onTitleChange,
  onContentChange,
}: NoteEditorProps) {
  const { t } = useTranslation();
  // 预览解析可能很重（长笔记）：用低优先级值，保证打字时输入框先响应。
  const deferredDraftContent = useDeferredValue(draftContent);
  const deferredNoteId = useDeferredValue(selectedNoteId);
  // 仅在同一篇长笔记里连续输入时才延后预览；切换笔记 / 短笔记始终同步。
  const previewContent =
    draftContent.length > PREVIEW_DEFER_MIN_CHARS &&
    deferredNoteId === selectedNoteId
      ? deferredDraftContent
      : draftContent;

  const columnCls =
    editorMode === "split"
      ? "w-full px-6"
      : "mx-auto w-full max-w-[68ch] px-5 md:px-6";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className={cn(columnCls, "shrink-0 pt-6 md:pt-8")}>
        <Input
          data-testid="note-title-input"
          value={draftTitle}
          onChange={(e) => onTitleChange(e.target.value)}
          placeholder={t("workspace.notes.title_placeholder")}
          className="h-auto w-full rounded-none border-0 bg-transparent p-0 text-[26px] font-semibold leading-[1.25] tracking-[-0.025em] text-[var(--um-ink)] shadow-none placeholder:text-[var(--um-ink-muted)] focus-visible:ring-0"
        />
        <div className="mt-4 border-b border-[var(--um-border)]" />
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {(editorMode === "edit" || editorMode === "split") && (
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-auto pb-6 pt-4",
              editorMode === "split" && "border-r border-[var(--um-border)]",
            )}
          >
            <div className={cn(columnCls, "flex min-h-0 flex-1")}>
              <Textarea
                ref={textareaRef}
                data-testid="note-markdown-editor"
                value={draftContent}
                onChange={(e) => onContentChange(e.target.value)}
                placeholder={t("workspace.notes.editor_placeholder")}
                className="h-full min-h-[240px] w-full flex-1 resize-none rounded-none border-0 bg-transparent p-0 text-[15px] leading-[1.78] text-[var(--um-ink)] shadow-none placeholder:text-[var(--um-ink-muted)] focus-visible:ring-0"
              />
            </div>
          </div>
        )}

        {(editorMode === "preview" || editorMode === "split") && (
          <div
            data-testid="note-preview-pane"
            className={cn(
              "min-h-0 flex-1 overflow-auto pb-8 pt-3",
              editorMode === "split" && "bg-[var(--um-surface-subtle)]",
            )}
          >
            <div className={columnCls}>
              <MarkdownPreview
                content={previewContent}
                emptyText={t("workspace.notes.preview_empty")}
              />
            </div>
          </div>
        )}
      </div>
      <div
        data-testid="notes-plugin-sidebar"
        className={cn(columnCls, "shrink-0 pb-3 empty:hidden")}
      >
        <WorkspaceUIActions
          point="notes.note.sidebar"
          display="panel"
          context={{
            note_id: selectedNoteId,
            space_id: spaceId,
          }}
        />
      </div>
    </div>
  );
}
