import { useRef, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeft,
  Columns,
  Eye,
  History,
  ImagePlus,
  MessageSquare,
  Pencil,
  Save,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkspaceUIActions } from "@/features/workspace/ui-actions";
import { vellumTag } from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import {
  BTN_GHOST,
  BTN_GHOST_ACTIVE,
  BTN_PRIMARY,
  ICON_GHOST,
  SEGMENT_ACTIVE,
  SEGMENT_BASE,
  type EditorMode,
  type SidePanel,
} from "./notes-chrome";

export interface NotesToolbarProps {
  editorMode: EditorMode;
  sidePanel: SidePanel;
  noteId: number;
  version: number;
  isDirty: boolean;
  saving: boolean;
  uploading: boolean;
  onEditorMode: (mode: EditorMode) => void;
  onToggleRevisions: () => void;
  onToggleComments: () => void;
  onBack: () => void;
  onUploadImage: (event: ChangeEvent<HTMLInputElement>) => void;
  onSave: () => void;
  onDelete: () => void;
}

export function NotesToolbar({
  editorMode,
  sidePanel,
  noteId,
  version,
  isDirty,
  saving,
  uploading,
  onEditorMode,
  onToggleRevisions,
  onToggleComments,
  onBack,
  onUploadImage,
  onSave,
  onDelete,
}: NotesToolbarProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="flex shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-[var(--um-border)] px-3 py-2 md:px-4">
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={t("workspace.notes.spaces_title")}
        onClick={onBack}
        className={cn(ICON_GHOST, "shrink-0 md:hidden")}
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>

      <div className="inline-flex shrink-0 rounded-full border border-[var(--um-border-strong)] bg-[var(--um-surface)] p-0.5">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={editorMode === "edit"}
          data-testid="notes-mode-edit"
          onClick={() => onEditorMode("edit")}
          className={cn(SEGMENT_BASE, editorMode === "edit" && SEGMENT_ACTIVE)}
        >
          <Pencil className="h-3 w-3" />
          <span className="hidden sm:inline">
            {t("workspace.notes.mode.edit")}
          </span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={editorMode === "split"}
          data-testid="notes-mode-split"
          onClick={() => onEditorMode("split")}
          className={cn(SEGMENT_BASE, editorMode === "split" && SEGMENT_ACTIVE)}
        >
          <Columns className="h-3 w-3" />
          <span className="hidden sm:inline">
            {t("workspace.notes.mode.split")}
          </span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={editorMode === "preview"}
          data-testid="notes-mode-preview"
          onClick={() => onEditorMode("preview")}
          className={cn(
            SEGMENT_BASE,
            editorMode === "preview" && SEGMENT_ACTIVE,
          )}
        >
          <Eye className="h-3 w-3" />
          <span className="hidden sm:inline">
            {t("workspace.notes.mode.preview")}
          </span>
        </Button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        data-testid="note-image-input"
        onChange={(e) => void onUploadImage(e)}
        className="hidden"
      />
      <Button
        type="button"
        size="sm"
        variant="ghost"
        data-testid="note-upload-image-btn"
        disabled={uploading}
        onClick={() => fileInputRef.current?.click()}
        aria-label={t("workspace.notes.action.upload_image")}
        title={t("workspace.notes.action.upload_image")}
        className={cn(BTN_GHOST, "shrink-0")}
      >
        <ImagePlus className="h-3.5 w-3.5" />
        <span className="hidden xl:inline">
          {t("workspace.notes.action.upload_image")}
        </span>
      </Button>

      <WorkspaceUIActions
        point="notes.editor.toolbar"
        context={{ note_id: noteId }}
      />

      <Button
        type="button"
        size="sm"
        variant="ghost"
        data-testid="note-revisions-btn"
        aria-pressed={sidePanel === "revisions"}
        aria-label={t("workspace.notes.action.revisions")}
        title={t("workspace.notes.action.revisions")}
        onClick={onToggleRevisions}
        className={cn(
          BTN_GHOST,
          "shrink-0",
          sidePanel === "revisions" && BTN_GHOST_ACTIVE,
        )}
      >
        <History className="h-3.5 w-3.5" />
        <span className="hidden xl:inline">
          {t("workspace.notes.action.revisions")}
        </span>
      </Button>

      <Button
        type="button"
        size="sm"
        variant="ghost"
        data-testid="note-comments-btn"
        aria-pressed={sidePanel === "comments"}
        aria-label={t("workspace.notes.action.comments")}
        title={t("workspace.notes.action.comments")}
        onClick={onToggleComments}
        className={cn(
          BTN_GHOST,
          "shrink-0",
          sidePanel === "comments" && BTN_GHOST_ACTIVE,
        )}
      >
        <MessageSquare className="h-3.5 w-3.5" />
        <span className="hidden xl:inline">
          {t("workspace.notes.action.comments")}
        </span>
      </Button>

      <div className="ml-auto flex shrink-0 items-center gap-2 pl-2">
        <span className={cn(vellumTag, "hidden tabular-nums sm:inline-flex")}>
          v{version}
        </span>
        {isDirty && !saving && (
          <span
            data-testid="note-unsaved-dot"
            role="img"
            aria-label={t("site_workbench.unsaved")}
            title={t("site_workbench.unsaved")}
            className="h-2 w-2 shrink-0 rounded-full bg-[var(--um-ink-muted)]"
          />
        )}
        <Button
          type="button"
          size="sm"
          data-testid="note-save-btn"
          aria-label={saving ? t("action.saving") : t("action.save")}
          disabled={saving}
          onClick={onSave}
          className={BTN_PRIMARY}
        >
          <Save className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">
            {saving ? t("action.saving") : t("action.save")}
          </span>
        </Button>

        <Button
          type="button"
          size="icon"
          variant="ghost"
          data-testid="note-delete-btn"
          aria-label={t("action.delete")}
          onClick={onDelete}
          className={cn(ICON_GHOST, "hover:text-[var(--um-danger-strong)]")}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
