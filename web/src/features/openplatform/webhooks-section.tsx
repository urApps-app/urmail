import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Webhook,
} from "lucide-react";
import { useOptionalAuth } from "@/app/auth-context";
import { InlineAlert } from "@/components/console";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { formatH23DateTime } from "@/lib/format-h23";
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
import { toast } from "@/components/ui/toast";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { OneTimeSecretDialog } from "./secret-dialog";
import type { WebhookDelivery, WebhookEndpoint } from "./types";

const STANDARD_WEBHOOK_EVENTS = [
  "tenant.created.v1",
  "tenant.suspended.v1",
  "domain.verified.v1",
  "domain.dns_error.v1",
  "mailbox.created.v1",
  "mailbox.updated.v1",
  "mailbox.deleted.v1",
  "alias.changed.v1",
  "auth.login_succeeded.v1",
  "auth.login_failed_anomaly.v1",
  "auth.mfa_changed.v1",
  "message.received.v1",
  "inbound.route_matched.v1",
  "delivery.sent.v1",
  "delivery.bounced.v1",
  "delivery.complained.v1",
  "quota.warning.v1",
  "quota.exceeded.v1",
  "bounce_rate.high.v1",
  "backup.completed.v1",
  "backup.failed.v1",
];

function safeOrigin(raw: string) {
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
}

export function WebhooksSection() {
  const auth = useOptionalAuth();
  const { t } = useTranslation();
  const read =
    auth?.hasAnyPermission("open_api:read", "open_api:write") ?? false;
  const write = auth?.hasPermission("open_api:write") ?? false;
  const scope = JSON.stringify([
    auth?.user?.id,
    auth?.currentTenant?.id,
    auth?.domainScope,
    auth?.allowedDomainIds,
  ]);
  const previous = useRef(write);
  useEffect(() => {
    if (previous.current && !write)
      toast.error(t("page.open_platform.webhooks.write_revoked"));
    previous.current = write;
  }, [t, write]);
  if (!read) return null;
  return <EndpointList key={scope + write} scope={scope} canWrite={write} />;
}

