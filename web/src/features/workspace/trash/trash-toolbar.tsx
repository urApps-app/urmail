import { useTranslation } from "react-i18next";
import { CalendarDays, UserRound } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { WorkspaceSegmentedControl } from "../components/segmented-control";
import { wsInput } from "../components/vellum";
import type { TrashKind } from "../sync/sync-types";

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
      <WorkspaceSegmentedControl
        role="tablist"
        size="md"
        ariaLabel={t("workspace.trash.tabs_aria")}
        value={kind}
        onValueChange={onKindChange}
        options={[
          {
            value: "event",
            label: t(TAB_KEYS.event),
            icon: <CalendarDays className="h-3.5 w-3.5" />,
          },
          {
            value: "contact",
            label: t(TAB_KEYS.contact),
            icon: <UserRound className="h-3.5 w-3.5" />,
          },
        ]}
      />
      <Input
        type="search"
        value={search}
        onChange={(event) => onSearchChange(event.target.value)}
        placeholder={t("workspace.trash.search_placeholder")}
        aria-label={t("workspace.trash.search_placeholder")}
        maxLength={200}
        className={cn(wsInput, "max-w-xs")}
      />
    </div>
  );
}
