import { useContext, useMemo, useState } from "react";
import {
  QueryClient,
  QueryClientContext,
  useQuery,
} from "@tanstack/react-query";
import { ApiRequestError } from "@/lib/api/client";
import { getMailboxAddress, mailboxRequest } from "./mailbox-api";

export const WORKSPACE_AI_ROOT = "/api/v1/workspace/ai";

export type MailboxAITaskName =
  "summary" | "classify" | "translate" | "risk" | "improve" | "draft";

export interface MailboxAIGrant {
  task: string;
  app: string;
  delegated: boolean;
  cloud_consent: boolean;
}

export interface MailboxAIResult {
  bullets?: string[];
  category?: string;
  confidence?: number;
  translated_text?: string;
  revised_text?: string;
  body?: string;
  subject?: string;
  score?: number;
  risk_level?: string;
  reasons?: string[];
}

export interface MailboxAISavedSummary {
  operation_id: string;
  result: MailboxAIResult;
  is_default: boolean;
}

export interface MailboxAIMessageRef {
  folder: string;
  uid: number;
  uid_validity: number;
}

const READING_TASK_NAMES = new Set([
  "summary",
  "translate",
  "classify",
  "risk",
]);
const COMPOSE_TASK_NAMES = new Set(["improve", "draft"]);

const EMPTY_GRANTS: MailboxAIGrant[] = [];
const EMPTY_SUMMARIES: MailboxAISavedSummary[] = [];

export function workspaceAITasksQueryKey(mailbox?: string | null) {
  const scope = (mailbox ?? getMailboxAddress() ?? "").trim().toLowerCase();
  return scope
    ? (["workspace", "ai", "tasks", scope] as const)
    : (["workspace", "ai", "tasks"] as const);
}

export function messageAISummariesQueryKey(
  ref: MailboxAIMessageRef | undefined,
  mailbox?: string | null,
) {
  const scope = (mailbox ?? getMailboxAddress() ?? "").trim().toLowerCase();
  const folder = ref?.folder ?? "";
  const uid = ref?.uid ?? 0;
  const uidValidity = ref?.uid_validity ?? 0;
  return scope
    ? ([
        "workspace",
        "ai",
        "summaries",
        scope,
        folder,
        uid,
        uidValidity,
      ] as const)
    : (["workspace", "ai", "summaries", folder, uid, uidValidity] as const);
}

function useActiveQueryClient(): QueryClient {
  const contextClient = useContext(QueryClientContext);
  const [fallbackClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false },
        },
      }),
  );
  return contextClient ?? fallbackClient;
}

/**
 * Resolves available AI task grants once per mailbox and caches them across
 * Reading Pane, Thread Stack, Compose Dock, and Inline Reply (5m staleTime)
 * so AI triggers and panels never flicker on message switches or mounts.
 */
function transientTasksError(error: unknown) {
  if (error instanceof Error && error.name === "AbortError") return false;
  return (
    !(error instanceof ApiRequestError) ||
    error.status >= 500 ||
    error.status === 0 ||
    error.status === 429
  );
}
export function useWorkspaceAITasks(enabled: boolean) {
  const client = useActiveQueryClient();
  const mailbox = getMailboxAddress();
  const queryKey = workspaceAITasksQueryKey(mailbox);

  const query = useQuery(
    {
      queryKey,
      queryFn: async ({ signal }) => {
        const res = await mailboxRequest<{ tasks?: MailboxAIGrant[] }>(
          `${WORKSPACE_AI_ROOT}/tasks`,
          { signal },
        );
        return Array.isArray(res?.tasks) ? res.tasks : EMPTY_GRANTS;
      },
      enabled,
      staleTime: 5 * 60_000,
      gcTime: 10 * 60_000,
      retry: (count, error) => count < 1 && transientTasksError(error),
      refetchOnWindowFocus: (q) =>
        q.state.status === "error" ? transientTasksError(q.state.error) : true,
    },
    client,
  );

  const tasks =
    enabled && !query.isError ? (query.data ?? EMPTY_GRANTS) : EMPTY_GRANTS;

  const readingTasks = useMemo(
    () =>
      tasks.filter((item) =>
        READING_TASK_NAMES.has((item.task ?? "").split("@")[0]),
      ),
    [tasks],
  );

  const composeTasks = useMemo(
    () =>
      tasks.filter((item) =>
        COMPOSE_TASK_NAMES.has((item.task ?? "").split("@")[0]),
      ),
    [tasks],
  );

  return {
    tasks,
    canRetry: enabled && query.isError && transientTasksError(query.error),
    retrying: query.isFetching,
    readingTasks,
    composeTasks,
    hasReadingTasks: readingTasks.length > 0,
    hasComposeTasks: composeTasks.length > 0,
    isLoading: enabled && query.isPending,
    isFetched: enabled && query.isFetched,
    refetch: query.refetch,
    invalidate: () => client.invalidateQueries({ queryKey }),
  };
}

/**
 * Loads saved AI summaries for a specific IMAP message and shares the cache
 * between WebmailReadingPane's slim summary strip and MailboxAIPanel.
 */
export function useMessageAISummaries(
  ref: MailboxAIMessageRef | undefined,
  enabled: boolean,
) {
  const client = useActiveQueryClient();
  const mailbox = getMailboxAddress();
  const hasRef = Boolean(ref?.folder && ref?.uid && ref?.uid_validity);
  const effectiveEnabled = enabled && hasRef;
  const queryKey = messageAISummariesQueryKey(ref, mailbox);

  const query = useQuery(
    {
      queryKey,
      queryFn: async ({ signal }) => {
        if (!ref) return EMPTY_SUMMARIES;
        try {
          const res = await mailboxRequest<{
            summaries?: MailboxAISavedSummary[];
          }>(`${WORKSPACE_AI_ROOT}/summaries`, {
            method: "POST",
            body: {
              folder: ref.folder,
              uid: ref.uid,
              uid_validity: ref.uid_validity,
            },
            signal,
          });
          return Array.isArray(res?.summaries)
            ? res.summaries
            : EMPTY_SUMMARIES;
        } catch (err) {
          // 404 is expected when no AI provider/summaries endpoint is configured.
          if (err instanceof ApiRequestError && err.status === 404) {
            return EMPTY_SUMMARIES;
          }
          throw err;
        }
      },
      enabled: effectiveEnabled,
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      retry: false,
      refetchOnWindowFocus: false,
    },
    client,
  );

  const summaries = effectiveEnabled
    ? (query.data ?? EMPTY_SUMMARIES)
    : EMPTY_SUMMARIES;

  return {
    summaries,
    isLoading: effectiveEnabled && query.isPending,
    error: effectiveEnabled ? query.error : null,
    refetch: query.refetch,
    invalidate: () => client.invalidateQueries({ queryKey }),
  };
}
