import { memo } from "react";
import { useTranslation } from "react-i18next";
import { FolderPlus, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  vellumNavItem,
  vellumNavItemActive,
  vellumTag,
} from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import { formatH23Date } from "@/lib/format-h23";
import { BTN_GHOST, BTN_PRIMARY } from "./notes-chrome";
import type { NoteSpace, WorkspaceNote } from "./types";

/** 笔记数超过该值才对屏外条目启用 content-visibility。 */
const NOTE_LIST_SKIP_OFFSCREEN_MIN = 60;

interface NoteListItemProps {
  note: WorkspaceNote;
  active: boolean;
  untitledLabel: string;
  onSelect: (note: WorkspaceNote) => void;
  /** 长列表时屏外条目跳过样式 / 布局 / 绘制（小列表保持像素级不变）。 */
  skipOffscreen: boolean;
}

/** 笔记列表项：memo 化，编辑正文 / 标题时不会重渲染几百个条目。 */
const NoteListItem = memo(function NoteListItem({
  note,
  active,
  untitledLabel,
  onSelect,
  skipOffscreen,
}: NoteListItemProps) {
  return (
    <button
      type="button"
      data-testid={`note-item-${note.id}`}
      aria-current={active ? "true" : undefined}
      onClick={() => onSelect(note)}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
        active
          ? "border-[var(--um-border)] bg-[var(--um-surface)] shadow-[var(--um-shadow-card)]"
          : "border-transparent hover:bg-[var(--um-row-hover)]",
        skipOffscreen &&
          "[contain-intrinsic-size:auto_62px] [content-visibility:auto]",
      )}
    >
      <span
        className={cn(
          "truncate text-[13.5px] text-[var(--um-ink)]",
          active ? "font-semibold" : "font-medium",
        )}
      >
        {note.title || untitledLabel}
      </span>
      <span className="truncate text-[11.5px] tabular-nums text-[var(--um-ink-muted)]">
        {formatH23Date(note.updated_at)}
      </span>
    </button>
  );
});

export interface NotesSidebarProps {
  spaces: NoteSpace[];
  notes: WorkspaceNote[];
  selectedSpaceId: number | null;
  selectedNoteId: number | null;
  loadingSpaces: boolean;
  loadingNotes: boolean;
  creatingNote: boolean;
  untitledLabel: string;
  mobileDetailOpen: boolean;
  onSelectSpace: (spaceId: number) => void;
  onSelectNote: (note: WorkspaceNote) => void;
  onCreateNote: () => void;
  onNewSpace: () => void;
  onRenameSpace: (space: NoteSpace) => void;
  onDeleteSpace: (space: NoteSpace) => void;
}

export function NotesSidebar({
  spaces,
  notes,
  selectedSpaceId,
  selectedNoteId,
  loadingSpaces,
  loadingNotes,
  creatingNote,
  untitledLabel,
  mobileDetailOpen,
  onSelectSpace,
  onSelectNote,
  onCreateNote,
  onNewSpace,
  onRenameSpace,
  onDeleteSpace,
}: NotesSidebarProps) {
  const { t } = useTranslation();
  const skipOffscreen = notes.length > NOTE_LIST_SKIP_OFFSCREEN_MIN;

  return (
    <aside
      data-testid="notes-sidebar"
      className={cn(
        "min-h-0 w-full shrink-0 flex-col bg-[var(--um-ground)] md:flex md:w-72 md:border-r md:border-[var(--um-border)]",
        mobileDetailOpen ? "hidden" : "flex",
      )}
    >
      <div className="flex items-center justify-between px-4 pb-1.5 pt-4">
        <span className="text-xs font-medium tracking-[0.02em] text-[var(--um-ink-muted)]">
          {t("workspace.notes.spaces_title")}
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="notes-new-space-btn"
          onClick={onNewSpace}
          className={cn(BTN_GHOST, "h-7 px-2")}
        >
          <FolderPlus className="h-3.5 w-3.5" />
          {t("workspace.notes.action.new_space")}
        </Button>
      </div>

      <div
        data-testid="notes-spaces-list"
        className="max-h-48 space-y-0.5 overflow-auto border-b border-[var(--um-border)] px-2 pb-3"
      >
        {loadingSpaces ? (
          <p className="px-2 py-1 text-xs text-[var(--um-ink-muted)]">
            {t("workspace.notes.loading_spaces")}
          </p>
        ) : spaces.length === 0 ? (
          <p className="px-2 py-1 text-xs text-[var(--um-ink-muted)]">
            {t("workspace.notes.empty_spaces")}
          </p>
        ) : (
          spaces.map((space) => {
            const active = space.id === selectedSpaceId;
            return (
              <div
                key={space.id}
                className={cn(
                  vellumNavItem,
                  "group gap-1 py-1 pr-1",
                  active && vellumNavItemActive,
                )}
              >
                <button
                  type="button"
                  data-testid={`note-space-item-${space.id}`}
                  onClick={() => onSelectSpace(space.id)}
                  className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                >
                  <span className="truncate">{space.name}</span>
                  <span className={cn(vellumTag, "shrink-0 text-[10px]")}>
                    {t(`workspace.notes.visibility.${space.visibility}`)}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid={`note-space-rename-${space.id}`}
                  aria-label={t("workspace.notes.action.rename_space")}
                  title={t("workspace.notes.action.rename_space")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRenameSpace(space);
                  }}
                  className="shrink-0 rounded-md p-1.5 text-[var(--um-ink-muted)] opacity-100 transition-opacity hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] md:opacity-0 md:group-hover:opacity-100"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  data-testid={`note-space-delete-${space.id}`}
                  aria-label={t("workspace.notes.action.delete_space")}
                  title={t("workspace.notes.action.delete_space")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteSpace(space);
                  }}
                  className="shrink-0 rounded-md p-1.5 text-[var(--um-ink-muted)] opacity-100 transition-opacity hover:bg-[var(--um-row-hover)] hover:text-[var(--um-danger-strong)] focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] md:opacity-0 md:group-hover:opacity-100"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })
        )}
      </div>

      <div className="flex items-center justify-between px-4 pb-1.5 pt-3.5">
        <span className="text-xs font-medium tracking-[0.02em] text-[var(--um-ink-muted)]">
          {t("workspace.notes.notes_list_title")}
        </span>
        <Button
          type="button"
          size="sm"
          data-testid="notes-new-note-btn"
          disabled={!selectedSpaceId || creatingNote}
          onClick={onCreateNote}
          className={cn(BTN_PRIMARY, "h-7 px-2.5")}
        >
          <Plus className="h-3.5 w-3.5" />
          {t("workspace.notes.action.new_note")}
        </Button>
      </div>

      <div
        data-testid="notes-list"
        className="flex-1 space-y-1 overflow-auto px-2 pb-4 pt-1"
      >
        {loadingNotes ? (
          <p className="px-2 py-2 text-xs text-[var(--um-ink-muted)]">
            {t("workspace.notes.loading_notes")}
          </p>
        ) : notes.length === 0 ? (
          <p className="px-2 py-2 text-xs text-[var(--um-ink-muted)]">
            {t("workspace.notes.empty_notes")}
          </p>
        ) : (
          notes.map((note) => (
            <NoteListItem
              key={note.id}
              note={note}
              active={note.id === selectedNoteId}
              untitledLabel={untitledLabel}
              onSelect={onSelectNote}
              skipOffscreen={skipOffscreen}
            />
          ))
        )}
      </div>
    </aside>
  );
}
