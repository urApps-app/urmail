import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Pencil, Trash2, UserMinus, UserPlus, Users } from "lucide-react";
import { InlineAlert } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { cn } from "@/lib/utils";
import {
  CONSOLE_CARD_CLASS,
  slugify,
  type GroupMember,
  type OrgGroup,
} from "./shared";
import { useMailboxOptions } from "./use-mailbox-options";

export interface GroupsPanelProps {
  canWrite: boolean;
  createRef?: MutableRefObject<(() => void) | null>;
  onCountChange?: (count: number) => void;
}

export function GroupsPanel({
  canWrite,
  createRef,
  onCountChange,
}: GroupsPanelProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const { mailboxOptions: mailboxes } = useMailboxOptions(true);

  const {
    data: groupsData,
    isLoading: groupsLoading,
    error: groupsError,
  } = useQuery({
    queryKey: ["console", "org", "groups"],
    queryFn: ({ signal }) =>
      request<{ groups?: OrgGroup[] }>("/api/v1/org/groups", { signal }),
  });
  const groups = useMemo(() => groupsData?.groups ?? [], [groupsData]);

  useLayoutEffect(() => {
    onCountChange?.(groups.length);
  }, [groups.length, onCountChange]);

  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const selectedGroup = useMemo(
    () => groups.find((g) => g.id === selectedGroupId) ?? null,
    [groups, selectedGroupId],
  );

  const { data: groupMembersData, isLoading: groupMembersLoading } = useQuery({
    queryKey: ["console", "org", "group-members", selectedGroupId],
    enabled: selectedGroupId !== null,
    queryFn: ({ signal }) =>
      request<{ members?: GroupMember[] }>(
        `/api/v1/org/groups/${selectedGroupId}/members`,
        { signal },
      ),
  });
  const groupMembers = groupMembersData?.members ?? [];

  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<OrgGroup | null>(null);
  const [groupName, setGroupName] = useState("");
  const [groupSlug, setGroupSlug] = useState("");
  const [groupSlugTouched, setGroupSlugTouched] = useState(false);
  const [groupDescription, setGroupDescription] = useState("");
  const [groupAliasEmail, setGroupAliasEmail] = useState("");
  const [groupSyncAlias, setGroupSyncAlias] = useState(false);
  const [groupDeleteTarget, setGroupDeleteTarget] = useState<OrgGroup | null>(
    null,
  );

  const [groupMemberMailboxId, setGroupMemberMailboxId] = useState<string>("");
  const [groupMemberRole, setGroupMemberRole] = useState<"member" | "owner">(
    "member",
  );

  const openCreateGroup = () => {
    setEditingGroup(null);
    setGroupName("");
    setGroupSlug("");
    setGroupSlugTouched(false);
    setGroupDescription("");
    setGroupAliasEmail("");
    setGroupSyncAlias(false);
    setGroupDialogOpen(true);
  };

  const openCreateGroupRef = useRef(openCreateGroup);
  openCreateGroupRef.current = openCreateGroup;
  useEffect(() => {
    if (!createRef) return;
    createRef.current = () => openCreateGroupRef.current();
    return () => {
      createRef.current = null;
    };
  }, [createRef]);

  const openEditGroup = (group: OrgGroup) => {
    setEditingGroup(group);
    setGroupName(group.name);
    setGroupSlug(group.slug);
    setGroupSlugTouched(true);
    setGroupDescription(group.description ?? "");
    setGroupAliasEmail(group.alias_email ?? "");
    setGroupSyncAlias(Boolean(group.sync_alias));
    setGroupDialogOpen(true);
  };

  const saveGroupMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        name: groupName.trim(),
        slug: (groupSlug.trim() || slugify(groupName)).toLowerCase(),
        description: groupDescription.trim(),
        alias_email: groupAliasEmail.trim() || null,
        sync_alias: groupSyncAlias,
      };
      if (editingGroup) {
        return request(`/api/v1/org/groups/${editingGroup.id}`, {
          method: "PUT",
          body: payload,
        });
      }
      return request("/api/v1/org/groups", {
        method: "POST",
        body: payload,
      });
    },
    onSuccess: () => {
      toast.success(
        editingGroup
          ? t("org.groups.updated", { defaultValue: "群组已更新" })
          : t("org.groups.created", { defaultValue: "群组已创建" }),
      );
      setGroupDialogOpen(false);
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "groups"],
      });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const deleteGroupMutation = useMutation({
    mutationFn: (id: number) =>
      request(`/api/v1/org/groups/${id}`, { method: "DELETE" }),
    onSuccess: (_data, id) => {
      toast.success(t("org.groups.deleted", { defaultValue: "群组已删除" }));
      if (selectedGroupId === id) setSelectedGroupId(null);
      setGroupDeleteTarget(null);
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "groups"],
      });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const addGroupMemberMutation = useMutation({
    mutationFn: () =>
      request(`/api/v1/org/groups/${selectedGroupId}/members`, {
        method: "POST",
        body: {
          mailbox_id: Number(groupMemberMailboxId),
          role: groupMemberRole,
        },
      }),
    onSuccess: () => {
      toast.success(
        t("org.groups.member_added", { defaultValue: "已添加群组成员" }),
      );
      setGroupMemberMailboxId("");
      setGroupMemberRole("member");
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "group-members", selectedGroupId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "groups"],
      });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const removeGroupMemberMutation = useMutation({
    mutationFn: (mailboxId: number) =>
      request(`/api/v1/org/groups/${selectedGroupId}/members/${mailboxId}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      toast.success(
        t("org.groups.member_removed", { defaultValue: "已移除群组成员" }),
      );
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "group-members", selectedGroupId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "groups"],
      });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <>
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className={cn("lg:col-span-7 console-enter", CONSOLE_CARD_CLASS)}>
          <CardHeader className="border-b border-[var(--console-border,var(--border))] pb-3.5">
            <CardTitle className="text-[15px] font-semibold tracking-tight">
              {t("org.groups.list_title", { defaultValue: "群组列表" })}
            </CardTitle>
            <CardDescription className="text-xs">
              {t("org.groups.list_desc", {
                defaultValue: "支持绑定邮件别名并同步投递规则。",
              })}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4">
            {groupsError ? (
              <InlineAlert
                variant="destructive"
                message={errorMessage(groupsError)}
              />
            ) : groupsLoading ? (
              <div className="space-y-2 py-1">
                <Skeleton className="h-11 w-full rounded-md console-skeleton-fade" />
                <Skeleton className="h-11 w-full rounded-md console-skeleton-fade" />
                <Skeleton className="h-11 w-full rounded-md console-skeleton-fade" />
              </div>
            ) : groups.length === 0 ? (
              <EmptyState
                icon={<Users className="h-6 w-6" />}
                title={t("org.groups.empty_title", {
                  defaultValue: "暂无群组",
                })}
                description={t("org.groups.empty_desc", {
                  defaultValue: "创建跨部门项目组或邮件列表群组。",
                })}
              />
            ) : (
              <div className="divide-y divide-[var(--console-border,var(--border))] rounded-lg border border-[var(--console-border,var(--border))]">
                {groups.map((group) => {
                  const isSelected = group.id === selectedGroupId;
                  return (
                    <div
                      key={group.id}
                      data-testid={`group-row-${group.id}`}
                      className={cn(
                        "relative flex items-center justify-between gap-2 px-3 py-2.5 transition-colors",
                        isSelected
                          ? "bg-[var(--console-surface-selected,var(--accent))] before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-[var(--console-accent,var(--foreground))]"
                          : "hover:bg-[var(--console-surface-hover,var(--muted))]",
                      )}
                    >
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => setSelectedGroupId(group.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium text-sm text-foreground">
                            {group.name}
                          </span>
                          <span className="text-xs font-mono text-muted-foreground">
                            {group.slug}
                          </span>
                          {group.sync_alias && group.alias_email && (
                            <Badge variant="outline" className="text-[11px]">
                              {group.alias_email}
                            </Badge>
                          )}
                        </div>
                        {group.description && (
                          <p className="truncate text-xs text-muted-foreground mt-0.5">
                            {group.description}
                          </p>
                        )}
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        <Badge
                          variant="secondary"
                          className="text-xs tabular-nums"
                        >
                          {group.member_count ?? 0}
                        </Badge>
                        {canWrite && (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("org.groups.edit", {
                                defaultValue: "编辑群组",
                              })}
                              onClick={() => openEditGroup(group)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("org.groups.delete", {
                                defaultValue: "删除群组",
                              })}
                              onClick={() => setGroupDeleteTarget(group)}
                            >
                              <Trash2 className="h-3.5 w-3.5 text-destructive" />
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className={cn("lg:col-span-5 console-enter", CONSOLE_CARD_CLASS)}>
          <CardHeader className="border-b border-[var(--console-border,var(--border))] pb-3.5">
            <CardTitle className="text-[15px] font-semibold tracking-tight">
              {selectedGroup
                ? t("org.groups.members_of", {
                    defaultValue: "{{name}} · 成员",
                    name: selectedGroup.name,
                  })
                : t("org.groups.members_title", { defaultValue: "群组成员" })}
            </CardTitle>
            <CardDescription className="text-xs">
              {selectedGroup
                ? t("org.groups.members_desc", {
                    defaultValue: "管理群组成员与所有者角色。",
                  })
                : t("org.groups.select_prompt", {
                    defaultValue: "请在左侧选择一个群组。",
                  })}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 pt-4">
            {selectedGroup && canWrite && (
              <div className="space-y-2.5 rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-3">
                <Select
                  value={groupMemberMailboxId}
                  onValueChange={setGroupMemberMailboxId}
                >
                  <SelectTrigger
                    aria-label={t("org.groups.select_mailbox", {
                      defaultValue: "选择邮箱成员",
                    })}
                  >
                    <SelectValue
                      placeholder={t("org.groups.select_mailbox", {
                        defaultValue: "选择邮箱成员",
                      })}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {mailboxes.map((mb) => (
                      <SelectItem key={mb.id} value={String(mb.id)}>
                        {mb.display_name
                          ? `${mb.display_name} (${mb.email})`
                          : mb.email}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={groupMemberRole}
                  onValueChange={(v) =>
                    setGroupMemberRole(v as "member" | "owner")
                  }
                >
                  <SelectTrigger
                    aria-label={t("org.groups.member_role", {
                      defaultValue: "成员角色",
                    })}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="member">
                      {t("org.groups.role_member", { defaultValue: "成员" })}
                    </SelectItem>
                    <SelectItem value="owner">
                      {t("org.groups.role_owner", { defaultValue: "所有者" })}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  size="sm"
                  className="w-full"
                  disabled={
                    !groupMemberMailboxId || addGroupMemberMutation.isPending
                  }
                  onClick={() => addGroupMemberMutation.mutate()}
                >
                  <UserPlus className="h-4 w-4 mr-1.5" />
                  {t("org.groups.add_member", { defaultValue: "添加成员" })}
                </Button>
              </div>
            )}

            {selectedGroup && (
              <>
                {groupMembersLoading ? (
                  <div className="space-y-2 py-1">
                    <Skeleton className="h-10 w-full rounded-md console-skeleton-fade" />
                    <Skeleton className="h-10 w-full rounded-md console-skeleton-fade" />
                  </div>
                ) : groupMembers.length === 0 ? (
                  <div className="py-6 text-center text-sm text-muted-foreground">
                    {t("org.groups.no_members", {
                      defaultValue: "该群组暂无成员。",
                    })}
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--console-border,var(--border))] rounded-lg border border-[var(--console-border,var(--border))]">
                    {groupMembers.map((member) => (
                      <div
                        key={member.mailbox_id}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {member.display_name || member.email}
                            </span>
                            <Badge variant="secondary" className="text-[10px]">
                              {member.role === "owner"
                                ? t("org.groups.role_owner", {
                                    defaultValue: "所有者",
                                  })
                                : t("org.groups.role_member", {
                                    defaultValue: "成员",
                                  })}
                            </Badge>
                          </div>
                          <p className="truncate text-xs text-muted-foreground">
                            {member.email}
                          </p>
                        </div>
                        {canWrite && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t("org.groups.remove_member", {
                              defaultValue: "移除成员",
                            })}
                            onClick={() =>
                              removeGroupMemberMutation.mutate(
                                member.mailbox_id,
                              )
                            }
                          >
                            <UserMinus className="h-3.5 w-3.5 text-destructive" />
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={groupDialogOpen} onOpenChange={setGroupDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editingGroup
                ? t("org.groups.edit", { defaultValue: "编辑群组" })
                : t("org.groups.create", { defaultValue: "新建群组" })}
            </DialogTitle>
            <DialogDescription>
              {t("org.groups.dialog_desc", {
                defaultValue: "配置群组信息与邮件别名同步。",
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {t("org.groups.field_name", { defaultValue: "群组名称" })}
              </label>
              <Input
                value={groupName}
                onChange={(e) => {
                  const v = e.target.value;
                  setGroupName(v);
                  if (!groupSlugTouched) {
                    setGroupSlug(slugify(v));
                  }
                }}
                placeholder={t("org.groups.field_name_placeholder", {
                  defaultValue: "例如：产品设计组",
                })}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {t("org.groups.field_slug", { defaultValue: "标识 (Slug)" })}
              </label>
              <Input
                value={groupSlug}
                onChange={(e) => {
                  setGroupSlugTouched(true);
                  setGroupSlug(e.target.value);
                }}
                placeholder="product-design"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {t("org.groups.field_description", { defaultValue: "描述" })}
              </label>
              <Input
                value={groupDescription}
                onChange={(e) => setGroupDescription(e.target.value)}
                placeholder={t("org.groups.field_description_placeholder", {
                  defaultValue: "群组用途说明（可选）",
                })}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {t("org.groups.field_alias_email", {
                  defaultValue: "群组邮件别名",
                })}
              </label>
              <Input
                type="email"
                value={groupAliasEmail}
                onChange={(e) => setGroupAliasEmail(e.target.value)}
                placeholder="design@example.test"
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-[var(--console-border,var(--border))] p-3">
              <div>
                <div className="text-xs font-medium text-foreground">
                  {t("org.groups.field_sync_alias", {
                    defaultValue: "同步为邮件别名",
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("org.groups.field_sync_alias_desc", {
                    defaultValue: "启用后自动将群组成员同步至邮件投递别名。",
                  })}
                </p>
              </div>
              <Switch
                checked={groupSyncAlias}
                onCheckedChange={setGroupSyncAlias}
                aria-label={t("org.groups.field_sync_alias", {
                  defaultValue: "同步为邮件别名",
                })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setGroupDialogOpen(false)}
            >
              {t("action.cancel", { defaultValue: "取消" })}
            </Button>
            <Button
              type="button"
              disabled={!groupName.trim() || saveGroupMutation.isPending}
              onClick={() => saveGroupMutation.mutate()}
            >
              {t("action.save", { defaultValue: "保存" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={groupDeleteTarget !== null}
        onOpenChange={(open) => !open && setGroupDeleteTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("org.groups.delete_confirm_title", {
                defaultValue: "删除群组",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("org.groups.delete_confirm_desc", {
                defaultValue: "确定删除群组 {{name}}？",
                name: groupDeleteTarget?.name ?? "",
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setGroupDeleteTarget(null)}
            >
              {t("action.cancel", { defaultValue: "取消" })}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteGroupMutation.isPending}
              onClick={() =>
                groupDeleteTarget &&
                deleteGroupMutation.mutate(groupDeleteTarget.id)
              }
            >
              {t("action.delete", { defaultValue: "删除" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
