import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { type ColumnDef } from "@tanstack/react-table";
import { useTranslation } from "react-i18next";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useOptionalAuth } from "@/app/auth-context";
import {
  ApiRequestError,
  getSessionToken,
  parseApiErrorPayload,
  request,
} from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { formatH23DateTime } from "@/lib/format-h23";
import { consoleQueryKeys } from "@/lib/query/keys";
import { cn } from "@/lib/utils";
import {
  DataTable,
  DetailDrawer,
  InlineAlert,
  PageHeader,
} from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";

interface AuditLog {
  id: number;
  action: string;
  target_type?: string | null;
  target_id?: string | null;
  actor_user_id?: number | null;
  actor_ip?: string | null;
  created_at: string;
  detail?: { status?: number; outcome?: string; phase?: string };
}

const emptyFilters = {
  actor_user_id: "",
  action: "",
  target_type: "",
  target_id: "",
  from: "",
  to: "",
};

const ADVANCED_FILTER_KEYS: (keyof typeof emptyFilters)[] = [
  "target_type",
  "target_id",
  "actor_user_id",
  "from",
  "to",
];

function AuditResult({ detail }: { detail: AuditLog["detail"] }) {
  const { t } = useTranslation();
  const outcome = detail?.outcome;
  const label = () => {
    switch (outcome) {
      case "queued":
        return t("page.audit.outcome_queued");
      case "rescheduled":
        return t("page.audit.outcome_rescheduled");
      case "cancelled":
        return t("page.audit.outcome_cancelled");
      case "reconfirmed":
        return t("page.audit.outcome_reconfirmed");
      case "acknowledged":
        return t("page.audit.outcome_acknowledged");
      case "held":
        return t("page.audit.outcome_held");
      case "review_required":
        return t("page.audit.outcome_review_required");
      case "retrying":
        return t("page.audit.outcome_retrying");
      case "stopped":
        return t("page.audit.outcome_stopped");
      case "delivery_uncertain":
        return t("page.audit.outcome_delivery_uncertain");
      case "accepted_copy_pending":
        return t("page.audit.outcome_accepted_copy_pending");
      case "copy_saved":
        return t("page.audit.outcome_copy_saved");
      case "copy_repaired":
        return t("page.audit.outcome_copy_repaired");
      case "copy_held":
        return t("page.audit.outcome_copy_held");
      case "needs_review":
        return t("page.audit.outcome_needs_review");
      case "failed":
        return t("page.audit.outcome_failed");
      case "succeeded":
        return t("page.audit.outcome_succeeded");
      default:
        return outcome || t("page.audit.outcome_unknown");
    }
  };
  const variant =
    outcome === "succeeded" ||
    outcome === "copy_saved" ||
    outcome === "copy_repaired"
      ? "success"
      : outcome === "failed" ||
          outcome === "stopped" ||
          outcome === "delivery_uncertain" ||
          outcome === "needs_review"
        ? "destructive"
        : "secondary";
  return (
    <Badge
      variant={variant}
      className="max-w-full whitespace-normal break-words text-left"
    >
      {label()}
      {detail?.status ? " " + detail.status : ""}
    </Badge>
  );
}

