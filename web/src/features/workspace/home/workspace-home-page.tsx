import { useBuiltinAccess } from "../builtin-access";
import { useCallback, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useOptionalAuth } from "@/app/auth-context";
import { toast } from "@/components/ui/toast";
import {
  getMailboxAddress,
  getMailboxQuota,
  listEvents,
  listFolders,
  listMessages,
} from "@/features/mailbox/mailbox-api";
import {
  WorkspaceHomeWidgets,
  type CoreHomeWidgetDefinition,
  type WorkspaceHomeWidgetsHandle,
} from "@/features/workspace/home/workspace-home-widgets";
import { useWorkspaceTheme } from "@/features/workspace/workspace-theme-context";
import { usePublicBrand } from "@/components/brand/public-brand";
import { listRecentNotes } from "@/features/workspace/notes/api";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import {
  createTask,
  listTasks,
  updateTask,
} from "@/features/workspace/tasks/api";
import type {
  TaskPriority,
  WorkspaceTask,
} from "@/features/workspace/tasks/types";
import { formatH23Date } from "@/lib/format-h23";
import { HomeHeader } from "./home-header";
import { makeKpiOpenTasks } from "./kpi-open-tasks";
import { makeKpiStorage, makeStorageQuotaWidget } from "./kpi-storage";
import { makeKpiTodayEvents } from "./kpi-today-events";
import { makeKpiUnreadMail } from "./kpi-unread-mail";
import { makeNotesWidget } from "./notes-card";
import { PluginWidgetsSection } from "./plugin-widgets-section";
import { makeRecentMailWidget } from "./recent-mail-card";
import { makeScheduleWidget } from "./schedule-card";
import { makeTasksWidget } from "./tasks-card";

const QUERY_STALE_TIME = 30_000;

const PRIORITY_RANK: Record<TaskPriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function getDayBounds(now: Date) {
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    0,
    0,
    0,
  );
  const startOfTomorrow = new Date(startOfToday);
  startOfTomorrow.setDate(startOfTomorrow.getDate() + 1);

  const endOfPlus3Days = new Date(startOfToday);
  endOfPlus3Days.setDate(endOfPlus3Days.getDate() + 4);
  endOfPlus3Days.setMilliseconds(-1);

  return {
    startOfToday,
    startOfTomorrow,
    endOfPlus3Days,
    startOfTodayISO: startOfToday.toISOString(),
    endOfPlus3DaysISO: endOfPlus3Days.toISOString(),
  };
}

function getGreetingKey(hour: number): string {
  if (hour < 12) return "workspace.home.greeting_morning";
  if (hour < 18) return "workspace.home.greeting_afternoon";
  return "workspace.home.greeting_evening";
}

