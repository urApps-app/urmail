import { useBuiltinAccess } from "./builtin-access";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  Building2,
  Check,
  CheckSquare,
  ChevronDown,
  Copy,
  FolderTree,
  Mail,
  Search,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import {
  vellumCard,
  vellumNavItem,
  vellumNavItemActive,
  vellumTag,
  wsBadgeNeutral,
  wsBtnQuiet,
  wsBtnSecondarySm,
  wsIconBtn,
  wsInput,
  wsSkeleton,
} from "@/features/workspace/components/vellum";
import { WorkspacePageHeader } from "@/features/workspace/components/workspace-page-header";
import { mailboxRequest } from "@/features/mailbox/mailbox-api";
import { WorkspaceUIActions } from "@/features/workspace/ui-actions";
import {
  mailComposeEntryPath,
  POPOUT_BLOCKED_COMPOSE_KEY,
  useMailEntry,
} from "@/features/workspace/popout-entry";
import { cn } from "@/lib/utils";

export interface DirectoryDepartmentNode {
  id: number;
  parent_id?: number | null;
  name: string;
  slug: string;
  sort_order: number;
  member_count?: number;
  children?: DirectoryDepartmentNode[];
}

export interface DirectoryGroup {
  id: number;
  name: string;
  slug: string;
  description?: string;
  alias_email?: string | null;
  member_count?: number;
}

export interface DirectoryMember {
  mailbox_id: number;
  email?: string;
  address?: string;
  display_name?: string;
  title?: string;
  department_id?: number | null;
  department_name?: string;
  group_ids?: number[];
}

interface FlatDepartmentNode extends DirectoryDepartmentNode {
  depth: number;
}