export function AuditPage() {
  const { t, i18n } = useTranslation();
  const isZh = (i18n?.language ?? "zh-CN").toLowerCase().startsWith("zh");
  const auth = useOptionalAuth();
  const errorMessage = useApiErrorMessage();
  const mayExport = auth ? auth.hasPermission("audit:export") : false;

  const [filters, setFilters] = useState(emptyFilters);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [selectedLog, setSelectedLog] = useState<AuditLog | null>(null);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: consoleQueryKeys.auditLogs({ query, cursor }),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams(query);
      params.set("limit", "100");
      if (cursor) params.set("cursor", cursor);
      return request<{ logs: AuditLog[]; next_cursor?: string }>(
        `/api/v1/audit?${params.toString()}`,
        { signal },
      );
    },
  });

  const logs = data?.logs ?? [];
  const next = data?.next_cursor ?? "";

  const activeAdvancedCount = ADVANCED_FILTER_KEYS.filter(
    (key) => filters[key].trim().length > 0,
  ).length;
  const hasAnyFilter =
    Boolean(query) ||
    Object.values(filters).some((value) => value.trim().length > 0);

  const buildQueryString = (nextFilters: typeof emptyFilters) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(nextFilters)) {
      const trimmed = value.trim();
      if (trimmed) {
        params.set(
          key,
          key === "from" || key === "to"
            ? new Date(trimmed).toISOString()
            : trimmed,
        );
      }
    }
    return params.toString();
  };

  const apply = (event: FormEvent) => {
    event.preventDefault();
    setCursor("");
    setHistory([]);
    setQuery(buildQueryString(filters));
  };

  const resetAll = () => {
    setFilters(emptyFilters);
    setQuery("");
    setCursor("");
    setHistory([]);
  };

  const copySelectedJson = async () => {
    if (!selectedLog) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(selectedLog, null, 2));
      toast.success(t("action.copied", { defaultValue: "已复制" }));
    } catch {
      toast.error(t("common.copy_failed", { defaultValue: "复制失败" }));
    }
  };

  const download = async () => {
    setExporting(true);
    try {
      const token = getSessionToken();
      const response = await fetch(`/api/v1/audit/export?${query}`, {
        credentials: "include",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) {
        const parsed = parseApiErrorPayload(
          await response.json().catch(() => null),
        );
        throw new ApiRequestError(
          response.status,
          parsed ?? { error: { code: "REQUEST_FAILED" } },
        );
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "audit.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  const columns: ColumnDef<AuditLog, unknown>[] = [
    {
      id: "action",
      header: t("common.actions", { defaultValue: "操作" }),
      cell: ({ row }) => (
        <Badge variant="outline" className="font-mono text-xs">
          {row.original.action}
        </Badge>
      ),
    },
    {
      id: "target",
      header: t("page.audit.col_target", { defaultValue: "目标" }),
      cell: ({ row }) => (
        <span className="text-sm text-[var(--console-ink-secondary,var(--muted-foreground))] max-w-[240px] inline-block truncate align-bottom">
          {row.original.target_type ?? "—"} {row.original.target_id ?? ""}
        </span>
      ),
    },
    {
      id: "outcome",
      header: t("page.dashboard.status", { defaultValue: "结果" }),
      cell: ({ row }) => <AuditResult detail={row.original.detail} />,
    },
    {
      id: "actor",
      header: t("page.audit.col_actor", { defaultValue: "操作人与 IP" }),
      cell: ({ row }) => {
        const hasActor =
          row.original.actor_user_id !== null &&
          row.original.actor_user_id !== undefined;
        const ip = row.original.actor_ip?.trim();
        const label = hasActor
          ? `${t("page.audit.actor", { id: row.original.actor_user_id })}${ip ? ` · ${ip}` : ""}`
          : ip || "—";
        return (
          <span className="text-xs text-[var(--console-ink-secondary,var(--muted-foreground))] tabular-nums">
            {label}
          </span>
        );
      },
    },
    {
      id: "created_at",
      header: t("common.created_at", { defaultValue: "时间" }),
      cell: ({ row }) => (
        <span className="text-xs text-[var(--console-ink-muted,var(--muted-foreground))] tabular-nums">
          {formatH23DateTime(row.original.created_at)}
        </span>
      ),
    },
    {
      id: "view",
      header: () => <span className="sr-only">{t("common.actions")}</span>,
      cell: ({ row }) => (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="ghost"
            className="h-8 w-8 p-0 console-press"
            id={`audit-view-${row.original.id}`}
            aria-label={t("action.view", { defaultValue: "详情" })}
            onClick={(e) => {
              e.stopPropagation();
              setSelectedLog(row.original);
            }}
          >
            <Eye className="h-3.5 w-3.5" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6 console-view-enter">
      <PageHeader
        title={t("page.audit.title")}
        description={t("page.audit.subtitle")}
        actions={
          mayExport ? (
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs console-press"
              disabled={isLoading || exporting}
              onClick={() => void download()}
            >
              <Download className="h-3.5 w-3.5 mr-1.5" />
              {t("page.audit.export")}
            </Button>
          ) : undefined
        }
      />

      <form
        onSubmit={apply}
        aria-label={t("page.audit.filters")}
        className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)] px-3 py-2"
      >
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
            <div className="relative w-full sm:w-64">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                type="text"
                aria-label={t("page.audit.filter_action")}
                placeholder={t("page.audit.filter_action")}
                value={filters.action}
                onChange={(event) =>
                  setFilters((value) => ({
                    ...value,
                    action: event.target.value,
                  }))
                }
                className="h-8 pl-8 pr-7 text-xs sm:text-sm bg-[var(--console-surface-subtle,var(--background))] border-[var(--console-border-strong,var(--input))]"
              />
              {filters.action && (
                <button
                  type="button"
                  aria-label={t("action.clear", { defaultValue: "清空" })}
                  onClick={() =>
                    setFilters((value) => ({ ...value, action: "" }))
                  }
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <Button
              type="button"
              size="sm"
              variant={
                advancedOpen || activeAdvancedCount > 0
                  ? "secondary"
                  : "outline"
              }
              className="h-8 text-xs console-press"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((prev) => !prev)}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 mr-1.5" />
              {t("page.audit.advanced_filters", {
                defaultValue: isZh ? "高级筛选" : "Advanced filters",
              })}
              {activeAdvancedCount > 0 && (
                <span className="ml-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-[10px] font-medium text-background tabular-nums">
                  {activeAdvancedCount}
                </span>
              )}
            </Button>

            <Button
              size="sm"
              className="h-8 text-xs console-press"
              disabled={isFetching}
              type="submit"
            >
              {t("page.audit.apply")}
            </Button>

            {hasAnyFilter && (
              <Button
                size="sm"
                variant="ghost"
                type="button"
                className="h-8 text-xs text-muted-foreground hover:text-foreground console-press"
                onClick={resetAll}
              >
                <RotateCcw className="h-3.5 w-3.5 mr-1" />
                {t("action.reset", { defaultValue: "重置" })}
              </Button>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 shrink-0 w-full sm:w-auto">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 shrink-0 text-xs console-press"
              disabled={isFetching}
              onClick={() => void refetch()}
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5 mr-1.5",
                  isFetching && "animate-spin",
                )}
              />
              {t("action.refresh", { defaultValue: "刷新" })}
            </Button>
          </div>
        </div>

        {advancedOpen && (
          <div className="mt-2.5 grid gap-3 border-t border-[var(--console-border,var(--border))] pt-3 sm:grid-cols-2 lg:grid-cols-5">
            {ADVANCED_FILTER_KEYS.map((key) => (
              <label key={key} className="space-y-1 text-xs font-medium block">
                <span className="text-[var(--console-ink-secondary,var(--muted-foreground))]">
                  {t(`page.audit.filter_${key}`)}
                </span>
                <Input
                  type={
                    key === "from" || key === "to"
                      ? "datetime-local"
                      : key === "actor_user_id"
                        ? "number"
                        : "text"
                  }
                  min={key === "actor_user_id" ? 1 : undefined}
                  value={filters[key]}
                  onChange={(event) =>
                    setFilters((value) => ({
                      ...value,
                      [key]: event.target.value,
                    }))
                  }
                  className="h-8 text-xs bg-[var(--console-surface-subtle,var(--background))] border-[var(--console-border-strong,var(--input))]"
                />
              </label>
            ))}
          </div>
        )}
      </form>

      {error && (
        <InlineAlert
          variant="destructive"
          message={errorMessage(error)}
          action={
            <Button
              size="sm"
              variant="outline"
              className="h-8 console-press"
              onClick={() => void refetch()}
            >
              {t("action.retry")}
            </Button>
          }
        />
      )}

      <div className="space-y-3">
        <DataTable
          columns={columns}
          data={logs}
          getRowId={(l) => String(l.id)}
          loading={isLoading}
          emptyIcon={<ScrollText className="h-5 w-5" />}
          emptyTitle={t("page.audit.empty")}
          onRowClick={(log) => setSelectedLog(log)}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--console-ink-muted,var(--muted-foreground))]">
          <span className="tabular-nums">
            {t("page.audit.page", { number: history.length + 1 })}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className="h-8 console-press"
              disabled={isFetching || history.length === 0}
              onClick={() => {
                setCursor(history[history.length - 1] ?? "");
                setHistory((value) => value.slice(0, -1));
              }}
            >
              <ChevronLeft className="h-3.5 w-3.5 mr-1" />
              {t("page.audit.previous")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-8 console-press"
              disabled={isFetching || !next}
              onClick={() => {
                setHistory((value) => [...value, cursor]);
                setCursor(next);
              }}
            >
              {t("page.audit.next")}
              <ChevronRight className="h-3.5 w-3.5 ml-1" />
            </Button>
          </div>
        </div>
      </div>

      <DetailDrawer
        open={selectedLog !== null}
        onOpenChange={(open) => !open && setSelectedLog(null)}
        title={selectedLog?.action ?? ""}
        description={
          selectedLog ? formatH23DateTime(selectedLog.created_at) : undefined
        }
      >
        {selectedLog && (
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-3.5 text-xs">
              <div className="space-y-1">
                <dt className="text-[var(--console-ink-muted,var(--muted-foreground))]">
                  {t("page.dashboard.status", { defaultValue: "结果" })}
                </dt>
                <dd>
                  <AuditResult detail={selectedLog.detail} />
                </dd>
              </div>
              <div className="space-y-1">
                <dt className="text-[var(--console-ink-muted,var(--muted-foreground))]">
                  {t("page.audit.col_actor", { defaultValue: "操作人" })}
                </dt>
                <dd className="font-mono text-foreground tabular-nums break-all">
                  {selectedLog.actor_user_id !== null &&
                  selectedLog.actor_user_id !== undefined
                    ? `${t("page.audit.actor", {
                        id: selectedLog.actor_user_id,
                      })}${selectedLog.actor_ip ? ` · ${selectedLog.actor_ip}` : ""}`
                    : selectedLog.actor_ip || "—"}
                </dd>
              </div>
              <div className="space-y-1 col-span-2">
                <dt className="text-[var(--console-ink-muted,var(--muted-foreground))]">
                  {t("page.audit.col_target", { defaultValue: "操作目标" })}
                </dt>
                <dd className="font-mono text-foreground break-all">
                  {selectedLog.target_type ?? "—"} {selectedLog.target_id ?? ""}
                </dd>
              </div>
            </dl>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))]">
                  JSON
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-xs console-press"
                  onClick={() => void copySelectedJson()}
                >
                  <Copy className="h-3 w-3 mr-1" />
                  {t("action.copy", { defaultValue: "复制" })}
                </Button>
              </div>
              <pre className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-4 text-xs font-mono leading-relaxed text-foreground overflow-x-auto whitespace-pre-wrap break-all">
                {JSON.stringify(selectedLog, null, 2)}
              </pre>
            </div>
          </div>
        )}
      </DetailDrawer>
    </div>
  );
}
