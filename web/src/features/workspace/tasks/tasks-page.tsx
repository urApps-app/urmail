import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { TasksAppDataProvider } from "@urmail/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Kanban, List, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/notice-dialog";
import { useToast } from "@/components/ui/toast";
import { useTaskMembers } from "../scope-field";
import { getMailboxAddress } from "@/features/mailbox/mailbox-api";
import { WorkspacePageHeader } from "@/features/workspace/components/workspace-page-header";
import {
  WorkspaceSegmentedControl,
  type WorkspaceSegmentedOption,
} from "@/features/workspace/components/segmented-control";
import {
  vellumCard,
  wsBtnPrimary,
  wsBtnSecondary,
  wsSkeleton,
} from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";
import { ApiRequestError } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import {
  createTask,
  createTaskFromEmail,
  deleteTask,
  listTasks,
  updateTask,
} from "./api";
import { TaskBoard } from "./task-board";
import { TaskDrawer, type TaskFormValues } from "./task-drawer";
import { TaskFilters } from "./task-filters";
import { TaskList } from "./task-list";
import type { TaskStatusOption } from "./task-status-select";
import type { TaskStatus, WorkspaceTask } from "./types";

function taskUnavailable(error: unknown) {
  return (
    error instanceof ApiRequestError &&
    (error.status === 403 || error.status === 404)
  );
}

type ViewMode = "list" | "board";

const TASK_OVERLAY_KEYS = [
  "task",
  "new",
  "from_subject",
  "from_folder",
  "from_uid",
] as const;

function hasTaskOverlay(params: URLSearchParams): boolean {
  return TASK_OVERLAY_KEYS.some((key) => params.has(key));
}

function stripTaskOverlay(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of TASK_OVERLAY_KEYS) next.delete(key);
  return next;
}

/** 超过该条数才对屏外行启用 content-visibility（小列表保持像素级不变）。 */
const LONG_LIST_THRESHOLD = 60;

const TASK_STATUSES: TaskStatus[] = ["todo", "in_progress", "done", "archived"];

