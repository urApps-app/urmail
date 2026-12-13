import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, ScrollText } from "lucide-react";
import { formatH23DateTime } from "@/lib/format-h23";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export interface RecentAuditEntry {
  id: number;
  action: string;
  target_type?: string;
  target_id?: string;
  created_at: string;
}

export interface RecentActivityProps {
  loading: boolean;
  entries?: RecentAuditEntry[];
}

export function RecentActivity({ loading, entries }: RecentActivityProps) {
  const { t } = useTranslation();

  return (
    <Card className="bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)]">
      <CardHeader className="px-5 py-3.5 border-b border-[var(--console-border,var(--border))] flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-[15px] font-semibold tracking-tight flex items-center gap-2">
          <ScrollText className="h-4 w-4 text-muted-foreground" />
          {t("page.dashboard.recent_audit", {
            defaultValue: "近期审计日志",
          })}
        </CardTitle>
        <Button
          asChild
          size="sm"
          variant="ghost"
          className="group h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
        >
          <Link to="/console/audit">
            {t("action.view_all", { defaultValue: "查看全部" })}
            <ArrowUpRight className="h-3.5 w-3.5 ml-1 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </Link>
        </Button>
      </CardHeader>
      <CardContent className="p-0">
        {loading ? (
          <div className="p-4 space-y-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : !entries || entries.length === 0 ? (
          <p className="text-xs text-muted-foreground px-5 py-6 text-center">
            {t("page.audit.empty", { defaultValue: "暂无审计记录" })}
          </p>
        ) : (
          <div className="divide-y divide-[var(--console-border,var(--border))]">
            {entries.map((entry) => (
              <div
                key={entry.id}
                className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs transition-colors hover:bg-muted/30"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Badge
                    variant="outline"
                    className="font-mono text-[11px] font-normal border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--background))]"
                  >
                    {entry.action}
                  </Badge>
                  {entry.target_type && (
                    <span className="text-muted-foreground truncate">
                      {entry.target_type} {entry.target_id ?? ""}
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-muted-foreground tabular-nums whitespace-nowrap shrink-0">
                  {formatH23DateTime(entry.created_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
