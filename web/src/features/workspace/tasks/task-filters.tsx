import { Search, User, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { SELECT_CONTENT, type TaskTFn } from "./task-item-shared";

const PILL_SELECT =
  "h-9 rounded-full border-[var(--um-border-strong)] bg-[var(--um-surface)] px-3.5 text-[13px] text-[var(--um-ink)] shadow-none focus-visible:ring-[var(--brand-primary)]";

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
      <div className="relative min-w-[200px] max-w-xs flex-1 max-md:max-w-none">
        <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--um-ink-muted)]" />
        <Input
          data-testid="tasks-search-input"
          value={searchQuery}
          onChange={(e) => onSearchQueryChange(e.target.value)}
          placeholder={t("workspace.tasks.filter.search_placeholder")}
          className="h-9 rounded-full border-[var(--um-border-strong)] bg-[var(--um-surface)] pl-9 text-[13px] text-[var(--um-ink)] shadow-none placeholder:text-[var(--um-ink-muted)] focus-visible:ring-[var(--brand-primary)]"
        />
      </div>

      {viewMode === "list" && (
        <Select value={statusFilter} onValueChange={onStatusFilterChange}>
          <SelectTrigger
            data-testid="tasks-status-filter"
            className={cn(PILL_SELECT, "w-[150px]")}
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
          className={cn(PILL_SELECT, "w-[150px]")}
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

      {assigneeFilter && (
        <span
          data-testid="tasks-assignee-filter-chip"
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--um-border-strong)] bg-[var(--um-surface-muted)] pl-3 pr-2 text-xs text-[var(--um-ink)]"
        >
          <User className="h-3 w-3 text-[var(--um-ink-muted)]" />
          <span>{assigneeFilter}</span>
          <button
            type="button"
            onClick={onClearAssignee}
            aria-label={t("action.clear")}
            className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--um-ink-muted)] transition-colors hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      )}
    </div>
  );
}
