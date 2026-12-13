import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useRef, useState } from "react";
import {
  Calendar,
  Check,
  CheckSquare,
  FileText,
  PenSquare,
  Plus,
  SlidersHorizontal,
} from "lucide-react";
import {
  vellumEyebrow,
  vellumPageTitle,
} from "@/features/workspace/components/vellum";
import { toast } from "@/components/ui/toast";
import { useDismissable } from "@/hooks/use-dismissable";
import { cn } from "@/lib/utils";
import { POPOUT_BLOCKED_COMPOSE_KEY, useMailEntry } from "../popout-entry";
import { btnPrimary, btnSecondary } from "./home-widget-chrome";

export function HomeHeader({
  eyebrow,
  greeting,
  canNewTask,
  canNewNote,
  editing,
  onToggleEdit,
}: {
  eyebrow: string;
  greeting: string;
  canNewTask: boolean;
  canNewNote: boolean;
  editing: boolean;
  onToggleEdit: () => void;
}) {
  const { t } = useTranslation();
  const [newOpen, setNewOpen] = useState(false);
  const { openCompose } = useMailEntry();
  const newMenuRef = useRef<HTMLDivElement>(null);
  const newTriggerRef = useRef<HTMLButtonElement>(null);
  // F10: outside click and Escape close the menu and return focus to the
  // trigger instead of leaving focus on <body>.
  useDismissable(newOpen, newMenuRef, () => setNewOpen(false), newTriggerRef);
  return (
    <header className="flex flex-col gap-4 border-b border-[var(--um-border)] pb-[18px] sm:flex-row sm:items-end sm:justify-between motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 duration-200">
      <div className="min-w-0">
        <p className={cn(vellumEyebrow, "mb-1 tabular-nums")}>{eyebrow}</p>
        <h1
          data-testid="workspace-home-greeting"
          className={cn(vellumPageTitle, "truncate")}
        >
          {greeting}
        </h1>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <Link
          to="/workspace/popout/compose"
          data-testid="quick-action-compose"
          className={btnPrimary}
          onClick={(event) => {
            const result = openCompose(event);
            if (result === "blocked") {
              toast({
                title: t(POPOUT_BLOCKED_COMPOSE_KEY, {
                  defaultValue:
                    "Allow pop-up windows to open the composer in a new window",
                }),
                variant: "warning",
              });
            }
          }}
        >
          <PenSquare className="h-3.5 w-3.5" />
          {t("workspace.home.quick_compose")}
        </Link>
        <div ref={newMenuRef} className="relative">
          <button
            ref={newTriggerRef}
            type="button"
            data-testid="quick-action-new"
            aria-expanded={newOpen}
            aria-haspopup="menu"
            onClick={() => setNewOpen((open) => !open)}
            className={btnSecondary}
          >
            <Plus className="h-3.5 w-3.5" />
            {t("workspace.home.quick_new")}
          </button>
          <div
            role="menu"
            hidden={!newOpen}
            className="absolute right-0 z-20 mt-1 min-w-40 rounded-lg border border-[var(--um-border)] bg-[var(--um-surface)] p-1 shadow-[var(--um-shadow-card)]"
          >
            {canNewTask && (
              <Link
                to="/workspace/tasks?new=1"
                role="menuitem"
                data-testid="quick-action-task"
                className="flex items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
                onClick={() => setNewOpen(false)}
              >
                <CheckSquare className="h-3.5 w-3.5" />
                {t("workspace.home.quick_new_task")}
              </Link>
            )}
            {canNewNote && (
              <Link
                to="/workspace/notes?new=1"
                role="menuitem"
                data-testid="quick-action-note"
                className="flex items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
                onClick={() => setNewOpen(false)}
              >
                <FileText className="h-3.5 w-3.5" />
                {t("workspace.home.quick_new_note")}
              </Link>
            )}
            <Link
              to="/workspace/calendar?new=1"
              role="menuitem"
              data-testid="quick-action-event"
              className="flex items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
              onClick={() => setNewOpen(false)}
            >
              <Calendar className="h-3.5 w-3.5" />
              {t("workspace.home.quick_new_event")}
            </Link>
          </div>
        </div>
        <button
          type="button"
          data-testid={
            editing ? "save-home-widgets-btn" : "customize-home-widgets-btn"
          }
          aria-pressed={editing}
          onClick={onToggleEdit}
          className={btnSecondary}
        >
          {editing ? (
            <Check className="h-3.5 w-3.5" />
          ) : (
            <SlidersHorizontal className="h-3.5 w-3.5" />
          )}
          {editing
            ? t("workspace.home.done_editing")
            : t("workspace.home.edit_layout")}
        </button>
      </div>
    </header>
  );
}
