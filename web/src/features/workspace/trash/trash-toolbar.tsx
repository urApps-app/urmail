import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { TrashKind } from "../sync/sync-types";

const TABS: TrashKind[] = ["event", "contact"];

export const TAB_KEYS: Record<TrashKind, string> = {
  event: "workspace.trash.tab_event",
  contact: "workspace.trash.tab_contact",
};

export interface TrashToolbarProps {
  kind: TrashKind;
  onKindChange: (kind: TrashKind) => void;
  search: string;
  onSearchChange: (value: string) => void;
}

/** Kind tabs and search. Clearing search on tab change stays in the page callback. */
export function TrashToolbar({
  kind,
  onKindChange,
  search,
  onSearchChange,
}: TrashToolbarProps) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div
        role="tablist"
        aria-label={t("workspace.trash.tabs_aria")}
        className="flex gap-1"
      >
        {TABS.map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={kind === value}
            tabIndex={kind === value ? 0 : -1}
            onClick={() => onKindChange(value)}
            className={cn(
              "rounded-lg px-3 py-1.5 text-[13px] transition-colors",
              kind === value
                ? "bg-[var(--um-nav-active)] font-semibold text-[var(--um-ink)]"
                : "text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)]",
            )}
          >
            {t(TAB_KEYS[value])}
          </button>
        ))}
      </div>
      <Input
        type="search"
        value={search}
        onChange={(event) => onSearchChange(event.target.value)}
        placeholder={t("workspace.trash.search_placeholder")}
        aria-label={t("workspace.trash.search_placeholder")}
        maxLength={200}
        className="h-9 w-full max-w-xs"
      />
    </div>
  );
}
