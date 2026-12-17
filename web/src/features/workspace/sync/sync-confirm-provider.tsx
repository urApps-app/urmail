import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import { getMailboxAddress } from "@/features/mailbox/mailbox-api";
import { useTranslation } from "react-i18next";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import {
  SyncConfirmDialog,
  type SyncConfirmNotice,
} from "./sync-confirm-dialog";
import {
  SyncConfirmCancelledError,
  apiErrorCode,
  registerSyncConfirmHost,
  requiredAckFromError,
  type ConfirmSessionRequest,
  type SyncConfirmHost,
} from "./sync-confirm-flow";
import { invalidateContactsCaches } from "../../contacts/contact-utils";
import { undoOutbox } from "./sync-api";
import { SyncUndoBar, type SyncUndoState } from "./sync-undo-bar";
import type {
  SyncAck,
  SyncAckFlag,
  SyncNotification,
  SyncPreviewResponse,
} from "./sync-types";

interface Session {
  request: ConfirmSessionRequest<unknown>;
  preview: SyncPreviewResponse;
  notice: SyncConfirmNotice;
  extraAck?: SyncAckFlag[];
  submitting: boolean;
  error: string | null;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

const TOO_EARLY_RETRY_MS = 1100;

/** 令牌失效后需要重新预览的错误码 → 对话框顶部提示。 */
const REPREVIEW_NOTICE: Record<string, Exclude<SyncConfirmNotice, null>> = {
  SYNC_CONFIRM_STALE: "stale",
  SYNC_CONFIRM_EXPIRED: "expired",
  SYNC_CONFIRM_USED: "used",
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, ms));

interface SyncNotificationsContextValue {
  /** 写入成功后登记撤销条（响应里带 `notification.outbox_id` / `undo_until` 时）。 */
  showApplied: (notification: SyncNotification | undefined) => void;
}

const SyncNotificationsContext =
  createContext<SyncNotificationsContextValue | null>(null);

export function useSyncNotifications(): SyncNotificationsContextValue | null {
  return useContext(SyncNotificationsContext);
}

/**
 * 挂载在会产生日程通知的页面（日历）上：登记确认对话框与撤销条的宿主。
 * 令牌、密码只在本组件的 React 状态里，不写入存储、日志或 URL。
 */
