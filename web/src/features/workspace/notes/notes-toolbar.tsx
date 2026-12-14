import { useMemo, useRef, type ChangeEvent } from "react";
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
import {
  WorkspaceSegmentedControl,
  type WorkspaceSegmentedOption,
} from "@/features/workspace/components/segmented-control";
import { wsBadgeNeutral } from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import {
  BTN_GHOST,
  BTN_GHOST_ACTIVE,
  BTN_PRIMARY,
  ICON_GHOST,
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

  const modeOptions = useMemo<readonly WorkspaceSegmentedOption<EditorMode>[]>(
    () => [
      {
        value: "edit",
        label: t("workspace.notes.mode.edit"),
        icon: <Pencil className="h-3.5 w-3.5" />,
        ariaLabel: t("workspace.notes.mode.edit"),
        testId: "notes-mode-edit",
      },
      {
        value: "split",
        label: t("workspace.notes.mode.split"),
        icon: <Columns className="h-3.5 w-3.5" />,
        ariaLabel: t("workspace.notes.mode.split"),
        testId: "notes-mode-split",
      },
      {
        value: "preview",
        label: t("workspace.notes.mode.preview"),
        icon: <Eye className="h-3.5 w-3.5" />,
        ariaLabel: t("workspace.notes.mode.preview"),
        testId: "notes-mode-preview",
      },
    ],
    [t],
  );

  return (
    <div
      data-testid="notes-toolbar"
      className="flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1.5 border-b border-[var(--um-border)] bg-[var(--um-surface)] px-3 py-2 md:h-12 md:flex-nowrap md:gap-2 md:px-4 md:py-0"
    >
      {/* Primary mobile row left: back + sliding mode segmented control */}
      <div className="order-1 flex min-w-0 items-center gap-1.5">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={t("workspace.notes.spaces_title")}
          onClick={onBack}
          className={cn(
            ICON_GHOST,
            "shrink-0 max-md:min-h-11 max-md:min-w-11 md:hidden",
          )}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>

        <WorkspaceSegmentedControl
          value={editorMode}
          onValueChange={onEditorMode}
          options={modeOptions}
          size="sm"
          ariaLabel={t("workspace.notes.mode.split")}
          className="shrink-0 max-md:h-11 max-sm:[&_button]:px-2"
        />
      </div>

      {/* Secondary tools: inline on desktop, clean wrapped row on 390px mobile */}
      <div className="order-3 flex w-full flex-wrap items-center gap-1 border-t border-[var(--um-border-subtle)] pt-1.5 md:order-2 md:w-auto md:flex-nowrap md:border-l md:border-t-0 md:border-[var(--um-border)] md:pl-2 md:pt-0">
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
          className={cn(
            BTN_GHOST,
            "shrink-0 max-md:min-h-11 max-md:min-w-11 max-md:px-2.5",
          )}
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
            "shrink-0 max-md:min-h-11 max-md:min-w-11 max-md:px-2.5",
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
            "shrink-0 max-md:min-h-11 max-md:min-w-11 max-md:px-2.5",
            sidePanel === "comments" && BTN_GHOST_ACTIVE,
          )}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">
            {t("workspace.notes.action.comments")}
          </span>
        </Button>
      </div>

      {/* Primary actions right: version, unsaved dot, save CTA, delete */}
      <div className="order-2 ml-auto flex shrink-0 items-center gap-1.5 md:order-3 md:gap-2">
        <span className={cn(wsBadgeNeutral, "hidden sm:inline-flex")}>
          v{version}
        </span>
        {isDirty && !saving && (
          <span
            data-testid="note-unsaved-dot"
            role="img"
            aria-label={t("site_workbench.unsaved")}
            title={t("site_workbench.unsaved")}
            className="h-2 w-2 shrink-0 rounded-full bg-[var(--um-warning-text)]"
          />
        )}
        <Button
          type="button"
          size="sm"
          data-testid="note-save-btn"
          aria-label={saving ? t("action.saving") : t("action.save")}
          disabled={saving}
          onClick={onSave}
          className={cn(
            BTN_PRIMARY,
            "max-md:min-h-11 max-md:min-w-11 max-sm:px-2.5",
          )}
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
          className={cn(
            ICON_GHOST,
            "max-md:min-h-11 max-md:min-w-11 hover:text-[var(--um-danger-strong)]",
          )}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
