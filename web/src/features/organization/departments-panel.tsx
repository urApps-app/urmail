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
import {
  Building2,
  Pencil,
  Plus,
  Trash2,
  UserMinus,
  UserPlus,
} from "lucide-react";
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
import { ConfirmDialog } from "@/components/ui/notice-dialog";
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
  flattenDepartmentTree,
  slugify,
  type DepartmentMember,
  type OrgDepartment,
} from "./shared";
import { useMailboxOptions } from "./use-mailbox-options";

export interface DepartmentsPanelProps {
  canWrite: boolean;
  createRef?: MutableRefObject<(() => void) | null>;
  onCountChange?: (count: number) => void;
}

export function DepartmentsPanel({
  canWrite,
  createRef,
  onCountChange,
}: DepartmentsPanelProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const { mailboxOptions: mailboxes } = useMailboxOptions(true);

  const {
    data: departmentsData,
    isLoading: departmentsLoading,
    error: departmentsError,
  } = useQuery({
    queryKey: ["console", "org", "departments"],
    queryFn: ({ signal }) =>
      request<{ departments?: OrgDepartment[] }>("/api/v1/org/departments", {
        signal,
      }),
  });
  const departments = useMemo(
    () => departmentsData?.departments ?? [],
    [departmentsData],
  );
  const departmentNodes = useMemo(
    () => flattenDepartmentTree(departments),
    [departments],
  );

  useLayoutEffect(() => {
    onCountChange?.(departments.length);
  }, [departments.length, onCountChange]);

  const [selectedDeptId, setSelectedDeptId] = useState<number | null>(null);
  const selectedDept = useMemo(
    () => departments.find((d) => d.id === selectedDeptId) ?? null,
    [departments, selectedDeptId],
  );

  const { data: deptMembersData, isLoading: deptMembersLoading } = useQuery({
    queryKey: ["console", "org", "department-members", selectedDeptId],
    enabled: selectedDeptId !== null,
    queryFn: ({ signal }) =>
      request<{ members?: DepartmentMember[] }>(
        `/api/v1/org/departments/${selectedDeptId}/members`,
        { signal },
      ),
  });
  const deptMembers = deptMembersData?.members ?? [];

  const [deptDialogOpen, setDeptDialogOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<OrgDepartment | null>(null);
  const [deptName, setDeptName] = useState("");
  const [deptSlug, setDeptSlug] = useState("");
  const [deptSlugTouched, setDeptSlugTouched] = useState(false);
  const [deptParentId, setDeptParentId] = useState<string>("none");
  const [deptSortOrder, setDeptSortOrder] = useState("0");
  const [deptManagerId, setDeptManagerId] = useState<string>("none");
  const [deptDeleteTarget, setDeptDeleteTarget] =
    useState<OrgDepartment | null>(null);

  const [deptMemberMailboxId, setDeptMemberMailboxId] = useState<string>("");
  const [deptMemberTitle, setDeptMemberTitle] = useState("");
  const [deptMemberPrimary, setDeptMemberPrimary] = useState(true);
  const [deptMemberRemoveTarget, setDeptMemberRemoveTarget] =
    useState<DepartmentMember | null>(null);

  const openCreateDept = (parentId?: number | null) => {
    setEditingDept(null);
    setDeptName("");
    setDeptSlug("");
    setDeptSlugTouched(false);
    setDeptParentId(parentId ? String(parentId) : "none");
    setDeptSortOrder("0");
    setDeptManagerId("none");
    setDeptDialogOpen(true);
  };

  const openCreateDeptRef = useRef(openCreateDept);
  openCreateDeptRef.current = openCreateDept;
  useEffect(() => {
    if (!createRef) return;
    createRef.current = () => openCreateDeptRef.current(null);
    return () => {
      createRef.current = null;
    };
  }, [createRef]);

  const openEditDept = (dept: OrgDepartment) => {
    setEditingDept(dept);
    setDeptName(dept.name);
    setDeptSlug(dept.slug);
    setDeptSlugTouched(true);
    setDeptParentId(dept.parent_id ? String(dept.parent_id) : "none");
    setDeptSortOrder(String(dept.sort_order ?? 0));
    setDeptManagerId(
      dept.manager_mailbox_id ? String(dept.manager_mailbox_id) : "none",
    );
    setDeptDialogOpen(true);
  };

  const saveDeptMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        name: deptName.trim(),
        slug: (deptSlug.trim() || slugify(deptName)).toLowerCase(),
        parent_id: deptParentId === "none" ? null : Number(deptParentId),
        sort_order: Number(deptSortOrder) || 0,
        manager_mailbox_id:
          deptManagerId === "none" ? null : Number(deptManagerId),
      };
      if (editingDept) {
        return request(`/api/v1/org/departments/${editingDept.id}`, {
          method: "PUT",
          body: payload,
        });
      }
      return request("/api/v1/org/departments", {
        method: "POST",
        body: payload,
      });
    },
    onSuccess: () => {
      toast.success(
        editingDept
          ? t("org.departments.updated", { defaultValue: "部门已更新" })
          : t("org.departments.created", { defaultValue: "部门已创建" }),
      );
      setDeptDialogOpen(false);
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "departments"],
      });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const deleteDeptMutation = useMutation({
    mutationFn: (id: number) =>
      request(`/api/v1/org/departments/${id}`, { method: "DELETE" }),
    onSuccess: (_data, id) => {
      toast.success(
        t("org.departments.deleted", { defaultValue: "部门已删除" }),
      );
      if (selectedDeptId === id) setSelectedDeptId(null);
      setDeptDeleteTarget(null);
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "departments"],
      });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const addDeptMemberMutation = useMutation({
    mutationFn: () =>
      request(`/api/v1/org/departments/${selectedDeptId}/members`, {
        method: "POST",
        body: {
          mailbox_id: Number(deptMemberMailboxId),
          title: deptMemberTitle.trim(),
          is_primary: deptMemberPrimary,
        },
      }),
    onSuccess: () => {
      toast.success(
        t("org.departments.member_added", { defaultValue: "已添加部门成员" }),
      );
      setDeptMemberMailboxId("");
      setDeptMemberTitle("");
      setDeptMemberPrimary(true);
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "department-members", selectedDeptId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "departments"],
      });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const removeDeptMemberMutation = useMutation({
    mutationFn: (mailboxId: number) =>
      request(
        `/api/v1/org/departments/${selectedDeptId}/members/${mailboxId}`,
        { method: "DELETE" },
      ),
    onSuccess: () => {
      toast.success(
        t("org.departments.member_removed", { defaultValue: "已移除部门成员" }),
      );
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "department-members", selectedDeptId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["console", "org", "departments"],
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
              {t("org.departments.tree_title", { defaultValue: "部门树" })}
            </CardTitle>
            <CardDescription className="text-xs">
              {t("org.departments.tree_desc", {
                defaultValue: "点击部门查看或管理部门成员。",
              })}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4">
            {departmentsError ? (
              <InlineAlert
                variant="destructive"
                message={errorMessage(departmentsError)}
              />
            ) : departmentsLoading ? (
              <div className="space-y-2 py-1">
                <Skeleton className="h-11 w-full rounded-md console-skeleton-fade" />
                <Skeleton className="h-11 w-full rounded-md console-skeleton-fade" />
                <Skeleton className="h-11 w-full rounded-md console-skeleton-fade" />
              </div>
            ) : departmentNodes.length === 0 ? (
              <EmptyState
                icon={<Building2 className="h-6 w-6" />}
                title={t("org.departments.empty_title", {
                  defaultValue: "暂无部门",
                })}
                description={t("org.departments.empty_desc", {
                  defaultValue: "创建第一个部门以组织成员与通讯录层级。",
                })}
              />
            ) : (
              <div className="divide-y divide-[var(--console-border,var(--border))] rounded-lg border border-[var(--console-border,var(--border))]">
                {departmentNodes.map((dept) => {
                  const isSelected = dept.id === selectedDeptId;
                  return (
                    <div
                      key={dept.id}
                      data-testid={`dept-row-${dept.id}`}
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
                        onClick={() => setSelectedDeptId(dept.id)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        style={{ paddingLeft: `${dept.depth * 18}px` }}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium text-sm text-foreground">
                              {dept.name}
                            </span>
                            <span className="text-xs font-mono text-muted-foreground">
                              {dept.slug}
                            </span>
                          </div>
                          {dept.manager_email && (
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <span>
                                {t("org.departments.manager_label", {
                                  defaultValue: "负责人",
                                })}
                                : {dept.manager_email}
                              </span>
                            </div>
                          )}
                        </div>
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        <Badge
                          variant="secondary"
                          className="text-xs tabular-nums"
                        >
                          {dept.member_count ?? 0}
                        </Badge>
                        {canWrite && (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("org.departments.add_child", {
                                defaultValue: "添加子部门",
                              })}
                              onClick={() => openCreateDept(dept.id)}
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("org.departments.edit", {
                                defaultValue: "编辑部门",
                              })}
                              onClick={() => openEditDept(dept)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("org.departments.delete", {
                                defaultValue: "删除部门",
                              })}
                              onClick={() => setDeptDeleteTarget(dept)}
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
              {selectedDept
                ? t("org.departments.members_of", {
                    defaultValue: "{{name}} · 成员",
                    name: selectedDept.name,
                  })
                : t("org.departments.members_title", {
                    defaultValue: "部门成员",
                  })}
            </CardTitle>
            <CardDescription className="text-xs">
              {selectedDept
                ? t("org.departments.members_desc", {
                    defaultValue: "分配或移除该部门下的邮箱成员。",
                  })
                : t("org.departments.select_prompt", {
                    defaultValue: "请在左侧选择一个部门。",
                  })}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 pt-4">
            {selectedDept && canWrite && (
              <div className="space-y-2.5 rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-3">
                <div className="grid gap-2">
                  <Select
                    value={deptMemberMailboxId}
                    onValueChange={setDeptMemberMailboxId}
                  >
                    <SelectTrigger
                      aria-label={t("org.departments.select_mailbox", {
                        defaultValue: "选择邮箱成员",
                      })}
                    >
                      <SelectValue
                        placeholder={t("org.departments.select_mailbox", {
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
                  <Input
                    value={deptMemberTitle}
                    onChange={(e) => setDeptMemberTitle(e.target.value)}
                    placeholder={t("org.departments.member_title_placeholder", {
                      defaultValue: "职位 / 头衔（可选）",
                    })}
                  />
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      {t("org.departments.is_primary", {
                        defaultValue: "设为主部门",
                      })}
                    </span>
                    <Switch
                      checked={deptMemberPrimary}
                      onCheckedChange={setDeptMemberPrimary}
                    />
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  className="w-full"
                  disabled={
                    !deptMemberMailboxId || addDeptMemberMutation.isPending
                  }
                  onClick={() => addDeptMemberMutation.mutate()}
                >
                  <UserPlus className="h-4 w-4 mr-1.5" />
                  {t("org.departments.add_member", {
                    defaultValue: "添加成员",
                  })}
                </Button>
              </div>
            )}

            {selectedDept && (
              <>
                {deptMembersLoading ? (
                  <div className="space-y-2 py-1">
                    <Skeleton className="h-10 w-full rounded-md console-skeleton-fade" />
                    <Skeleton className="h-10 w-full rounded-md console-skeleton-fade" />
                  </div>
                ) : deptMembers.length === 0 ? (
                  <div className="py-6 text-center text-sm text-muted-foreground">
                    {t("org.departments.no_members", {
                      defaultValue: "该部门暂无成员。",
                    })}
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--console-border,var(--border))] rounded-lg border border-[var(--console-border,var(--border))]">
                    {deptMembers.map((member) => (
                      <div
                        key={member.mailbox_id}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {member.display_name || member.email}
                            </span>
                            {member.is_primary && (
                              <Badge
                                variant="secondary"
                                className="text-[10px]"
                              >
                                {t("org.departments.primary_badge", {
                                  defaultValue: "主部门",
                                })}
                              </Badge>
                            )}
                          </div>
                          <p className="truncate text-xs text-muted-foreground">
                            {member.email}
                            {member.title ? ` · ${member.title}` : ""}
                          </p>
                        </div>
                        {canWrite && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t("org.departments.remove_member", {
                              defaultValue: "移除成员",
                            })}
                            onClick={() => setDeptMemberRemoveTarget(member)}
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

      <Dialog open={deptDialogOpen} onOpenChange={setDeptDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editingDept
                ? t("org.departments.edit", { defaultValue: "编辑部门" })
                : t("org.departments.create", { defaultValue: "新建部门" })}
            </DialogTitle>
            <DialogDescription>
              {t("org.departments.dialog_desc", {
                defaultValue: "配置部门名称、标识、上级部门与负责人。",
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {t("org.departments.field_name", { defaultValue: "部门名称" })}
              </label>
              <Input
                value={deptName}
                onChange={(e) => {
                  const v = e.target.value;
                  setDeptName(v);
                  if (!deptSlugTouched) {
                    setDeptSlug(slugify(v));
                  }
                }}
                placeholder={t("org.departments.field_name_placeholder", {
                  defaultValue: "例如：研发部",
                })}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {t("org.departments.field_slug", {
                  defaultValue: "标识 (Slug)",
                })}
              </label>
              <Input
                value={deptSlug}
                onChange={(e) => {
                  setDeptSlugTouched(true);
                  setDeptSlug(e.target.value);
                }}
                placeholder="engineering"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  {t("org.departments.field_parent", {
                    defaultValue: "上级部门",
                  })}
                </label>
                <Select value={deptParentId} onValueChange={setDeptParentId}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">
                      {t("org.departments.no_parent", {
                        defaultValue: "无（顶级部门）",
                      })}
                    </SelectItem>
                    {departments
                      .filter((d) => d.id !== editingDept?.id)
                      .map((d) => (
                        <SelectItem key={d.id} value={String(d.id)}>
                          {d.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  {t("org.departments.field_sort", {
                    defaultValue: "排序权重",
                  })}
                </label>
                <Input
                  type="number"
                  className="tabular-nums"
                  value={deptSortOrder}
                  onChange={(e) => setDeptSortOrder(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {t("org.departments.field_manager", {
                  defaultValue: "部门负责人",
                })}
              </label>
              <Select value={deptManagerId} onValueChange={setDeptManagerId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">
                    {t("org.departments.no_manager", {
                      defaultValue: "未指定",
                    })}
                  </SelectItem>
                  {mailboxes.map((mb) => (
                    <SelectItem key={mb.id} value={String(mb.id)}>
                      {mb.display_name
                        ? `${mb.display_name} (${mb.email})`
                        : mb.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeptDialogOpen(false)}
            >
              {t("action.cancel", { defaultValue: "取消" })}
            </Button>
            <Button
              type="button"
              disabled={!deptName.trim() || saveDeptMutation.isPending}
              onClick={() => saveDeptMutation.mutate()}
            >
              {t("action.save", { defaultValue: "保存" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deptDeleteTarget !== null}
        onOpenChange={(open) => !open && setDeptDeleteTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("org.departments.delete_confirm_title", {
                defaultValue: "删除部门",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("org.departments.delete_confirm_desc", {
                defaultValue:
                  "确定删除部门 {{name}}？该部门的成员关联将被移除。",
                name: deptDeleteTarget?.name ?? "",
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeptDeleteTarget(null)}
            >
              {t("action.cancel", { defaultValue: "取消" })}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteDeptMutation.isPending}
              onClick={() =>
                deptDeleteTarget &&
                deleteDeptMutation.mutate(deptDeleteTarget.id)
              }
            >
              {t("action.delete", { defaultValue: "删除" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deptMemberRemoveTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeptMemberRemoveTarget(null);
        }}
        title={t("org.departments.remove_member", {
          defaultValue: "移除成员",
        })}
        description={t("org.departments.remove_member_confirm", {
          defaultValue: "确定从部门中移除成员 {{member}}？",
          member:
            deptMemberRemoveTarget?.display_name ||
            deptMemberRemoveTarget?.email ||
            "",
        })}
        confirmLabel={t("action.remove", { defaultValue: "移除" })}
        destructive
        onConfirm={async () => {
          if (!deptMemberRemoveTarget) return;
          try {
            await removeDeptMemberMutation.mutateAsync(
              deptMemberRemoveTarget.mailbox_id,
            );
            setDeptMemberRemoveTarget(null);
          } catch {
            // error toast handled by mutation onError
          }
        }}
      />
    </>
  );
}