export function SyncConfirmProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const apiError = useApiErrorMessage();
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;
  const [queue, setQueue] = useState<SyncUndoState[]>([]);
  const undo = queue[0];

  const update = useCallback((patch: Partial<Session>) => {
    setSession((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const close = useCallback(() => setSession(null), []);

  const showApplied = useCallback((notification?: SyncNotification) => {
    if (
      !notification ||
      (notification.status !== "scheduled" && notification.status !== "none") ||
      !notification.outbox_id ||
      !notification.undo_until
    ) {
      return;
    }
    const until = Date.parse(notification.undo_until);
    if (!Number.isFinite(until)) return;
    const next: SyncUndoState = {
      version: notification.undo_version,
      phase: Date.now() < until ? "counting" : "done",
      outboxId: notification.outbox_id,
      resourceKind: notification.resource_kind,
      untilMs: until,
      recipientCount: notification.recipient_count ?? 0,
      mode: notification.mode,
      undoOnly: notification.kind === "undo_only",
      error: null,
    };
    setQueue((previous) => {
      if (
        previous.some(
          (item) =>
            item.outboxId === next.outboxId &&
            (item.version ?? 0) > (next.version ?? 0),
        )
      )
        return previous;
      return [
        next,
        ...previous.filter(
          (item) =>
            item.outboxId !== next.outboxId &&
            (item.phase === "counting" || item.phase === "undoing"),
        ),
      ];
    });
  }, []);

  const host = useMemo<SyncConfirmHost>(
    () => ({
      confirm<T>(request: ConfirmSessionRequest<T>): Promise<T> {
        const previous = sessionRef.current;
        previous?.reject(new SyncConfirmCancelledError());
        return new Promise<T>((resolve, reject) => {
          setSession({
            request: request as ConfirmSessionRequest<unknown>,
            preview: request.initial,
            notice: null,
            submitting: false,
            error: null,
            resolve: resolve as (value: unknown) => void,
            reject,
          });
        });
      },
      applied: showApplied,
    }),
    [showApplied],
  );

  useEffect(() => registerSyncConfirmHost(host), [host]);

  // 卸载时放弃未决会话，避免调用方 Promise 悬挂。
  useEffect(
    () => () => {
      sessionRef.current?.reject(new SyncConfirmCancelledError());
    },
    [],
  );

  const refreshSession = async (
    current: Session,
    notice: Exclude<SyncConfirmNotice, null>,
    cause: unknown,
  ) => {
    try {
      const next = await current.request.refresh();
      if (!next.plan.required || !next.confirm) {
        // 重新预览后服务端已不再要求确认：让调用方按原错误重试编辑。
        current.reject(cause);
        close();
        return;
      }
      update({
        preview: next,
        notice,
        extraAck: undefined,
        submitting: false,
        error: null,
      });
    } catch (err) {
      current.reject(err);
      close();
    }
  };

  const submit = async (ack: SyncAck, retried = false): Promise<void> => {
    const current = sessionRef.current;
    if (!current?.preview.confirm) return;
    update({ submitting: true, error: null });
    try {
      const result = await current.request.submit({
        token: current.preview.confirm.token,
        ack,
      });
      current.resolve(result);
      close();
    } catch (err) {
      const code = apiErrorCode(err);
      if (code && REPREVIEW_NOTICE[code]) {
        await refreshSession(current, REPREVIEW_NOTICE[code], err);
        return;
      }
      if (code === "SYNC_CONFIRM_TOO_EARLY" && !retried) {
        await sleep(TOO_EARLY_RETRY_MS);
        if (sessionRef.current) await submit(ack, true);
        return;
      }
      if (code === "SYNC_CONFIRM_ACK_REQUIRED") {
        update({
          submitting: false,
          notice: "ack",
          extraAck: requiredAckFromError(err),
          error: null,
        });
        return;
      }
      update({ submitting: false, error: apiError(err) });
    }
  };

  const cancel = () => {
    const current = sessionRef.current;
    if (!current || current.submitting) return;
    current.reject(new SyncConfirmCancelledError());
    close();
  };

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!undo) return;
    if (undo.phase !== "counting") {
      if (undo.phase === "undoing" || queue.length === 1) return;
      const timeout = window.setTimeout(
        () => setQueue((items) => items.filter((item) => item !== undo)),
        1200,
      );
      return () => window.clearTimeout(timeout);
    }
    const tick = () => {
      const current = Date.now();
      setNow(current);
      if (current >= undo.untilMs)
        setQueue((items) =>
          items.map((item) =>
            item === undo ? { ...item, phase: "done" } : item,
          ),
        );
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [undo, queue.length]);

  const performUndo = async () => {
    if (!undo || undo.phase !== "counting") return;
    const updateTarget = (
      phase: SyncUndoState["phase"],
      error: string | null = null,
    ) =>
      setQueue((items) =>
        items.map((item) =>
          item.outboxId === undo.outboxId && item.version === undo.version
            ? { ...item, phase, error }
            : item,
        ),
      );
    updateTarget("undoing");
    try {
      if (undo.version === undefined) await undoOutbox(undo.outboxId);
      else await undoOutbox(undo.outboxId, undo.version);
      updateTarget("undone");
      if (
        undo.resourceKind === "contacts" ||
        (!undo.resourceKind && undo.undoOnly)
      )
        void invalidateContactsCaches(queryClient);
      if (undo.resourceKind !== "contacts")
        void queryClient.invalidateQueries({
          queryKey: workspaceKeys.events(
            (getMailboxAddress() ?? "").toLowerCase(),
          ),
        });
      for (const key of [
        "workspace-trash",
        "people-events",
        "workspace-dav-sources",
        "workspace-sync-issues",
      ]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    } catch (err) {
      updateTarget(
        apiErrorCode(err) === "SYNC_UNDO_EXPIRED" ? "done" : "counting",
        apiError(err),
      );
    }
  };

  const contextValue = useMemo(() => ({ showApplied }), [showApplied]);

  return (
    <SyncNotificationsContext.Provider value={contextValue}>
      {children}
      {session && (
        <SyncConfirmDialog
          key={session.preview.confirm?.token ?? "preview"}
          preview={session.preview}
          notice={session.notice}
          extraAck={session.extraAck}
          submitting={session.submitting}
          error={session.error}
          onConfirm={(ack) => void submit(ack)}
          onCancel={cancel}
        />
      )}
      {undo && (
        <SyncUndoBar
          state={undo}
          onNext={
            queue.length > 1
              ? () =>
                  setQueue((items) =>
                    items.length > 1 ? [...items.slice(1), items[0]] : items,
                  )
              : undefined
          }
          now={now}
          onUndo={() => void performUndo()}
          key={`${undo.outboxId}-${undo.version}`}
          onDismiss={() =>
            setQueue((items) => items.filter((item) => item !== undo))
          }
          label={t("workspace.sync.undo.region")}
        />
      )}
    </SyncNotificationsContext.Provider>
  );
}

/**
 * App 级全局宿主：只挂载确认对话框与撤销条（无子节点），任何页面里的写入（日历、首页、邮件内的邀请应答……）
 * 遇到 428 都由它弹出确认。按需懒加载，不进入登录 / 控制台的首屏。
 */
export function SyncConfirmHostMount() {
  return <SyncConfirmProvider>{null}</SyncConfirmProvider>;
}
