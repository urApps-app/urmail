import { Search, User, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  wsBadgeNeutral,
  wsInputSm,
} from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import { SELECT_CONTENT, type TaskTFn } from "./task-item-shared";

const FILTER_SELECT =
  "h-8 rounded-[var(--um-radius-md)] border-[var(--um-border-strong)] bg-[var(--um-surface)] px-2.5 text-[12.5px] text-[var(--um-ink)] shadow-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] max-md:h-9";

export interface TaskFiltersProps {
  t: TaskTFn;
  viewMode: "list" | "board";
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  statusFilter: string;
  onStatusFilterChange: (value: string) => void;
  scopeFilter: string;
  onScopeFilterChange: (value: string) => void;
  assigneeFilter: string;
  onClearAssignee: () => void;
}

export function TaskFilters({
  t,
  viewMode,
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  scopeFilter,
  onScopeFilterChange,
  assigneeFilter,
  onClearAssignee,
}: TaskFiltersProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative w-full min-w-0 sm:w-auto sm:min-w-[200px] sm:max-w-[260px] sm:flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--um-ink-muted)]" />
        <Input
          data-testid="tasks-search-input"
          value={searchQuery}
          onChange={(e) => onSearchQueryChange(e.target.value)}
          placeholder={t("workspace.tasks.filter.search_placeholder")}
          className={cn(wsInputSm, "w-full pl-8 shadow-none max-md:h-9")}
        />
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
        {viewMode === "list" && (
          <Select value={statusFilter} onValueChange={onStatusFilterChange}>
            <SelectTrigger
              data-testid="tasks-status-filter"
              className={cn(
                FILTER_SELECT,
                "min-w-0 flex-1 sm:w-[136px] sm:flex-none",
              )}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT}>
              <SelectItem value="all">
                {t("workspace.tasks.filter.all_statuses")}
              </SelectItem>
              <SelectItem value="todo">
                {t("workspace.tasks.status.todo")}
              </SelectItem>
              <SelectItem value="in_progress">
                {t("workspace.tasks.status.in_progress")}
              </SelectItem>
              <SelectItem value="done">
                {t("workspace.tasks.status.done")}
              </SelectItem>
              <SelectItem value="archived">
                {t("workspace.tasks.status.archived")}
              </SelectItem>
            </SelectContent>
          </Select>
        )}

        <Select value={scopeFilter} onValueChange={onScopeFilterChange}>
          <SelectTrigger
            data-testid="tasks-scope-filter"
            className={cn(
              FILTER_SELECT,
              "min-w-0 flex-1 sm:w-[136px] sm:flex-none",
            )}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={SELECT_CONTENT}>
            <SelectItem value="all">
              {t("workspace.tasks.filter.all_scopes")}
            </SelectItem>
            <SelectItem value="personal">
              {t("workspace.tasks.scope.personal")}
            </SelectItem>
            <SelectItem value="department">
              {t("workspace.tasks.scope.department")}
            </SelectItem>
            <SelectItem value="group">
              {t("workspace.tasks.scope.group")}
            </SelectItem>
            <SelectItem value="team">
              {t("workspace.tasks.scope.team")}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      {assigneeFilter && (
        <span
          data-testid="tasks-assignee-filter-chip"
          className={cn(
            wsBadgeNeutral,
            "h-8 max-w-full gap-1.5 rounded-[var(--um-radius-md)] border-[var(--um-border-strong)] pl-2.5 pr-1.5 text-xs text-[var(--um-ink)] max-md:h-9",
          )}
        >
          <User className="h-3 w-3 shrink-0 text-[var(--um-ink-muted)]" />
          <span className="truncate">{assigneeFilter}</span>
          <button
            type="button"
            onClick={onClearAssignee}
            aria-label={t("action.clear")}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--um-radius-sm)] text-[var(--um-ink-muted)] transition-colors hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      )}
    </div>
  );
}