export function TasksPageDefault() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const formatApiError = useApiErrorMessage();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const formatApiErrorRef = useRef(formatApiError);
  formatApiErrorRef.current = formatApiError;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const mailboxScope = (getMailboxAddress() || "").toLowerCase();
  const tasksQueryKey = useMemo(
    () => workspaceKeys.tasks(mailboxScope),
    [mailboxScope],
  );

  const tasksQuery = useQuery({
    queryKey: tasksQueryKey,
    queryFn: () => listTasks(),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  // Notes and the task list share a cache. Prior visibility does not authorize
  // a new visit, especially when following a previously shared task link.
  const verifiedTasks =
    tasksQuery.isFetchedAfterMount && tasksQuery.isSuccess
      ? tasksQuery.data
      : undefined;
  const directory = useTaskMembers(
    !!verifiedTasks?.some((task) => task.assignee_mailbox_id),
  );
  const tasks = useMemo(() => {
    const members = new Map(
      directory.data?.members?.map((member) => [
        member.mailbox_id,
        member.email || member.address,
      ]),
    );
    return (verifiedTasks ?? []).map((task) =>
      task.assignee_mailbox_id
        ? {
            ...task,
            assignee_email:
              members.get(task.assignee_mailbox_id) ||
              task.assignee_email ||
              "#" + task.assignee_mailbox_id,
          }
        : task,
    );
  }, [directory.data, verifiedTasks]);
  const loading = !tasksQuery.isFetchedAfterMount;

  useEffect(() => {
    if (tasksQuery.isError && tasksQuery.error) {
      toastRef.current({
        variant: "destructive",
        title: formatApiErrorRef.current(tasksQuery.error),
      });
    }
  }, [tasksQuery.isError, tasksQuery.error]);

  const [saving, setSaving] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [scopeFilter, setScopeFilter] = useState<string>("all");
  const [assigneeFilter, setAssigneeFilter] = useState("");

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<WorkspaceTask | null>(null);
  const [prefill, setPrefill] = useState<Partial<TaskFormValues> | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceTask | null>(null);
  const [taskLinkError, setTaskLinkError] = useState<string | null>(null);

  const taskLinkErrorRef = useRef<string | null>(null);
  const pushedOverlayRef = useRef(false);
  const closingOverlayRef = useRef(false);
  const appliedOverlayRef = useRef<string | null>(null);
  /**
   * F11: per-task request sequence. Rapid status toggles race each other; only
   * the newest request may write the returned task into the cache or roll the
   * optimistic value back.
   */
  const statusSeqRef = useRef<Map<number, number>>(new Map());

  const rememberLinkError = useCallback((value: string | null) => {
    taskLinkErrorRef.current = value;
    setTaskLinkError(value);
  }, []);

  const requestClose = useCallback(() => {
    closingOverlayRef.current = true;
    rememberLinkError(null);
    setDialogOpen(false);
    setEditingTask(null);
    if (pushedOverlayRef.current) {
      pushedOverlayRef.current = false;
      navigate(-1);
      return;
    }
    if (hasTaskOverlay(searchParams)) {
      setSearchParams(stripTaskOverlay(searchParams), { replace: true });
    }
  }, [navigate, rememberLinkError, searchParams, setSearchParams]);

  const writeOverlay = useCallback(
    (mutate: (next: URLSearchParams) => void) => {
      const next = new URLSearchParams(searchParams);
      mutate(next);
      closingOverlayRef.current = false;
      if (!hasTaskOverlay(searchParams)) {
        pushedOverlayRef.current = true;
        setSearchParams(next);
        return;
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  useEffect(() => {
    const assignee = searchParams.get("assignee")?.trim() || "";
    if (assignee && !hasTaskOverlay(searchParams)) {
      setAssigneeFilter(assignee);
    }
  }, [searchParams]);

  useEffect(() => {
    if (closingOverlayRef.current) {
      if (!hasTaskOverlay(searchParams)) closingOverlayRef.current = false;
      return;
    }
    const fromSubject = searchParams.get("from_subject")?.trim() || "";
    const isNew = searchParams.get("new") === "1";
    const taskIdRaw = searchParams.get("task")?.trim() || "";
    const assignee = searchParams.get("assignee")?.trim() || "";
    const fromFolder = searchParams.get("from_folder")?.trim() || "";
    const fromUidRaw = searchParams.get("from_uid")?.trim() || "";
    const fromUid =
      fromUidRaw && /^\d+$/.test(fromUidRaw) ? Number(fromUidRaw) : null;

    if (!fromSubject && !isNew && !taskIdRaw) {
      appliedOverlayRef.current = null;
      if (!taskLinkErrorRef.current) setDialogOpen(false);
      return;
    }
    if (
      taskIdRaw &&
      !fromSubject &&
      !isNew &&
      (loading || tasksQuery.isFetching)
    )
      return;

    const key = `${taskIdRaw}|${isNew ? "1" : ""}|${fromSubject}|${fromFolder}|${fromUidRaw}`;
    if (appliedOverlayRef.current === key) return;

    if (taskIdRaw && !fromSubject && !isNew) {
      const matched = /^\d+$/.test(taskIdRaw)
        ? tasks.find((item) => item.id === Number(taskIdRaw))
        : undefined;
      if (!matched) {
        appliedOverlayRef.current = key;
        setEditingTask(null);
        setPrefill(null);
        rememberLinkError(taskIdRaw);
        setDialogOpen(true);
        const next = new URLSearchParams(searchParams);
        next.delete("task");
        setSearchParams(next, { replace: true });
        return;
      }
      appliedOverlayRef.current = key;
      rememberLinkError(null);
      setEditingTask(matched);
      setPrefill(null);
      setDialogOpen(true);
      return;
    }

    appliedOverlayRef.current = key;
    rememberLinkError(null);
    setEditingTask(null);
    if (fromSubject) {
      setPrefill({
        title: fromSubject,
        assignee_email: assignee,
        source_subject: fromSubject,
        source_folder: fromFolder || null,
        source_message_uid: fromUid,
      });
    } else {
      setPrefill(assignee ? { assignee_email: assignee } : null);
    }
    setDialogOpen(true);
  }, [
    rememberLinkError,
    searchParams,
    setSearchParams,
    tasks,
    loading,
    tasksQuery.isFetching,
  ]);

  useEffect(() => {
    if (!verifiedTasks && !taskUnavailable(tasksQuery.error)) return;
    if (
      deleteTarget &&
      !verifiedTasks?.some((item) => item.id === deleteTarget.id)
    )
      setDeleteTarget(null);
    if (
      dialogOpen &&
      editingTask &&
      !verifiedTasks?.some((item) => item.id === editingTask.id)
    )
      requestClose();
  }, [
    verifiedTasks,
    tasksQuery.error,
    deleteTarget,
    dialogOpen,
    editingTask,
    requestClose,
  ]);

  const forgetUnavailableTask = (id: number, error: unknown) => {
    if (!taskUnavailable(error)) return false;
    void queryClient.cancelQueries({ queryKey: tasksQueryKey });
    queryClient.setQueryData<WorkspaceTask[]>(tasksQueryKey, (items) =>
      items?.filter((item) => item.id !== id),
    );
    void queryClient.invalidateQueries({ queryKey: tasksQueryKey });
    return true;
  };

  const openCreateDialog = () => {
    appliedOverlayRef.current = "|1|||";
    rememberLinkError(null);
    setEditingTask(null);
    setPrefill(assigneeFilter ? { assignee_email: assigneeFilter } : null);
    setDialogOpen(true);
    writeOverlay((next) => {
      next.set("new", "1");
      next.delete("task");
      next.delete("from_subject");
      next.delete("from_folder");
      next.delete("from_uid");
    });
  };

  const openEditDialog = (task: WorkspaceTask) => {
    appliedOverlayRef.current = `${task.id}||||`;
    rememberLinkError(null);
    setEditingTask(task);
    setPrefill(null);
    setDialogOpen(true);
    writeOverlay((next) => {
      next.set("task", String(task.id));
      next.delete("new");
      next.delete("from_subject");
      next.delete("from_folder");
      next.delete("from_uid");
    });
  };

  const retryTaskLink = () => {
    const raw = taskLinkErrorRef.current;
    void tasksQuery.refetch().then((result) => {
      if (
        !result.isSuccess ||
        !raw ||
        raw !== taskLinkErrorRef.current ||
        !/^\d+$/.test(raw)
      )
        return;
      const matched = (result.data ?? []).find(
        (item) => item.id === Number(raw),
      );
      if (!matched) return;
      openEditDialog(matched);
    });
  };

  const handleSubmitDialog = async (values: TaskFormValues) => {
    setSaving(true);
    try {
      if (editingTask) {
        const updated = await updateTask(editingTask.id, {
          title: values.title,
          description: values.description,
          status: values.status,
          priority: values.priority,
          expected_updated_at: editingTask.updated_at,
          ...(values.dueChanged
            ? values.due_date
              ? { due_date: values.due_date, due_timezone: values.due_timezone }
              : { clear_due_at: true }
            : {}),
          ...(values.assigneeChanged
            ? values.assignee_mailbox_id
              ? { assignee_mailbox_id: values.assignee_mailbox_id }
              : { clear_assignee: true }
            : {}),
          ...(editingTask.can_change_scope &&
          (values.scope_type !== editingTask.scope_type ||
            values.scope_id !== (editingTask.scope_id ?? undefined))
            ? { scope_type: values.scope_type, scope_id: values.scope_id }
            : {}),
        });
        queryClient.setQueryData<WorkspaceTask[]>(tasksQueryKey, (prev = []) =>
          prev.map((item) => (item.id === updated.id ? updated : item)),
        );
        void queryClient.invalidateQueries({ queryKey: tasksQueryKey });
        toast({
          variant: "success",
          title: t("workspace.tasks.toast.updated"),
        });
      } else if (values.source_subject) {
        const created = await createTaskFromEmail({
          title: values.title,
          description: values.description,
          status: values.status,
          priority: values.priority,
          due_date: values.due_date,
          due_timezone: values.due_timezone,
          assignee_mailbox_id: values.assignee_mailbox_id,
          scope_id: values.scope_id,
          scope_type: values.scope_type,
          source_folder: values.source_folder ?? null,
          source_message_uid: values.source_message_uid ?? null,
          source_subject: values.source_subject,
        });
        queryClient.setQueryData<WorkspaceTask[]>(
          tasksQueryKey,
          (prev = []) => [created, ...prev],
        );
        void queryClient.invalidateQueries({ queryKey: tasksQueryKey });
        toast({
          variant: "success",
          title: t("workspace.tasks.toast.created"),
        });
      } else {
        const created = await createTask({
          title: values.title,
          description: values.description,
          status: values.status,
          priority: values.priority,
          due_date: values.due_date,
          due_timezone: values.due_timezone,
          assignee_mailbox_id: values.assignee_mailbox_id,
          scope_id: values.scope_id,
          scope_type: values.scope_type,
        });
        queryClient.setQueryData<WorkspaceTask[]>(
          tasksQueryKey,
          (prev = []) => [created, ...prev],
        );
        void queryClient.invalidateQueries({ queryKey: tasksQueryKey });
        toast({
          variant: "success",
          title: t("workspace.tasks.toast.created"),
        });
      }
      requestClose();
    } catch (err) {
      if (editingTask) forgetUnavailableTask(editingTask.id, err);
      toast({
        variant: "destructive",
        title: formatApiError(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (
    task: WorkspaceTask,
    nextStatus: TaskStatus,
  ) => {
    if (task.status === nextStatus) return;
    const previous = task.status;
    const seq = (statusSeqRef.current.get(task.id) ?? 0) + 1;
    statusSeqRef.current.set(task.id, seq);
    const isLatest = () => statusSeqRef.current.get(task.id) === seq;
    queryClient.setQueryData<WorkspaceTask[]>(tasksQueryKey, (prev = []) =>
      prev.map((item) =>
        item.id === task.id ? { ...item, status: nextStatus } : item,
      ),
    );
    try {
      const updated = await updateTask(task.id, { status: nextStatus });
      if (!isLatest()) return;
      queryClient.setQueryData<WorkspaceTask[]>(tasksQueryKey, (prev = []) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      void queryClient.invalidateQueries({ queryKey: tasksQueryKey });
    } catch (err) {
      if (!isLatest()) return;
      if (!forgetUnavailableTask(task.id, err))
        queryClient.setQueryData<WorkspaceTask[]>(tasksQueryKey, (prev = []) =>
          prev.map((item) =>
            item.id === task.id ? { ...item, status: previous } : item,
          ),
        );
      toast({
        variant: "destructive",
        title: formatApiError(err),
      });
    }
  };

  // 行组件 memo 化：回调保持引用稳定，始终转发给最新的 handler。
  const handleStatusChangeRef = useRef(handleStatusChange);
  handleStatusChangeRef.current = handleStatusChange;
  const onRowStatusChange = useCallback(
    (task: WorkspaceTask, nextStatus: TaskStatus) =>
      void handleStatusChangeRef.current(task, nextStatus),
    [],
  );
  const requestDeleteTask = useCallback(
    (task: WorkspaceTask) => setDeleteTarget(task),
    [],
  );
  const openEditDialogRef = useRef(openEditDialog);
  openEditDialogRef.current = openEditDialog;
  const openEditFromRow = useCallback(
    (task: WorkspaceTask) => openEditDialogRef.current(task),
    [],
  );
  const statusOptions = useMemo<TaskStatusOption[]>(
    () =>
      TASK_STATUSES.map((col) => ({
        value: col,
        label: t(`workspace.tasks.status.${col}`),
      })),
    [t],
  );

  const viewOptions = useMemo<readonly WorkspaceSegmentedOption<ViewMode>[]>(
    () => [
      {
        value: "list",
        label: t("workspace.tasks.view.list"),
        icon: <List className="h-3.5 w-3.5" />,
        testId: "tasks-view-list-btn",
      },
      {
        value: "board",
        label: t("workspace.tasks.view.board"),
        icon: <Kanban className="h-3.5 w-3.5" />,
        testId: "tasks-view-board-btn",
      },
    ],
    [t],
  );

  const handleConfirmDeleteTask = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    try {
      await deleteTask(target.id);
      queryClient.setQueryData<WorkspaceTask[]>(tasksQueryKey, (prev = []) =>
        prev.filter((item) => item.id !== target.id),
      );
      void queryClient.invalidateQueries({ queryKey: tasksQueryKey });
      setDeleteTarget(null);
      toast({
        variant: "success",
        title: t("workspace.tasks.toast.deleted"),
      });
    } catch (err) {
      forgetUnavailableTask(target.id, err);
      toast({
        variant: "destructive",
        title: formatApiError(err),
      });
    }
  };

  // 输入框立即响应，300+ 行的过滤/重渲染用低优先级延后。
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const filteredTasks = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    const assigneeQ = assigneeFilter.trim().toLowerCase();
    return tasks.filter((task) => {
      if (
        viewMode === "list" &&
        statusFilter !== "all" &&
        task.status !== statusFilter
      ) {
        return false;
      }
      if (scopeFilter !== "all" && task.scope_type !== scopeFilter) {
        return false;
      }
      if (assigneeQ) {
        const email = (task.assignee_email ?? "").toLowerCase();
        if (
          email !== assigneeQ &&
          String(task.assignee_mailbox_id ?? "") !== assigneeQ
        )
          return false;
      }
      if (q) {
        const haystack = [
          task.title,
          task.description,
          task.source_subject ?? "",
          task.assignee_email ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [
    tasks,
    viewMode,
    statusFilter,
    scopeFilter,
    assigneeFilter,
    deferredSearchQuery,
  ]);

  const skipOffscreen = filteredTasks.length > LONG_LIST_THRESHOLD;

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
    scopeFilter !== "all" ||
    assigneeFilter.trim() ||
    (viewMode === "list" && statusFilter !== "all"),
  );

  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
    setScopeFilter("all");
    setAssigneeFilter("");
    if (searchParams.has("assignee")) {
      const next = new URLSearchParams(searchParams);
      next.delete("assignee");
      setSearchParams(next, { replace: true });
    }
  };

  return (
    <TasksAppDataProvider
      taskLists={{
        tasks: filteredTasks,
        activeStatusFilter: statusFilter,
        activeScopeFilter: scopeFilter,
        isLoading: loading,
        refresh: () =>
          void queryClient.invalidateQueries({ queryKey: tasksQueryKey }),
      }}
      activeTask={{
        task: editingTask,
        isLoading: saving,
        selectTask: (tItem) => {
          if (!tItem) {
            setEditingTask(null);
            return;
          }
          const found = tasks.find((x) => x.id === tItem.id);
          if (found) openEditDialog(found);
        },
        updateTask: async (id, patch) => {
          const updated = await updateTask(id, patch as Partial<WorkspaceTask>);
          queryClient.setQueryData<WorkspaceTask[]>(
            tasksQueryKey,
            (prev = []) =>
              prev.map((item) => (item.id === updated.id ? updated : item)),
          );
        },
      }}
    >
      <div
        data-testid="workspace-tasks-page"
        className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--um-ground)] text-[var(--um-ink)]"
      >
        <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col gap-4 px-4 py-4 md:px-6 md:py-5">
          <WorkspacePageHeader
            title={t("workspace.tasks.title")}
            className="px-0 pb-3.5 pt-0 md:px-0"
            segmented={
              <WorkspaceSegmentedControl
                value={viewMode}
                onValueChange={setViewMode}
                options={viewOptions}
                size="sm"
                ariaLabel={t("workspace.tasks.view_mode_label")}
              />
            }
            actions={
              <Button
                type="button"
                size="sm"
                data-testid="tasks-new-btn"
                onClick={openCreateDialog}
                className={wsBtnPrimary}
              >
                <Plus className="h-4 w-4" />
                {t("workspace.tasks.action.create")}
              </Button>
            }
          />

          <TaskFilters
            t={t}
            viewMode={viewMode}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            scopeFilter={scopeFilter}
            onScopeFilterChange={setScopeFilter}
            assigneeFilter={assigneeFilter}
            onClearAssignee={() => {
              setAssigneeFilter("");
              if (searchParams.has("assignee")) {
                const next = new URLSearchParams(searchParams);
                next.delete("assignee");
                setSearchParams(next, { replace: true });
              }
            }}
          />

          {loading ? (
            <div
              data-testid="tasks-loading"
              aria-label={t("workspace.tasks.loading")}
              className={cn(vellumCard, "divide-y divide-[var(--um-border)]")}
            >
              <span className="sr-only">{t("workspace.tasks.loading")}</span>
              {[0, 1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  aria-hidden="true"
                  className="flex items-center justify-between gap-4 px-4 py-3.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div
                      className={cn(
                        wsSkeleton,
                        "h-4 w-4 shrink-0 rounded-[var(--um-radius-sm)]",
                      )}
                    />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div
                        className={cn(
                          wsSkeleton,
                          "h-3.5 rounded-[var(--um-radius-sm)]",
                          idx % 2 === 0 ? "w-56" : "w-44",
                        )}
                      />
                      <div
                        className={cn(
                          wsSkeleton,
                          "h-3 w-32 rounded-[var(--um-radius-sm)]",
                        )}
                      />
                    </div>
                  </div>
                  <div
                    className={cn(
                      wsSkeleton,
                      "h-7 w-20 shrink-0 rounded-[var(--um-radius-md)]",
                    )}
                  />
                </div>
              ))}
            </div>
          ) : filteredTasks.length === 0 ? (
            <div
              className={cn(
                vellumCard,
                "ws-view-enter flex flex-col items-center justify-center px-6 py-14 text-center",
              )}
            >
              <h3 className="text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink-emphasis)]">
                {t("workspace.tasks.empty_title")}
              </h3>
              <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-[var(--um-ink-secondary)]">
                {t("workspace.tasks.empty_desc")}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                {hasActiveFilters && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="tasks-clear-filters-btn"
                    onClick={clearFilters}
                    className={wsBtnSecondary}
                  >
                    {t("search.clear_all")}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  onClick={openCreateDialog}
                  className={wsBtnPrimary}
                >
                  <Plus className="h-4 w-4" />
                  {t("workspace.tasks.action.create")}
                </Button>
              </div>
            </div>
          ) : viewMode === "list" ? (
            <div
              key="list"
              className="ws-view-enter min-h-0 flex-1 overflow-auto pb-2"
            >
              <div
                data-testid="tasks-list-view"
                className={cn(vellumCard, "flex flex-col overflow-hidden")}
              >
                <TaskList
                  tasks={filteredTasks}
                  t={t}
                  statusOptions={statusOptions}
                  onOpen={openEditFromRow}
                  onDelete={requestDeleteTask}
                  onStatusChange={onRowStatusChange}
                  skipOffscreen={skipOffscreen}
                />
              </div>
            </div>
          ) : (
            <TaskBoard
              key="board"
              tasks={filteredTasks}
              t={t}
              statusOptions={statusOptions}
              onOpen={openEditFromRow}
              onDelete={requestDeleteTask}
              onStatusChange={onRowStatusChange}
              skipOffscreen={skipOffscreen}
            />
          )}
        </div>

        <TaskDrawer
          open={dialogOpen}
          onOpenChange={(open) => {
            if (!open) requestClose();
            else setDialogOpen(true);
          }}
          editingTask={editingTask}
          initialPrefill={prefill}
          saving={saving}
          linkError={taskLinkError}
          onRetryLink={retryTaskLink}
          onSubmit={handleSubmitDialog}
        />

        <ConfirmDialog
          open={Boolean(deleteTarget)}
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
          title={t("action.delete")}
          description={deleteTarget?.title}
          confirmLabel={t("action.delete")}
          destructive
          onConfirm={handleConfirmDeleteTask}
        />
      </div>
    </TasksAppDataProvider>
  );
}

export function TasksPage() {
  const Template = TasksPageDefault;
  return <Template />;
}

export default TasksPage;
