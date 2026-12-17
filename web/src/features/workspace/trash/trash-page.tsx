import { useEffect, useMemo, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/notice-dialog";
import { toast } from "@/components/ui/toast";
import { WorkspacePageHeader } from "@/features/workspace/components/workspace-page-header";
import { useDocumentTitle } from "@/features/workspace/components/use-document-title";
import {
  vellumCard,
  wsBtnDangerOutline,
  wsBtnSecondarySm,
  wsSkeleton,
} from "@/features/workspace/components/vellum";
import { getMailboxAddress } from "@/features/mailbox/mailbox-api";
import { ApiRequestError, clearApiEtagCache } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { cn } from "@/lib/utils";
import type { TrashItem, TrashKind } from "../sync/sync-types";
import { TrashRow, type RowState } from "./trash-row";
import { TAB_KEYS, TrashToolbar } from "./trash-toolbar";
import {
  emptyTrash,
  listTrash,
  purgeTrashItem,
  restoreTrashItem,
  trashKey,
} from "./trash-api";

const PAGE_SIZE = 50;
/** F12: search runs on the server, so typing is debounced (300ms) before refetching. */
const SEARCH_DEBOUNCE_MS = 300;
const rowId = (item: Pick<TrashItem, "kind" | "id">) =>
  `${item.kind}:${item.id}`;
const EMPTY_KEYS: Record<TrashKind, string> = {
  event: "workspace.trash.empty_event",
  contact: "workspace.trash.empty_contact",
};
/** 回收站（`/workspace/trash`）：日历 / 通讯录两个标签，保留 30 天（设计 §9.3、§17.1）。 */
export function TrashPage() {
  const { t } = useTranslation();
  const apiError = useApiErrorMessage();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const scope = (getMailboxAddress() ?? "").toLowerCase();
  const kind: TrashKind =
    searchParams.get("kind") === "contact" ? "contact" : "event";
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [emptyOpen, setEmptyOpen] = useState(false);
  const [purgeTarget, setPurgeTarget] = useState<TrashItem | null>(null);

  useDocumentTitle(t("workspace.trash.title"));

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearch(search.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [search]);

  const list = useInfiniteQuery({
    queryKey: trashKey(scope, kind, debouncedSearch),
    queryFn: ({ pageParam, signal }) =>
      listTrash(kind, {
        cursor: pageParam,
        limit: PAGE_SIZE,
        signal,
        q: debouncedSearch,
      }),
    initialPageParam: "" as string,
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: Boolean(scope),
  });
  const items = useMemo(
    () => (list.data?.pages ?? []).flatMap((page) => page.items ?? []),
    [list.data],
  );
  const searching = debouncedSearch.length > 0;
  const visible = items;

  const refresh = async () => {
    clearApiEtagCache();
    await queryClient.invalidateQueries({ queryKey: ["workspace-trash"] });
    // 恢复后的日历 / 通讯录数据需要重新拉取。
    void queryClient.invalidateQueries({ queryKey: ["people-events"] });
    void queryClient.invalidateQueries({
      queryKey: workspaceKeys.events(scope),
    });
    void queryClient.invalidateQueries({ queryKey: ["people-contacts"] });
    void queryClient.invalidateQueries({ queryKey: ["workspace-dav-sources"] });
  };

  const setRow = (key: string, state: RowState | undefined) =>
    setRows((prev) => {
      const next = { ...prev };
      if (state) next[key] = state;
      else delete next[key];
      return next;
    });

  const restore = useMutation({
    mutationFn: (vars: { item: TrashItem; asCopy: boolean }) =>
      restoreTrashItem(vars.item.kind, vars.item.id, vars.asCopy),
    onSuccess: async (res, vars) => {
      setRow(rowId(vars.item), undefined);
      const destination = res.copied_to_default || res.relocated_to_default;
      toast.success(
        [
          res.copied || vars.asCopy
            ? t(
                destination
                  ? "workspace.trash.copied_default"
                  : "workspace.trash.copied",
              )
            : t(
                destination
                  ? "workspace.trash.restored_default"
                  : "workspace.trash.restored",
              ),
          res.recreated_upstream ? t("workspace.trash.restored_upstream") : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
      await refresh();
    },
    onError: async (err, vars) => {
      const key = rowId(vars.item);
      if (
        err instanceof ApiRequestError &&
        err.status === 409 &&
        err.code === "TRASH_RESTORE_CONFLICT"
      ) {
        setRow(key, { conflict: true });
      } else if (
        err instanceof ApiRequestError &&
        err.code === "TRASH_EXPIRED"
      ) {
        setRow(key, { expired: true });
        await refresh();
      } else {
        setRow(key, { error: apiError(err) });
        toast.error(apiError(err));
      }
    },
  });

  const purge = useMutation({
    mutationFn: (item: TrashItem) => purgeTrashItem(item.kind, item.id),
    onSuccess: async (_res, item) => {
      setRow(rowId(item), undefined);
      setPurgeTarget(null);
      toast.success(t("workspace.trash.purged"));
      await refresh();
    },
    onError: (err, item) => {
      // F7: a failed permanent delete must be visible and must not leave the
      // confirm dialog stuck open.
      setPurgeTarget(null);
      setRow(rowId(item), { error: apiError(err) });
      toast.error(apiError(err));
    },
  });

  const empty = useMutation({
    mutationFn: () => emptyTrash(kind),
    onSuccess: async () => {
      setEmptyOpen(false);
      toast.success(t("workspace.trash.emptied"));
      await refresh();
    },
    onError: (err) => {
      setEmptyOpen(false);
      toast.error(apiError(err));
    },
  });

  const busy = restore.isPending || purge.isPending || empty.isPending;
  const purgeTitle =
    (purgeTarget?.title ?? "").trim() || t("workspace.trash.untitled");

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-testid="trash-page"
    >
      <WorkspacePageHeader
        eyebrow={t("workspace.trash.eyebrow")}
        title={t("workspace.trash.title")}
        contentMaxWidthClass="max-w-3xl"
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={wsBtnDangerOutline}
            disabled={busy || items.length === 0}
            onClick={() => setEmptyOpen(true)}
            data-testid="trash-empty-button"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t("workspace.trash.empty_action")}
          </Button>
        }
      />
      <div className="ws-view-enter px-4 py-5 md:px-6">
        <div className="mx-auto w-full max-w-3xl space-y-4">
          <TrashToolbar
            kind={kind}
            onKindChange={(value) => {
              const next = new URLSearchParams(searchParams);
              next.set("kind", value);
              setSearchParams(next, { replace: true });
              setSearch("");
              setDebouncedSearch("");
            }}
            search={search}
            onSearchChange={setSearch}
          />
          {list.isPending && (
            <div
              role="status"
              aria-label={t("workspace.trash.loading")}
              className={cn(vellumCard, "space-y-3 p-5")}
            >
              <div className={cn(wsSkeleton, "h-12 w-full")} />
              <div className={cn(wsSkeleton, "h-12 w-full")} />
            </div>
          )}
          {list.isError && (
            <p role="alert" className="text-xs text-[var(--um-danger-text)]">
              {apiError(list.error)}
            </p>
          )}
          {!list.isPending && !list.isError && visible.length === 0 && (
            <div className={cn(vellumCard, "p-5")} data-testid="trash-empty">
              <EmptyState
                icon={<Trash2 className="h-5 w-5" />}
                title={
                  searching
                    ? t("workspace.trash.no_match")
                    : t(EMPTY_KEYS[kind])
                }
                description={t("workspace.trash.empty_description")}
              />
            </div>
          )}
          {visible.length > 0 && (
            <ul
              className={cn(
                vellumCard,
                "divide-y divide-[var(--um-border)] overflow-hidden",
              )}
              aria-label={t(TAB_KEYS[kind])}
            >
              {visible.map((item) => (
                <TrashRow
                  key={rowId(item)}
                  item={item}
                  state={rows[rowId(item)]}
                  busy={busy}
                  onRestore={(row, asCopy) =>
                    restore.mutate({ item: row, asCopy })
                  }
                  onPurge={(row) => setPurgeTarget(row)}
                />
              ))}
            </ul>
          )}
          {list.hasNextPage && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={wsBtnSecondarySm}
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {t("workspace.trash.load_more")}
              </Button>
            </div>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={emptyOpen}
        onOpenChange={(next) => {
          if (!empty.isPending) setEmptyOpen(next);
        }}
        title={t("workspace.trash.empty_title")}
        description={t("workspace.trash.empty_confirm")}
        confirmLabel={t("workspace.trash.empty_action")}
        destructive
        onConfirm={() => empty.mutateAsync().catch(() => undefined)}
      />
      <ConfirmDialog
        open={purgeTarget !== null}
        onOpenChange={(next) => {
          if (!purge.isPending && !next) setPurgeTarget(null);
        }}
        title={t("workspace.trash.purge")}
        description={
          purgeTarget
            ? t("workspace.trash.purge_confirm_item", {
                title: purgeTitle,
                // Locale owner: workspace.trash.purge_confirm_item
                // en = Permanent deletion of “{{title}}”. This cannot be undone.
                // zh = 永久删除“{{title}}”。此操作不可撤销。
                defaultValue: `${t("workspace.trash.purge_confirm")} ${purgeTitle}`,
              })
            : t("workspace.trash.purge_confirm")
        }
        confirmLabel={t("workspace.trash.purge")}
        destructive
        onConfirm={async () => {
          if (!purgeTarget) return;
          try {
            await purge.mutateAsync(purgeTarget);
          } catch {
            // onError already surfaced the toast and closed the dialog; swallow
            // here so ConfirmDialog's awaited handler never rejects.
          }
        }}
      />
    </div>
  );
}
