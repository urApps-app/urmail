export interface OrgDepartment {
  id: number;
  parent_id?: number | null;
  name: string;
  slug: string;
  sort_order: number;
  manager_mailbox_id?: number | null;
  manager_email?: string | null;
  member_count?: number;
}

export interface DepartmentMember {
  department_id: number;
  mailbox_id: number;
  email: string;
  display_name?: string;
  is_primary?: boolean;
  title?: string;
}

export interface OrgGroup {
  id: number;
  name: string;
  slug: string;
  description?: string;
  alias_email?: string | null;
  sync_alias: boolean;
  member_count?: number;
}

export interface GroupMember {
  group_id: number;
  mailbox_id: number;
  email: string;
  display_name?: string;
  role: "member" | "owner";
}

export interface MailboxOption {
  id: number;
  email: string;
  display_name?: string;
}

export type DirectoryVisibilityPolicy = "all" | "domain" | "department";

export interface DepartmentNode extends OrgDepartment {
  depth: number;
}

export const CONSOLE_CARD_CLASS =
  "border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]";

export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function flattenDepartmentTree(
  departments: OrgDepartment[],
): DepartmentNode[] {
  const byParent = new Map<number | null, OrgDepartment[]>();
  const ids = new Set(departments.map((d) => d.id));
  for (const dept of departments) {
    const parentKey =
      dept.parent_id && ids.has(dept.parent_id) && dept.parent_id !== dept.id
        ? dept.parent_id
        : null;
    const list = byParent.get(parentKey) ?? [];
    list.push(dept);
    byParent.set(parentKey, list);
  }
  for (const list of byParent.values()) {
    list.sort(
      (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name),
    );
  }

  const result: DepartmentNode[] = [];
  const visited = new Set<number>();
  const walk = (parentId: number | null, depth: number) => {
    const children = byParent.get(parentId) ?? [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      result.push({ ...child, depth });
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  return result;
}
