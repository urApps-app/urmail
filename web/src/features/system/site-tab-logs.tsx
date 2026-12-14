import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Search } from "lucide-react";
import { formatBytes } from "@/lib/format-bytes";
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  querySiteLogs,
  type CaddySiteInput,
  type SiteLogsResponse,
} from "./caddy-acme-api";

interface Props {
  siteId: number;
  draft: CaddySiteInput;
  onChange: (updater: (prev: CaddySiteInput) => CaddySiteInput) => void;
  onPreview: () => Promise<void>;
}

export function SiteTabLogs({ siteId, draft, onChange, onPreview }: Props) {
  const { t } = useTranslation();

  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [logs, setLogs] = useState<SiteLogsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await querySiteLogs(siteId, {
        type: "access",
        status: statusFilter === "all" ? "" : statusFilter,
        q: searchQuery.trim(),
        limit: 150,
      });
      setLogs(res);
    } catch {
      setLogs(null);
    } finally {
      setLoading(false);
    }
  }, [siteId, statusFilter, searchQuery]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const summary = logs?.summary;

  const cardClass =
    "border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]";

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className={cardClass}>
          <CardHeader className="pb-2">
            <CardDescription>
              {t("site_workbench.logs_total_requests")}
            </CardDescription>
            <CardTitle className="text-xl tabular-nums">
              {summary?.total_requests ?? 0}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card className={cardClass}>
          <CardHeader className="pb-2">
            <CardDescription>
              {t("site_workbench.logs_2xx_3xx")}
            </CardDescription>
            <CardTitle className="text-xl tabular-nums">
              {(summary?.status_2xx ?? 0) + (summary?.status_3xx ?? 0)}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card className={cardClass}>
          <CardHeader className="pb-2">
            <CardDescription>
              {t("site_workbench.logs_4xx_5xx")}
            </CardDescription>
            <CardTitle className="text-xl tabular-nums">
              {(summary?.status_4xx ?? 0) + (summary?.status_5xx ?? 0)}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card className={cardClass}>
          <CardHeader className="pb-2">
            <CardDescription>
              {t("site_workbench.logs_total_bytes")}
            </CardDescription>
            <CardTitle className="text-xl tabular-nums">
              {formatBytes(summary?.total_bytes ?? 0)}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card className={cardClass}>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-base">
              {t("site_workbench.logs_title")}
            </CardTitle>
            <CardDescription>
              {logs?.log_file_present
                ? t("site_workbench.logs_present_desc")
                : t("site_workbench.logs_absent_desc")}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="relative w-48">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("site_workbench.logs_search_ph")}
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="h-8 w-28 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t("site_workbench.logs_all_status")}
                </SelectItem>
                <SelectItem value="2xx">2xx</SelectItem>
                <SelectItem value="3xx">3xx</SelectItem>
                <SelectItem value="4xx">4xx</SelectItem>
                <SelectItem value="5xx">5xx</SelectItem>
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              className="h-8 console-press"
              disabled={loading}
              onClick={() => void loadLogs()}
            >
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              {t("action.refresh")}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-[var(--console-radius-md,6px)] border border-[var(--console-border,var(--border))]">
            <Table className="min-w-[640px]">
              <TableHeader>
                <TableRow className="bg-[var(--console-surface-subtle,var(--muted))] hover:bg-[var(--console-surface-subtle,var(--muted))]">
                  <TableHead className="whitespace-nowrap">
                    {t("site_workbench.logs_col_time")}
                  </TableHead>
                  <TableHead className="whitespace-nowrap">
                    {t("site_workbench.logs_col_status")}
                  </TableHead>
                  <TableHead className="whitespace-nowrap">
                    {t("site_workbench.logs_col_method_uri")}
                  </TableHead>
                  <TableHead className="whitespace-nowrap">
                    {t("site_workbench.logs_col_client_ip")}
                  </TableHead>
                  <TableHead className="text-right whitespace-nowrap">
                    {t("site_workbench.logs_col_duration_size")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(logs?.entries ?? []).length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={5}
                      className="py-6 text-center text-sm text-muted-foreground"
                    >
                      {t("site_workbench.logs_empty")}
                    </TableCell>
                  </TableRow>
                ) : (
                  (logs?.entries ?? []).map((e, i) => (
                    <TableRow
                      key={i}
                      className="hover:bg-[var(--console-surface-hover,var(--accent))]"
                    >
                      <TableCell className="font-mono text-xs tabular-nums whitespace-nowrap">
                        {formatH23DateTime(e.timestamp)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Badge
                          className="tabular-nums"
                          variant={
                            e.status >= 500
                              ? "destructive"
                              : e.status >= 400
                                ? "warning"
                                : e.status >= 300
                                  ? "secondary"
                                  : "success"
                          }
                        >
                          {e.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs max-w-md truncate">
                        {e.method} {e.path}
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums whitespace-nowrap">
                        {e.remote_ip}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums whitespace-nowrap">
                        {(e.duration * 1000).toFixed(1)} ms ·{" "}
                        {formatBytes(e.size)}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card className={cardClass}>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base">
              {t("caddy_sites.custom_directives", {
                defaultValue: "受控高级 Caddyfile 指令",
              })}
            </CardTitle>
            <CardDescription>
              {t("site_workbench.custom_directives_desc")}
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 console-press"
            onClick={() => void onPreview()}
          >
            {t("caddy_sites.preview_validate", {
              defaultValue: "试渲染与预校验",
            })}
          </Button>
        </CardHeader>
        <CardContent>
          <textarea
            className="min-h-36 w-full rounded-md border border-[var(--console-border-strong,var(--input))] bg-[var(--console-surface,var(--background))] px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={draft.custom_directives}
            onChange={(e) =>
              onChange((p) => ({ ...p, custom_directives: e.target.value }))
            }
            placeholder={'header {\n  X-Frame-Options "SAMEORIGIN"\n}'}
          />
        </CardContent>
      </Card>
    </div>
  );
}