function flattenTree(nodes: DirectoryDepartmentNode[]): FlatDepartmentNode[] {
  // Support both pre-nested `children` trees and flat `parent_id` arrays.
  const hasNestedChildren = nodes.some(
    (n) => Array.isArray(n.children) && n.children.length > 0,
  );
  if (hasNestedChildren) {
    const out: FlatDepartmentNode[] = [];
    const walk = (list: DirectoryDepartmentNode[], depth: number) => {
      const sorted = [...list].sort(
        (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name),
      );
      for (const item of sorted) {
        out.push({ ...item, depth });
        if (item.children?.length) {
          walk(item.children, depth + 1);
        }
      }
    };
    walk(nodes, 0);
    return out;
  }

  const byParent = new Map<number | null, DirectoryDepartmentNode[]>();
  const ids = new Set(nodes.map((n) => n.id));
  for (const node of nodes) {
    const parentKey =
      node.parent_id && ids.has(node.parent_id) && node.parent_id !== node.id
        ? node.parent_id
        : null;
    const list = byParent.get(parentKey) ?? [];
    list.push(node);
    byParent.set(parentKey, list);
  }
  for (const list of byParent.values()) {
    list.sort(
      (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name),
    );
  }
  const out: FlatDepartmentNode[] = [];
  const visited = new Set<number>();
  const walk = (parentId: number | null, depth: number) => {
    for (const child of byParent.get(parentId) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      out.push({ ...child, depth });
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function initialsFor(name?: string, email?: string): string {
  const source = (name || email || "?").trim();
  const parts = source.split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

/**
 * Resolves primary display label and secondary email line so service mailboxes
 * (where display_name is absent or duplicates the full email address) never
 * print the identical email string on two consecutive lines.
 */
function resolveMemberIdentity(member: DirectoryMember): {
  email: string;
  primaryLabel: string;
  secondaryEmail: string | null;
  avatarSource: string;
} {
  const email = (member.email || member.address || "").trim();
  const rawName = (member.display_name || "").trim();
  const atIdx = email.indexOf("@");
  const localPart = atIdx > 0 ? email.slice(0, atIdx) : "";

  if (!rawName || rawName.toLowerCase() === email.toLowerCase()) {
    if (localPart) {
      return {
        email,
        primaryLabel: localPart,
        secondaryEmail: email,
        avatarSource: localPart,
      };
    }
    return {
      email,
      primaryLabel: email || `#${member.mailbox_id}`,
      secondaryEmail: null,
      avatarSource: email,
    };
  }

  const normalizedName = rawName.toLowerCase();
  const normalizedEmail = email.toLowerCase();
  return {
    email,
    primaryLabel: rawName,
    secondaryEmail: email && normalizedName !== normalizedEmail ? email : null,
    avatarSource: rawName,
  };
}

export function OrgDirectoryView({
  initialMemberId,
  hideHeader = false,
  onClearMemberFilter,
}: {
  initialMemberId?: number;
  hideHeader?: boolean;
  onClearMemberFilter?: () => void;
} = {}) {
  const builtinAccess = useBuiltinAccess();
  const { t } = useTranslation();
  const { openCompose } = useMailEntry();
  const [selectedDeptId, setSelectedDeptId] = useState<number | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMemberId, setActiveMemberId] = useState<number | undefined>(
    initialMemberId,
  );
  const [selectedMemberId, setSelectedMemberId] = useState<number | undefined>(
    initialMemberId,
  );
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);

  useEffect(() => {
    setActiveMemberId(initialMemberId);
    if (initialMemberId !== undefined) {
      setSelectedMemberId(initialMemberId);
    }
  }, [initialMemberId]);

  const handleClearMemberFilter = () => {
    setActiveMemberId(undefined);
    setSelectedMemberId(undefined);
    onClearMemberFilter?.();
  };

  const { data: treeData, isLoading: treeLoading } = useQuery({
    queryKey: ["workspace", "directory", "tree"],
    queryFn: ({ signal }) =>
      mailboxRequest<{ departments?: DirectoryDepartmentNode[] }>(
        "/api/v1/mailbox/directory/tree",
        { signal },
      ),
  });

  const { data: groupsData, isLoading: groupsLoading } = useQuery({
    queryKey: ["workspace", "directory", "groups"],
    queryFn: ({ signal }) =>
      mailboxRequest<{ groups?: DirectoryGroup[] }>(
        "/api/v1/mailbox/directory/groups",
        { signal },
      ),
  });

  const membersUrl = useMemo(() => {
    const qs = new URLSearchParams();
    if (selectedDeptId !== null)
      qs.set("department_id", String(selectedDeptId));
    if (selectedGroupId !== null) qs.set("group_id", String(selectedGroupId));
    if (searchQuery.trim()) qs.set("q", searchQuery.trim());
    const query = qs.toString();
    return query
      ? `/api/v1/mailbox/directory/members?${query}`
      : "/api/v1/mailbox/directory/members";
  }, [selectedDeptId, selectedGroupId, searchQuery]);

  const {
    data: membersData,
    isLoading: membersLoading,
    error: membersError,
  } = useQuery({
    queryKey: [
      "workspace",
      "directory",
      "members",
      selectedDeptId,
      selectedGroupId,
      searchQuery.trim(),
    ],
    queryFn: ({ signal }) =>
      mailboxRequest<{ members?: DirectoryMember[] }>(membersUrl, { signal }),
  });

  const flatDepartments = useMemo(
    () => flattenTree(treeData?.departments ?? []),
    [treeData?.departments],
  );
  const groups = useMemo(() => groupsData?.groups ?? [], [groupsData?.groups]);

  const focusedMember = useMemo(
    () =>
      activeMemberId !== undefined
        ? (membersData?.members ?? []).find(
            (m) => m.mailbox_id === activeMemberId,
          )
        : undefined,
    [membersData?.members, activeMemberId],
  );

  const selectedMember = useMemo(
    () =>
      selectedMemberId !== undefined
        ? (membersData?.members ?? []).find(
            (m) => m.mailbox_id === selectedMemberId,
          )
        : undefined,
    [membersData?.members, selectedMemberId],
  );

  const filteredMembers = useMemo(() => {
    const list = (membersData?.members ?? []).filter(
      (member) => !activeMemberId || member.mailbox_id === activeMemberId,
    );
    const q = searchQuery.trim().toLowerCase();
    return list.filter((member) => {
      if (
        selectedDeptId !== null &&
        member.department_id !== undefined &&
        member.department_id !== selectedDeptId
      ) {
        return false;
      }
      if (
        selectedGroupId !== null &&
        Array.isArray(member.group_ids) &&
        !member.group_ids.includes(selectedGroupId)
      ) {
        return false;
      }
      if (!q) return true;
      const email = (member.email || member.address || "").toLowerCase();
      return (
        (member.display_name ?? "").toLowerCase().includes(q) ||
        email.includes(q) ||
        (member.title ?? "").toLowerCase().includes(q) ||
        (member.department_name ?? "").toLowerCase().includes(q)
      );
    });
  }, [
    membersData?.members,
    searchQuery,
    selectedDeptId,
    selectedGroupId,
    activeMemberId,
  ]);

  const handleSelectDept = (deptId: number | null) => {
    setSelectedDeptId(deptId);
    if (deptId !== null) {
      setSelectedGroupId(null);
    }
    setMobileFiltersOpen(false);
  };

  const handleSelectGroup = (groupId: number | null) => {
    setSelectedGroupId((prev) => (prev === groupId ? null : groupId));
    if (groupId !== null) {
      setSelectedDeptId(null);
    }
    setMobileFiltersOpen(false);
  };

  const activeFilterLabel = useMemo(() => {
    if (selectedDeptId !== null) {
      return (
        flatDepartments.find((d) => d.id === selectedDeptId)?.name ??
        t("workspace.directory.departments", { defaultValue: "组织部门" })
      );
    }
    if (selectedGroupId !== null) {
      return (
        groups.find((g) => g.id === selectedGroupId)?.name ??
        t("workspace.directory.groups", { defaultValue: "协作群组" })
      );
    }
    return t("workspace.directory.all_members", { defaultValue: "全部同事" });
  }, [selectedDeptId, selectedGroupId, flatDepartments, groups, t]);

  const handleCopyEmail = async (email: string) => {
    try {
      await navigator.clipboard?.writeText(email);
      setCopiedEmail(email);
      window.setTimeout(() => setCopiedEmail(null), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  const sectionLabel =
    "mb-1.5 flex items-center gap-2 px-2.5 text-[11.5px] font-medium tracking-[0.03em] text-[var(--um-ink-muted)]";
  const countText =
    "ml-2 shrink-0 text-[11.5px] tabular-nums text-[var(--um-ink-muted)]";
  const secondaryAction = cn(
    wsBtnSecondarySm,
    "flex-1 shadow-none sm:flex-none",
  );
  const avatarClass =
    "flex shrink-0 items-center justify-center rounded-full border border-[var(--um-border)] bg-[var(--um-surface-muted)] font-semibold text-[var(--um-ink-secondary)]";

  const searchBox = (
    <div className="relative w-full sm:w-80">
      <Search className="pointer-events-none absolute left-2.5 top-[10px] h-4 w-4 text-[var(--um-ink-muted)]" />
      <Input
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        placeholder={t("workspace.directory.search_placeholder", {
          defaultValue: "搜索姓名、邮箱、职位或部门...",
        })}
        className={cn(wsInput, "pl-8 pr-8 shadow-none")}
      />
      {searchQuery && (
        <button
          type="button"
          aria-label={t("action.clear")}
          onClick={() => setSearchQuery("")}
          className="touch-target absolute right-2 top-2 inline-flex h-5 w-5 items-center justify-center rounded text-[var(--um-ink-muted)] hover:text-[var(--um-ink)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );

  const detailMember = selectedMember ?? focusedMember;
  const detailIdentity = detailMember
    ? resolveMemberIdentity(detailMember)
    : null;

  return (
    <div
      data-testid="workspace-org-directory"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--um-ground)] lg:flex-row"
    >
      {/* Mobile collapsible department/group bar (keeps member list above the fold on 390px) */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--um-border)] bg-[var(--um-sidebar)] px-3 py-2 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileFiltersOpen((open) => !open)}
          aria-expanded={mobileFiltersOpen}
          className="ws-press flex min-h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-[var(--um-radius-md)] px-2 text-left text-[13px] font-medium text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <FolderTree className="h-3.5 w-3.5 shrink-0 text-[var(--um-ink-muted)]" />
            <span className="truncate">{activeFilterLabel}</span>
          </span>
          <ChevronDown
            className={cn(
              "h-4 w-4 shrink-0 text-[var(--um-ink-muted)] transition-transform duration-150",
              mobileFiltersOpen && "rotate-180",
            )}
          />
        </button>
      </div>

      {/* Left panel: Department Tree + Group Filter */}
      <aside
        className={cn(
          "max-h-64 w-full shrink-0 overflow-y-auto border-b border-[var(--um-border)] bg-[var(--um-sidebar)] p-3 lg:block lg:max-h-none lg:w-64 lg:border-b-0 lg:border-r lg:p-3.5",
          mobileFiltersOpen ? "block" : "hidden",
        )}
      >
        <div className="space-y-5">
          <div>
            <div className={sectionLabel}>
              <FolderTree className="h-3.5 w-3.5" />
              <span>
                {t("workspace.directory.departments", {
                  defaultValue: "组织部门",
                })}
              </span>
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                data-testid="directory-dept-all"
                onClick={() => handleSelectDept(null)}
                className={cn(
                  vellumNavItem,
                  "ws-press",
                  selectedDeptId === null &&
                    selectedGroupId === null &&
                    vellumNavItemActive,
                )}
              >
                <span>
                  {t("workspace.directory.all_members", {
                    defaultValue: "全部同事",
                  })}
                </span>
              </button>
              {treeLoading ? (
                <div className="space-y-1.5 px-2.5 py-2">
                  <div className={`${wsSkeleton} h-6 w-4/5`} />
                  <div className={`${wsSkeleton} h-6 w-3/5`} />
                </div>
              ) : (
                flatDepartments.map((dept) => (
                  <button
                    key={dept.id}
                    type="button"
                    data-testid={`directory-dept-${dept.id}`}
                    onClick={() => handleSelectDept(dept.id)}
                    style={{ paddingLeft: `${10 + dept.depth * 14}px` }}
                    className={cn(
                      vellumNavItem,
                      "ws-press relative pl-0",
                      selectedDeptId === dept.id && vellumNavItemActive,
                    )}
                  >
                    {Array.from({ length: dept.depth }, (_, level) => (
                      <span
                        key={level}
                        aria-hidden="true"
                        className="absolute inset-y-0 w-px bg-[var(--um-border)]"
                        style={{ left: `${14 + level * 14}px` }}
                      />
                    ))}
                    <span className="truncate">{dept.name}</span>
                    {typeof dept.member_count === "number" && (
                      <span className={countText}>{dept.member_count}</span>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="border-t border-[var(--um-border)] pt-4">
            <div className={sectionLabel}>
              <Users className="h-3.5 w-3.5" />
              <span>
                {t("workspace.directory.groups", { defaultValue: "协作群组" })}
              </span>
            </div>
            {groupsLoading ? (
              <div className="space-y-1.5 px-2.5 py-2">
                <div className={`${wsSkeleton} h-6 w-3/4`} />
              </div>
            ) : groups.length === 0 ? (
              <p className="px-2.5 py-1 text-xs text-[var(--um-ink-muted)]">
                {t("workspace.directory.no_groups", {
                  defaultValue: "暂无群组",
                })}
              </p>
            ) : (
              <div className="space-y-0.5">
                {groups.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    data-testid={`directory-group-${group.id}`}
                    onClick={() => handleSelectGroup(group.id)}
                    className={cn(
                      vellumNavItem,
                      "ws-press",
                      selectedGroupId === group.id && vellumNavItemActive,
                    )}
                  >
                    <div className="min-w-0 flex-1 text-left">
                      <div className="truncate">{group.name}</div>
                      {group.alias_email && (
                        <div className="truncate font-mono text-[11px] font-normal text-[var(--um-ink-muted)]">
                          {group.alias_email}
                        </div>
                      )}
                    </div>
                    {typeof group.member_count === "number" && (
                      <span className={countText}>{group.member_count}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Right panel: Search + member list + optional detail card */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {hideHeader ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--um-border)] bg-[var(--um-ground)] px-4 py-2.5 md:px-6">
            {searchBox}
            {!membersLoading && (
              <span
                data-testid="directory-member-count"
                className={cn(
                  wsBadgeNeutral,
                  "hidden h-6 gap-1.5 rounded-full px-2.5 text-xs sm:inline-flex",
                )}
              >
                <Users className="h-3 w-3 text-[var(--um-ink-muted)]" />
                <span>{activeFilterLabel}</span>
                <span className="font-semibold text-[var(--um-ink)] tabular-nums">
                  {filteredMembers.length}
                </span>
              </span>
            )}
          </div>
        ) : (
          <WorkspacePageHeader
            title={t("workspace.directory.title", {
              defaultValue: "组织通讯录",
            })}
            subtitle={t("workspace.directory.subtitle", {
              defaultValue: "按部门或群组查找同事，快速发信或指派任务。",
            })}
            actions={searchBox}
          />
        )}

        <div className="flex-1 overflow-y-auto p-4 md:p-6">
          {activeMemberId !== undefined && (
            <div
              data-testid="directory-member-filter-chip"
              className="mb-4 flex flex-wrap items-center gap-2"
            >
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--um-border)] bg-[var(--um-surface)] py-1 pl-2.5 pr-1.5 text-xs font-medium text-[var(--um-ink)] shadow-[var(--um-shadow-card)]">
                <span>
                  {focusedMember?.display_name ||
                    focusedMember?.email ||
                    focusedMember?.address ||
                    `#${activeMemberId}`}
                </span>
                <button
                  type="button"
                  data-testid="directory-member-filter-clear"
                  onClick={handleClearMemberFilter}
                  aria-label={t("action.clear")}
                  title={t("action.clear")}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--um-ink-muted)] transition-colors hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleClearMemberFilter}
                className={wsBtnQuiet}
              >
                {t("workspace.directory.all_members", {
                  defaultValue: "全部同事",
                })}
              </Button>
            </div>
          )}

          {/* Selected / Focused Member Detail Card + directory.person.card plugin slot */}
          {detailMember && detailIdentity && (
            <div
              data-testid="directory-selected-member-card"
              className={cn(
                vellumCard,
                "ws-view-enter mb-4 space-y-3 p-4 sm:p-5",
              )}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3.5">
                  <div className={cn(avatarClass, "h-12 w-12 text-sm")}>
                    {initialsFor(
                      detailIdentity.avatarSource,
                      detailIdentity.email,
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3 className="truncate text-[15px] font-semibold text-[var(--um-ink-emphasis)]">
                      {detailIdentity.primaryLabel}
                    </h3>
                    {detailIdentity.secondaryEmail && (
                      <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--um-ink-muted)]">
                        <span className="truncate font-mono">
                          {detailIdentity.secondaryEmail}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyEmail(detailIdentity.email)
                          }
                          aria-label={t("action.copy")}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--um-ink-muted)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]"
                        >
                          {copiedEmail === detailIdentity.email ? (
                            <Check className="h-3 w-3 text-[var(--um-success-text)]" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      </div>
                    )}
                    {(detailMember.title || detailMember.department_name) && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {detailMember.title && (
                          <span className={vellumTag}>
                            {detailMember.title}
                          </span>
                        )}
                        {detailMember.department_name && (
                          <span className={vellumTag}>
                            {detailMember.department_name}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                {activeMemberId === undefined && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("action.close")}
                    onClick={() => setSelectedMemberId(undefined)}
                    className={wsIconBtn}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                )}
              </div>

              <div className="empty:hidden border-t border-[var(--um-border)] pt-3">
                <WorkspaceUIActions
                  point="directory.person.card"
                  display="panel"
                  context={{
                    email: detailIdentity.email,
                    display_name: detailMember.display_name ?? "",
                  }}
                />
              </div>
            </div>
          )}

          {membersError ? (
            <EmptyState
              icon={<Building2 className="h-6 w-6" />}
              className={directoryEmptyState}
              title={t("workspace.directory.load_error", {
                defaultValue: "无法加载通讯录",
              })}
              description={
                membersError instanceof Error ? membersError.message : undefined
              }
            />
          ) : membersLoading ? (
            <div
              className={cn(
                vellumCard,
                "divide-y divide-[var(--um-border)] p-4",
              )}
            >
              {[0, 1, 2, 3].map((row) => (
                <div
                  key={row}
                  className="flex items-center gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className={`${wsSkeleton} h-9 w-9 rounded-full`} />
                  <div className="flex-1 space-y-2">
                    <div className={`${wsSkeleton} h-3.5 w-36`} />
                    <div className={`${wsSkeleton} h-3 w-48`} />
                  </div>
                </div>
              ))}
            </div>
          ) : filteredMembers.length === 0 ? (
            <EmptyState
              icon={<Users className="h-6 w-6" />}
              className={directoryEmptyState}
              title={t("workspace.directory.empty_title", {
                defaultValue: "未找到匹配的同事",
              })}
              description={t("workspace.directory.empty_desc", {
                defaultValue: "尝试切换部门、群组或清空搜索关键词。",
              })}
            />
          ) : (
            <ul className={cn(vellumCard, "overflow-hidden")}>
              {filteredMembers.map((member) => {
                const { email, primaryLabel, secondaryEmail, avatarSource } =
                  resolveMemberIdentity(member);
                const composeHref = mailComposeEntryPath({ to: email });
                const taskHref = `/workspace/tasks?new=1&assignee=${encodeURIComponent(email)}`;
                const isSelected =
                  selectedMemberId !== undefined &&
                  selectedMemberId === member.mailbox_id;
                return (
                  <li
                    key={member.mailbox_id || email}
                    data-testid={`colleague-card-${member.mailbox_id}`}
                    onClick={() =>
                      setSelectedMemberId((prev) =>
                        prev === member.mailbox_id
                          ? undefined
                          : member.mailbox_id,
                      )
                    }
                    className={cn(
                      "flex cursor-pointer flex-col gap-3 border-b border-[var(--um-border)] px-4 py-3 transition-colors last:border-b-0 sm:flex-row sm:items-center",
                      isSelected
                        ? "bg-[var(--um-surface-subtle)]"
                        : "hover:bg-[var(--um-row-hover)]",
                    )}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div className={cn(avatarClass, "h-9 w-9 text-xs")}>
                        {initialsFor(avatarSource, email)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13.5px] font-semibold text-[var(--um-ink)]">
                          {primaryLabel}
                        </div>
                        {secondaryEmail && (
                          <div className="truncate text-xs text-[var(--um-ink-muted)]">
                            {secondaryEmail}
                          </div>
                        )}
                        {(member.title || member.department_name) && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {member.title && (
                              <span className={vellumTag}>{member.title}</span>
                            )}
                            {member.department_name && (
                              <span className={vellumTag}>
                                {member.department_name}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div
                      className="flex items-center gap-2 sm:shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Button
                        asChild
                        variant="outline"
                        size="sm"
                        className={secondaryAction}
                      >
                        <Link
                          to={composeHref}
                          onClick={(event) => {
                            const result = openCompose(event, { to: email });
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
                          <Mail className="h-3.5 w-3.5" />
                          {t("workspace.directory.send_mail", {
                            defaultValue: "发邮件",
                          })}
                        </Link>
                      </Button>
                      {builtinAccess.tasks && (
                        <Button
                          asChild
                          variant="outline"
                          size="sm"
                          className={secondaryAction}
                        >
                          <Link to={taskHref}>
                            <CheckSquare className="h-3.5 w-3.5" />
                            {t("workspace.directory.assign_task", {
                              defaultValue: "派任务",
                            })}
                          </Link>
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

const directoryEmptyState =
  "rounded-[var(--um-radius-lg)] border-solid border-[var(--um-border)] bg-[var(--um-surface)] shadow-[var(--um-shadow-card)]";