function EndpointList({
  scope,
  canWrite,
}: {
  scope: string;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  const errorMessage = useApiErrorMessage();
  const live = useRef(false);
  const listEpoch = useRef(0);
  const logEpoch = useRef(0);
  const active = useRef<number | null>(null);
  const replayLock = useRef(false);
  const [replaying, setReplaying] = useState<number | null>(null);
  const [uncertain, setUncertain] = useState<number[]>([]);
  const [missingReceipt, setMissingReceipt] = useState<string | null>(null);
  const receiptKey = (ep: number, id: number) =>
    `urmail:replay:${scope}:${ep}:${id}`;
  function pending(ep: number, id: number) {
    try {
      return sessionStorage.getItem(receiptKey(ep, id));
    } catch {
      return null;
    }
  }
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      listEpoch.current += 1;
      logEpoch.current += 1;
    };
  }, []);

  const [webhooks, setWebhooks] = useState<WebhookEndpoint[]>([]);
  const [loadingWebhooks, setLoadingWebhooks] = useState(true);
  const [webhooksError, setWebhooksError] = useState<string | null>(null);

  // Webhook delivery log state
  const [expandedEndpointId, setExpandedEndpointId] = useState<number | null>(
    null,
  );
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [deliveriesNextCursor, setDeliveriesNextCursor] = useState<string>("");
  const [deliveriesHasMore, setDeliveriesHasMore] = useState(false);
  const [loadingDeliveries, setLoadingDeliveries] = useState(false);

  // Create webhook dialog
  const [createWebhookOpen, setCreateWebhookOpen] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookEvents, setWebhookEvents] = useState<string[]>([
    "message.received.v1",
    "delivery.sent.v1",
  ]);
  const [creatingWebhook, setCreatingWebhook] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WebhookEndpoint | null>(
    null,
  );

  const loadWebhooks = useCallback(async () => {
    if (!live.current) return;
    const epoch = ++listEpoch.current;
    logEpoch.current++;
    active.current = null;
    setExpandedEndpointId(null);
    setDeliveries([]);
    setLoadingWebhooks(true);
    setWebhooksError(null);
    try {
      const res = await request<
        { webhooks?: WebhookEndpoint[] } | WebhookEndpoint[]
      >("/api/open/v1/webhooks", { cache: "no-store" });
      if (epoch !== listEpoch.current) return;
      setWebhooks(Array.isArray(res) ? res : (res.webhooks ?? []));
    } catch (err: unknown) {
      if (epoch === listEpoch.current) setWebhooksError(errorMessage(err));
    } finally {
      if (epoch === listEpoch.current) setLoadingWebhooks(false);
    }
  }, [errorMessage]);

  useEffect(() => {
    void loadWebhooks();
  }, [loadWebhooks]);

  const loadDeliveries = async (endpointId: number, cursor = "") => {
    if (active.current !== endpointId || !live.current) return;
    const epoch = ++logEpoch.current;
    if (!cursor) {
      setDeliveries([]);
      setDeliveriesHasMore(false);
      setDeliveriesNextCursor("");
    }
    setLoadingDeliveries(true);
    try {
      const qs = cursor
        ? `?cursor=${encodeURIComponent(cursor)}&limit=10`
        : "?limit=10";
      const res = await request<{
        items?: WebhookDelivery[];
        page_info?: { next_cursor?: string; has_more?: boolean };
      }>(`/api/open/v1/webhooks/${endpointId}/deliveries${qs}`, {
        cache: "no-store",
      });
      if (epoch !== logEpoch.current) return;
      if (res.items?.some((row) => row.endpoint_id !== endpointId))
        throw new Error("Delivery endpoint mismatch");
      setDeliveries((prev) =>
        cursor ? [...prev, ...(res.items ?? [])] : (res.items ?? []),
      );
      setDeliveriesNextCursor(res.page_info?.next_cursor ?? "");
      setDeliveriesHasMore(Boolean(res.page_info?.has_more));
    } catch (err: unknown) {
      if (epoch === logEpoch.current) toast.error(errorMessage(err));
    } finally {
      if (epoch === logEpoch.current) setLoadingDeliveries(false);
    }
  };

  const handleToggleExpandDeliveries = (endpointId: number) => {
    logEpoch.current++;
    if (expandedEndpointId === endpointId) {
      active.current = null;
      setExpandedEndpointId(null);
      setDeliveries([]);
      return;
    }
    active.current = endpointId;
    setExpandedEndpointId(endpointId);
    void loadDeliveries(endpointId);
  };
  const handleCreateWebhook = async (e: FormEvent) => {
    e.preventDefault();
    if (!canWrite || creatingWebhook || !webhookUrl.trim()) return;
    setCreatingWebhook(true);
    try {
      const res = await request<{ secret?: string }>("/api/open/v1/webhooks", {
        method: "POST",
        body: {
          url: webhookUrl.trim(),
          event_types: webhookEvents,
        },
      });
      setCreateWebhookOpen(false);
      setWebhookUrl("");
      if (res.secret) setRevealedSecret(res.secret);
      await loadWebhooks();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setCreatingWebhook(false);
    }
  };

  const handleToggleWebhook = async (wh: WebhookEndpoint) => {
    if (!canWrite) return;
    try {
      await request(`/api/open/v1/webhooks/${wh.id}`, {
        method: "PATCH",
        body: { enabled: !wh.enabled },
      });
      await loadWebhooks();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    }
  };

  const handleDeleteWebhook = async () => {
    if (!canWrite || !deleteTarget) return;
    try {
      await request(`/api/open/v1/webhooks/${deleteTarget.id}`, {
        method: "DELETE",
      });
      setDeleteTarget(null);
      await loadWebhooks();
    } catch (err: unknown) {
      setDeleteTarget(null);
      toast.error(errorMessage(err));
    }
  };

  const handleReplayDelivery = async (del: WebhookDelivery) => {
    const ep = expandedEndpointId;
    if (
      !canWrite ||
      ep === null ||
      del.endpoint_id !== ep ||
      active.current !== ep ||
      replayLock.current ||
      loadingDeliveries ||
      !deliveries.includes(del)
    )
      return;
    const epoch = logEpoch.current;
    const path = `/api/open/v1/webhooks/deliveries/${del.id}/replay?endpoint_id=${ep}`;
    const storageKey = receiptKey(ep, del.id);
    const prior = pending(ep, del.id);
    if (!prior && uncertain.includes(del.id)) {
      toast.error(t("page.open_platform.webhooks.replay_unknown"));
      return;
    }
    const key = prior ?? crypto.randomUUID();
    replayLock.current = true;
    setReplaying(del.id);
    const clear = () => {
      setMissingReceipt(null);
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        /* Storage may be disabled. */
      }
      setUncertain((rows) => rows.filter((id) => id !== del.id));
    };
    try {
      if (!prior) {
        try {
          sessionStorage.setItem(storageKey, key);
        } catch {
          toast.error(t("page.open_platform.webhooks.storage_required"));
          return;
        }
      }
      const lookup = async () => {
        const res = await request<{ delivery_id: number }>(path, {
          method: "GET",
          cache: "no-store",
          idempotencyKey: key,
        });
        if (!res?.delivery_id) throw new Error("Missing receipt");
      };
      if (prior && prior !== missingReceipt) {
        await lookup();
      } else {
        try {
          await request<void>(path, {
            method: "POST",
            idempotencyKey: key,
            acceptEmpty202: true,
          });
        } catch (err) {
          const code = (err as { status?: number })?.status;
          if (code && [400, 401, 403, 404, 409, 422, 429].includes(code)) {
            clear();
            if (epoch === logEpoch.current) toast.error(errorMessage(err));
            return;
          }
          if (!live.current) return;
          await lookup();
        }
      }
      clear();
      if (epoch === logEpoch.current) {
        toast.success(
          t("page.open_platform.webhooks.replay_queued", { id: del.id }),
        );
        void loadDeliveries(ep);
      }
    } catch (err) {
      const receipt = err as { status?: number; code?: string };
      const missing =
        receipt?.status === 404 && receipt.code === "REPLAY_RECEIPT_NOT_FOUND";
      setMissingReceipt(missing ? key : null);
      setUncertain((rows) =>
        rows.includes(del.id) ? rows : [...rows, del.id],
      );
      if (epoch === logEpoch.current)
        toast.error(
          t(
            missing
              ? "page.open_platform.webhooks.replay_missing"
              : "page.open_platform.webhooks.replay_unknown",
          ),
        );
    } finally {
      replayLock.current = false;
      setReplaying(null);
    }
  };
  return (
    <div className="space-y-6">
      <Card className="border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]">
        <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Webhook className="h-4 w-4 text-primary" />
              {t("page.open_platform.webhooks.title")}
            </CardTitle>
            <CardDescription>
              {t("page.open_platform.webhooks.desc")}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs console-press"
              onClick={() => void loadWebhooks()}
              disabled={loadingWebhooks}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingWebhooks ? "animate-spin" : ""}`}
              />
              {t("action.refresh")}
            </Button>
            {canWrite && (
              <Button
                size="sm"
                className="h-8 gap-1.5 text-xs console-press"
                onClick={() => setCreateWebhookOpen(true)}
              >
                <Plus className="h-3.5 w-3.5" />
                {t("page.open_platform.webhooks.create")}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {loadingWebhooks ? (
            <Skeleton className="h-24 w-full console-skeleton-fade" />
          ) : webhooksError ? (
            <InlineAlert variant="destructive" message={webhooksError} />
          ) : webhooks.length === 0 ? (
            <EmptyState
              icon={<Webhook className="h-6 w-6" />}
              title={t("page.open_platform.webhooks.empty_title")}
              description={t("page.open_platform.webhooks.empty_desc")}
            />
          ) : (
            <div className="space-y-3">
              <div className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)] overflow-x-clip">
                <Table className="min-w-[600px]">
                  <TableHeader className="bg-[var(--console-surface-subtle,var(--muted))]">
                    <TableRow className="border-b border-[var(--console-border,var(--border))] hover:bg-transparent">
                      <TableHead className="h-9 px-3.5 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                        {t("page.open_platform.webhooks.url")}
                      </TableHead>
                      <TableHead className="h-9 px-3.5 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                        {t("page.open_platform.webhooks.events")}
                      </TableHead>
                      <TableHead className="h-9 px-3.5 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                        {t("page.open_platform.common.status")}
                      </TableHead>
                      <TableHead className="h-9 px-3.5 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                        {t("page.open_platform.common.created_at")}
                      </TableHead>
                      <TableHead className="h-9 px-3.5 text-right text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                        {t("page.open_platform.common.actions")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {webhooks.map((wh) => {
                      const isExpanded = expandedEndpointId === wh.id;
                      return (
                        <TableRow
                          key={wh.id}
                          className="h-11 border-b border-[var(--console-border,var(--border))] hover:bg-[var(--console-surface-hover,var(--muted))]"
                        >
                          <TableCell className="px-3.5 py-2.5 font-mono text-xs max-w-xs truncate whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() =>
                                handleToggleExpandDeliveries(wh.id)
                              }
                              className="inline-flex items-center gap-1.5 hover:underline cursor-pointer"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                              )}
                              <span>{wh.url}</span>
                            </button>
                          </TableCell>
                          <TableCell className="px-3.5 py-2.5">
                            <div className="flex flex-wrap gap-1 max-w-xs">
                              {(wh.event_types ?? []).map((ev) => (
                                <Badge
                                  key={ev}
                                  variant="secondary"
                                  className="font-mono text-[11px]"
                                >
                                  {ev}
                                </Badge>
                              ))}
                            </div>
                          </TableCell>
                          <TableCell className="px-3.5 py-2.5 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              {canWrite && (
                                <Switch
                                  checked={wh.enabled}
                                  onCheckedChange={() =>
                                    void handleToggleWebhook(wh)
                                  }
                                  aria-label={wh.url}
                                />
                              )}
                              <Badge
                                variant={wh.enabled ? "success" : "secondary"}
                              >
                                {wh.enabled
                                  ? t("status.active")
                                  : t("status.disabled")}
                              </Badge>
                              {wh.consecutive_failures > 0 && (
                                <span className="text-xs text-destructive tabular-nums">
                                  ({wh.consecutive_failures})
                                </span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="px-3.5 py-2.5 text-xs text-muted-foreground tabular-nums whitespace-nowrap">
                            {formatH23DateTime(wh.created_at)}
                          </TableCell>
                          <TableCell className="px-3.5 py-2.5 text-right space-x-1 whitespace-nowrap">
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 text-xs console-press"
                              onClick={() =>
                                handleToggleExpandDeliveries(wh.id)
                              }
                            >
                              {t("page.open_platform.webhooks.deliveries")}
                            </Button>
                            {canWrite && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs text-destructive hover:text-destructive"
                                onClick={() => setDeleteTarget(wh)}
                              >
                                <Trash2 className="h-3.5 w-3.5 mr-1" />
                                {t("action.delete")}
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              {expandedEndpointId !== null && (
                <div className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold tabular-nums">
                      {t("page.open_platform.webhooks.delivery_logs_title", {
                        id: expandedEndpointId,
                      })}{" "}
                      {safeOrigin(
                        webhooks.find((wh) => wh.id === expandedEndpointId)
                          ?.url ?? "",
                      )}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs console-press"
                      onClick={() => void loadDeliveries(expandedEndpointId)}
                    >
                      <RefreshCw className="h-3 w-3 mr-1" />
                      {t("action.refresh")}
                    </Button>
                  </div>
                  {loadingDeliveries && deliveries.length === 0 ? (
                    <Skeleton className="h-16 w-full console-skeleton-fade" />
                  ) : deliveries.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {t("page.open_platform.webhooks.no_deliveries")}
                    </p>
                  ) : (
                    <div className="rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] overflow-x-clip">
                      <Table className="min-w-[560px]">
                        <TableHeader className="bg-[var(--console-surface-subtle,var(--muted))]">
                          <TableRow className="border-b border-[var(--console-border,var(--border))] hover:bg-transparent">
                            <TableHead className="h-8 px-3 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                              ID
                            </TableHead>
                            <TableHead className="h-8 px-3 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                              {t("page.open_platform.webhooks.events")}
                            </TableHead>
                            <TableHead className="h-8 px-3 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                              {t("page.open_platform.common.status")}
                            </TableHead>
                            <TableHead className="h-8 px-3 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                              HTTP
                            </TableHead>
                            <TableHead className="h-8 px-3 text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                              {t("page.open_platform.common.created_at")}
                            </TableHead>
                            <TableHead className="h-8 px-3 text-right text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))] whitespace-nowrap">
                              {t("page.open_platform.common.actions")}
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {deliveries.map((del) => (
                            <TableRow
                              key={del.id}
                              className="h-10 border-b border-[var(--console-border,var(--border))] hover:bg-[var(--console-surface-hover,var(--muted))]"
                            >
                              <TableCell className="px-3 py-2 font-mono text-xs tabular-nums whitespace-nowrap">
                                #{del.id}{" "}
                                {del.replay_of
                                  ? t(
                                      "page.open_platform.webhooks.replayed_from",
                                      { id: del.replay_of },
                                    )
                                  : null}
                                {del.next_retry_at &&
                                  t("page.open_platform.webhooks.retry_at", {
                                    time: formatH23DateTime(del.next_retry_at),
                                  })}
                              </TableCell>
                              <TableCell className="px-3 py-2 font-mono text-xs whitespace-nowrap">
                                {del.event_type}
                              </TableCell>
                              <TableCell className="px-3 py-2 whitespace-nowrap">
                                <Badge
                                  variant={
                                    del.status === "delivered"
                                      ? "success"
                                      : del.status === "failed"
                                        ? "destructive"
                                        : "secondary"
                                  }
                                >
                                  {del.status}
                                </Badge>
                              </TableCell>
                              <TableCell className="px-3 py-2 font-mono text-xs tabular-nums whitespace-nowrap">
                                {del.http_status ?? "-"}
                              </TableCell>
                              <TableCell className="px-3 py-2 text-xs text-muted-foreground tabular-nums whitespace-nowrap">
                                {formatH23DateTime(del.created_at)}
                              </TableCell>
                              <TableCell className="px-3 py-2 text-right whitespace-nowrap">
                                {canWrite && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-7 text-xs gap-1 console-press"
                                    disabled={
                                      replaying !== null ||
                                      loadingDeliveries ||
                                      del.endpoint_id !== expandedEndpointId
                                    }
                                    onClick={() =>
                                      void handleReplayDelivery(del)
                                    }
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    {t(
                                      missingReceipt &&
                                        missingReceipt ===
                                          pending(del.endpoint_id, del.id)
                                        ? "page.open_platform.webhooks.retry_same_request"
                                        : pending(del.endpoint_id, del.id) ||
                                            uncertain.includes(del.id)
                                          ? "page.open_platform.webhooks.replay_check"
                                          : "page.open_platform.webhooks.replay_button",
                                    )}
                                  </Button>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                  {!loadingDeliveries &&
                    deliveriesHasMore &&
                    deliveriesNextCursor && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs console-press"
                        onClick={() =>
                          void loadDeliveries(
                            expandedEndpointId,
                            deliveriesNextCursor,
                          )
                        }
                      >
                        {t("page.open_platform.common.load_more")}
                      </Button>
                    )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Create Webhook Dialog */}
      <Dialog open={createWebhookOpen} onOpenChange={setCreateWebhookOpen}>
        <DialogContent className="max-w-lg max-h-[calc(100dvh-1.5rem)] overflow-y-auto overscroll-contain scroll-py-4">
          <DialogHeader>
            <DialogTitle>{t("page.open_platform.webhooks.create")}</DialogTitle>
            <DialogDescription>
              {t("page.open_platform.webhooks.create_desc")}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => void handleCreateWebhook(e)}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <label htmlFor="webhook-url" className="text-xs font-medium">
                {t("page.open_platform.webhooks.url")}
              </label>
              <Input
                type="url"
                id="webhook-url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://hooks.example.com/urmail"
                required
              />
            </div>
            <fieldset className="min-w-0 space-y-1.5">
              <legend className="text-xs font-medium">
                {t("page.open_platform.webhooks.events")}
              </legend>
              <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto rounded-md border p-2">
                {STANDARD_WEBHOOK_EVENTS.map((ev) => {
                  const selected = webhookEvents.includes(ev);
                  return (
                    <button
                      key={ev}
                      aria-pressed={selected}
                      type="button"
                      onClick={() =>
                        setWebhookEvents(
                          selected
                            ? webhookEvents.filter((x) => x !== ev)
                            : [...webhookEvents, ev],
                        )
                      }
                      className={`px-2 py-1 rounded text-[11px] font-mono border cursor-pointer ${
                        selected
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background hover:bg-muted border-border"
                      }`}
                    >
                      {ev}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateWebhookOpen(false)}
              >
                {t("action.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={
                  creatingWebhook ||
                  !webhookUrl.trim() ||
                  webhookEvents.length === 0
                }
              >
                {t("action.create")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <OneTimeSecretDialog
        open={Boolean(revealedSecret)}
        onOpenChange={(open) => {
          if (!open) setRevealedSecret(null);
        }}
        title={t("page.open_platform.webhooks.secret_title")}
        description={t("page.open_platform.webhooks.secret_desc")}
        secret={revealedSecret ?? ""}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t("page.open_platform.webhooks.delete_confirm_title")}
        description={t("page.open_platform.webhooks.delete_confirm_desc", {
          url: deleteTarget?.url ?? "",
        })}
        confirmLabel={t("action.delete")}
        destructive
        onConfirm={handleDeleteWebhook}
      />
    </div>
  );
}