function WorkspaceHomePageDefault() {
  const builtinAccess = useBuiltinAccess();
  const { t, i18n } = useTranslation();
  const auth = useOptionalAuth();
  const queryClient = useQueryClient();
  const [quickTaskTitle, setQuickTaskTitle] = useState("");
  const [completingTaskId, setCompletingTaskId] = useState<number | null>(null);
  const [editingLayout, setEditingLayout] = useState(false);
  const widgetsRef = useRef<WorkspaceHomeWidgetsHandle>(null);
  const publicBrand = usePublicBrand();
  const workspaceTheme = useWorkspaceTheme();
  const teamName =
    workspaceTheme?.themeIdentity?.site_name?.trim() ||
    publicBrand?.name?.trim() ||
    "";

  const mailboxAddress = auth?.user?.email || getMailboxAddress() || "";
  const mailboxScope = mailboxAddress.toLowerCase();
  const displayName =
    auth?.user?.display_name?.trim() || mailboxAddress.split("@")[0] || "";

  const now = useMemo(() => new Date(), []);
  const { startOfToday, startOfTomorrow, startOfTodayISO, endOfPlus3DaysISO } =
    useMemo(() => getDayBounds(now), [now]);

  const greetingText = t(getGreetingKey(now.getHours()), {
    name: displayName || t("workspace.nav.home"),
  });

  const formattedToday = useMemo(() => {
    const lang = i18n.language || undefined;
    try {
      if (lang && lang.toLowerCase().startsWith("zh")) {
        const datePart = new Intl.DateTimeFormat(lang, {
          month: "long",
          day: "numeric",
        }).format(now);
        const weekdayPart = new Intl.DateTimeFormat(lang, {
          weekday: "long",
        }).format(now);
        return `${datePart} · ${weekdayPart}`;
      }
      return new Intl.DateTimeFormat(lang, {
        weekday: "long",
        month: "long",
        day: "numeric",
      }).format(now);
    } catch {
      return formatH23Date(now);
    }
  }, [i18n.language, now]);

  const eyebrow = teamName ? `${formattedToday} · ${teamName}` : formattedToday;

  const foldersQuery = useQuery({
    queryKey: workspaceKeys.folders(mailboxScope),
    queryFn: () => listFolders({ withCounts: true }),
    staleTime: QUERY_STALE_TIME,
    retry: 1,
  });

  const messagesQuery = useQuery({
    queryKey: workspaceKeys.recentMail(mailboxScope),
    queryFn: () =>
      listMessages("INBOX", { limit: 7, sort: "date", order: "desc" }),
    staleTime: QUERY_STALE_TIME,
    retry: 1,
  });

  const eventsQuery = useQuery({
    queryKey: workspaceKeys.events(
      mailboxScope,
      startOfTodayISO,
      endOfPlus3DaysISO,
    ),
    queryFn: () => listEvents(startOfTodayISO, endOfPlus3DaysISO),
    staleTime: QUERY_STALE_TIME,
    retry: 1,
  });

  const tasksQuery = useQuery({
    queryKey: workspaceKeys.tasks(mailboxScope),
    enabled: builtinAccess.tasks,
    queryFn: () => listTasks(),
    staleTime: QUERY_STALE_TIME,
    retry: 1,
  });

  const notesQuery = useQuery({
    queryKey: workspaceKeys.recentNotes(mailboxScope, 5),
    enabled: builtinAccess.notes,
    queryFn: async () => (await listRecentNotes(5)).slice(0, 5),
    staleTime: QUERY_STALE_TIME,
    retry: 1,
  });

  const quotaQuery = useQuery({
    queryKey: workspaceKeys.quota(mailboxScope),
    queryFn: () => getMailboxQuota(),
    staleTime: QUERY_STALE_TIME,
    retry: 1,
  });

  const createTaskMutation = useMutation({
    mutationFn: (title: string) =>
      createTask({
        title,
        scope_type: "personal",
        status: "todo",
        priority: "medium",
      }),
    onSuccess: () => {
      setQuickTaskTitle("");
      void queryClient.invalidateQueries({
        queryKey: workspaceKeys.tasks(mailboxScope),
      });
      toast.success(t("workspace.home.task_created"));
    },
    onError: () => {
      toast.error(t("workspace.home.load_error"));
    },
  });

  const completeTaskMutation = useMutation({
    mutationFn: (taskId: number) => updateTask(taskId, { status: "done" }),
    onMutate: (taskId) => {
      setCompletingTaskId(taskId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: workspaceKeys.tasks(mailboxScope),
      });
      toast.success(t("workspace.home.task_completed"));
    },
    onError: () => {
      toast.error(t("workspace.home.load_error"));
    },
    onSettled: () => {
      setCompletingTaskId(null);
    },
  });

  const inboxFolder = useMemo(() => {
    const folders = foldersQuery.data?.folders ?? [];
    return folders.find((f) => f.name.toUpperCase() === "INBOX");
  }, [foldersQuery.data]);

  const inboxFolderEnc = inboxFolder?.name_enc || "INBOX";
  const unreadMailCount = inboxFolder?.unseen ?? 0;

  const sortedEvents = useMemo(() => {
    const raw = eventsQuery.data?.events ?? [];
    return [...raw].sort(
      (a, b) =>
        new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime(),
    );
  }, [eventsQuery.data]);

  const todayEventsCount = useMemo(() => {
    return sortedEvents.filter((ev) => {
      const startMs = new Date(ev.starts_at).getTime();
      return (
        startMs >= startOfToday.getTime() && startMs < startOfTomorrow.getTime()
      );
    }).length;
  }, [sortedEvents, startOfToday, startOfTomorrow]);

  const { openTasksCount, overdueTasksCount, topTasks } = useMemo(() => {
    const allTasks = tasksQuery.data ?? [];
    const open = allTasks.filter(
      (task) => task.status !== "done" && task.status !== "archived",
    );
    const todayStartMs = startOfToday.getTime();
    const tomorrowStartMs = startOfTomorrow.getTime();

    const classifyDue = (task: WorkspaceTask) => {
      if (!task.due_at) return 2;
      const dueMs = new Date(task.due_at).getTime();
      if (Number.isNaN(dueMs)) return 2;
      if (dueMs < todayStartMs) return 0; // overdue
      if (dueMs < tomorrowStartMs) return 1; // due today
      return 2;
    };

    const overdueCount = open.filter(
      (task) => task.due_at && new Date(task.due_at).getTime() < todayStartMs,
    ).length;

    const sorted = [...open].sort((a, b) => {
      const dueDiff = classifyDue(a) - classifyDue(b);
      if (dueDiff !== 0) return dueDiff;
      const priDiff =
        (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
      if (priDiff !== 0) return priDiff;
      return (
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
      );
    });

    return {
      openTasksCount: open.length,
      overdueTasksCount: overdueCount,
      topTasks: sorted.slice(0, 6),
    };
  }, [tasksQuery.data, startOfToday, startOfTomorrow]);

  const submitQuickTask = createTaskMutation.mutate;
  const quickTaskPending = createTaskMutation.isPending;
  const completeTask = completeTaskMutation.mutate;
  const refetchMessages = messagesQuery.refetch;
  const refetchEvents = eventsQuery.refetch;
  const refetchTasks = tasksQuery.refetch;
  const refetchNotes = notesQuery.refetch;
  const refetchQuota = quotaQuery.refetch;

  const handleQuickTaskSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const trimmed = quickTaskTitle.trim();
      if (!trimmed || quickTaskPending) return;
      submitQuickTask(trimmed);
    },
    [quickTaskTitle, quickTaskPending, submitQuickTask],
  );

  const coreWidgets = useMemo<CoreHomeWidgetDefinition[]>(
    () => [
      makeKpiUnreadMail({
        count: unreadMailCount,
        loading: foldersQuery.isLoading,
        error: foldersQuery.isError,
        t,
      }),
      makeKpiTodayEvents({
        count: todayEventsCount,
        loading: eventsQuery.isLoading,
        error: eventsQuery.isError,
        t,
      }),
      makeKpiOpenTasks({
        count: openTasksCount,
        overdueCount: overdueTasksCount,
        loading: tasksQuery.isLoading,
        error: tasksQuery.isError,
        t,
      }),
      makeKpiStorage({
        quota: quotaQuery.data ?? null,
        loading: quotaQuery.isLoading,
        error: quotaQuery.isError,
        t,
      }),
      makeRecentMailWidget({
        messages: messagesQuery.data?.messages ?? [],
        loading: messagesQuery.isLoading,
        error: messagesQuery.isError,
        onRetry: () => void refetchMessages(),
        inboxFolderEnc,
        t,
      }),
      makeScheduleWidget({
        events: sortedEvents,
        loading: eventsQuery.isLoading,
        error: eventsQuery.isError,
        onRetry: () => void refetchEvents(),
        startOfToday,
        startOfTomorrow,
        t,
      }),
      makeTasksWidget({
        tasks: topTasks,
        loading: tasksQuery.isLoading,
        error: tasksQuery.isError,
        onRetry: () => void refetchTasks(),
        startOfToday,
        startOfTomorrow,
        quickTaskTitle,
        onQuickTaskTitleChange: setQuickTaskTitle,
        onQuickTaskSubmit: handleQuickTaskSubmit,
        quickTaskPending,
        completingTaskId,
        onCompleteTask: (taskId) => completeTask(taskId),
        t,
      }),
      makeNotesWidget({
        notes: notesQuery.data ?? [],
        loading: notesQuery.isLoading,
        error: notesQuery.isError,
        onRetry: () => void refetchNotes(),
        t,
      }),
      makeStorageQuotaWidget({
        quota: quotaQuery.data ?? null,
        loading: quotaQuery.isLoading,
        error: quotaQuery.isError,
        onRetry: () => void refetchQuota(),
        t,
      }),
    ],
    [
      foldersQuery.isLoading,
      foldersQuery.isError,
      unreadMailCount,
      todayEventsCount,
      openTasksCount,
      overdueTasksCount,
      messagesQuery.data,
      messagesQuery.isLoading,
      messagesQuery.isError,
      inboxFolderEnc,
      eventsQuery.isLoading,
      eventsQuery.isError,
      sortedEvents,
      startOfToday,
      startOfTomorrow,
      tasksQuery.isLoading,
      tasksQuery.isError,
      topTasks,
      quickTaskTitle,
      quickTaskPending,
      handleQuickTaskSubmit,
      completeTask,
      completingTaskId,
      refetchMessages,
      refetchEvents,
      refetchTasks,
      refetchNotes,
      refetchQuota,
      notesQuery.data,
      notesQuery.isLoading,
      notesQuery.isError,
      quotaQuery.data,
      quotaQuery.isLoading,
      quotaQuery.isError,
      t,
    ],
  );

  return (
    <div
      data-testid="workspace-home-page"
      className="mx-auto flex w-full max-w-[1080px] flex-col gap-[26px] px-4 py-[18px] md:px-9 md:pb-10 md:pt-8"
    >
      <HomeHeader
        eyebrow={eyebrow}
        greeting={greetingText}
        canNewTask={builtinAccess.tasks}
        canNewNote={builtinAccess.notes}
        editing={editingLayout}
        onToggleEdit={() =>
          editingLayout
            ? widgetsRef.current?.finishEditing()
            : widgetsRef.current?.startEditing()
        }
      />

      {/* Sortable core home widgets (KPI strip + 7:5 overview). */}
      <div className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 duration-200 delay-75 fill-mode-both">
        <WorkspaceHomeWidgets
          ref={widgetsRef}
          externalEditTrigger
          onEditingChange={setEditingLayout}
          coreWidgets={coreWidgets.filter(
            (widget) =>
              (builtinAccess.tasks ||
                (widget.id !== "core:kpi-open-tasks" &&
                  widget.id !== "core:my-tasks")) &&
              (builtinAccess.notes || widget.id !== "core:recent-notes"),
          )}
          mailboxScope={mailboxScope}
        />
      </div>

      <PluginWidgetsSection />
    </div>
  );
}

export function WorkspaceHomePage() {
  const HomeTemplate = WorkspaceHomePageDefault;
  return <HomeTemplate />;
}
