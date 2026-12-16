import { Link } from "react-router-dom";
import { Plus, StickyNote } from "lucide-react";
import { vellumTag } from "@/features/workspace/components/vellum";
import type { CoreHomeWidgetDefinition } from "@/features/workspace/home/workspace-home-widgets";
import type { RecentWorkspaceNote } from "@/features/workspace/notes/api";
import { markNotesNewIntent } from "@/features/workspace/notes/notes-new-intent";
import { formatH23Date } from "@/lib/format-h23";
import { cn } from "@/lib/utils";
import {
  btnSecondary,
  ListSkeleton,
  PaperCard,
  rowLinkClass,
  SectionError,
  WidgetEmptyState,
  type HomeTFn,
} from "./home-widget-chrome";

export function makeNotesWidget(input: {
  notes: RecentWorkspaceNote[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  t: HomeTFn;
}): CoreHomeWidgetDefinition {
  const { notes, loading, error, onRetry, t } = input;
  return {
    id: "core:recent-notes",
    titleKey: "workspace.home.section_recent_notes",
    icon: <StickyNote className="h-3.5 w-3.5" />,
    defaultSize: "1x1",
    defaultEnabled: true,
    defaultConfig: { limit: 5 },
    configSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          title_key: "workspace.home.widget_opt_limit",
          minimum: 1,
          maximum: 20,
          default: 5,
        },
      },
    },
    render: ({ config }) => {
      const limit =
        typeof config.limit === "number" && config.limit > 0
          ? Math.min(20, config.limit)
          : 5;
      const items = notes.slice(0, limit);

      return (
        <PaperCard
          testId="section-recent-notes"
          title={t("workspace.home.section_recent_notes")}
          linkTo="/workspace/notes"
          linkLabel={t("workspace.home.view_all")}
        >
          {loading ? (
            <ListSkeleton rows={3} />
          ) : error ? (
            <SectionError testId="recent-notes-error" onRetry={onRetry} />
          ) : items.length === 0 ? (
            <WidgetEmptyState
              icon={<StickyNote className="h-5 w-5" />}
              title={t("workspace.home.empty_notes")}
              action={
                <Link
                  to="/workspace/notes?new=1"
                  data-testid="empty-notes-new-note-btn"
                  className={btnSecondary}
                  onClick={markNotesNewIntent}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t("workspace.home.quick_new_note")}
                </Link>
              }
            />
          ) : (
            <ul>
              {items.map((note) => (
                <li
                  key={note.id}
                  className="border-b border-[var(--um-border)] last:border-b-0"
                >
                  <Link
                    to={`/workspace/notes?space=${note.space_id}&note=${note.id}`}
                    data-testid={`recent-note-item-${note.id}`}
                    className={cn(
                      rowLinkClass,
                      "items-center justify-between gap-3",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[13.5px] font-medium text-[var(--um-ink)]">
                        {note.title?.trim() ||
                          t("workspace.home.untitled_note")}
                      </span>
                      {note.space_name && (
                        <span className={cn(vellumTag, "shrink-0")}>
                          {note.space_name}
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--um-ink-muted)]">
                      {formatH23Date(note.updated_at)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </PaperCard>
      );
    },
  };
}
