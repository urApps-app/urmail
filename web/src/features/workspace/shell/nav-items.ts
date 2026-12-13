import {
  Blocks,
  BookUser,
  Calendar,
  CheckSquare,
  FileText,
  Home,
  Mail,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  id: string;
  to: string;
  labelKey: string;
  icon: LucideIcon;
  exact?: boolean;
  matchPrefixes?: string[];
}

export const WORKSPACE_NAV_ITEMS: NavItem[] = [
  {
    id: "home",
    to: "/workspace",
    labelKey: "workspace.nav.home",
    icon: Home,
    exact: true,
  },
  {
    id: "mail",
    to: "/workspace/mail",
    labelKey: "workspace.nav.mail",
    icon: Mail,
  },
  {
    id: "calendar",
    to: "/workspace/calendar",
    labelKey: "workspace.nav.calendar",
    icon: Calendar,
  },
  {
    id: "tasks",
    to: "/workspace/tasks",
    labelKey: "workspace.nav.tasks",
    icon: CheckSquare,
  },
  {
    id: "notes",
    to: "/workspace/notes",
    labelKey: "workspace.nav.notes",
    icon: FileText,
  },
  {
    id: "contacts",
    to: "/workspace/contacts",
    labelKey: "workspace.nav.contacts",
    icon: BookUser,
    matchPrefixes: ["/workspace/contacts", "/workspace/directory"],
  },
  {
    id: "apps",
    to: "/workspace/apps",
    labelKey: "workspace.nav.apps",
    icon: Blocks,
    matchPrefixes: ["/workspace/apps", "/workspace/mcp-confirmations"],
  },
];

/** Routes that force the icon rail without writing the saved preference. */
export const RAIL_PREFIXES = [
  "/workspace/mail",
  "/workspace/calendar",
  "/workspace/notes",
  "/workspace/contacts",
  "/workspace/directory",
  "/workspace/settings",
] as const;

export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.exact) {
    return pathname === item.to || pathname === `${item.to}/`;
  }
  return (item.matchPrefixes ?? [item.to]).some((prefix) =>
    pathname.startsWith(prefix),
  );
}

export function formatBadgeCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}
