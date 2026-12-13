import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ChevronRight, Menu, Search } from "lucide-react";
import type { ConsoleDomainItem } from "@/app/console-context";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type ConsoleHealthStatus = "error" | "degraded" | "healthy";

export interface ConsoleBreadcrumb {
  group: string;
  name: string;
  href: string;
  isDetail: boolean;
}

interface ConsoleTopbarProps {
  breadcrumb: ConsoleBreadcrumb;
  entityLabel: string | null;
  healthStatus: ConsoleHealthStatus;
  domainScope: "all" | "selected";
  allowedDomainCount: number;
  domains: ConsoleDomainItem[];
  selectedDomainId: number | null;
  onDomainChange: (id: number | null) => void;
  onOpenCommand: () => void;
  onOpenMobileNav: () => void;
}

export function ConsoleTopbar({
  breadcrumb,
  entityLabel,
  healthStatus,
  domainScope,
  allowedDomainCount,
  domains,
  selectedDomainId,
  onDomainChange,
  onOpenCommand,
  onOpenMobileNav,
}: ConsoleTopbarProps) {
  const { t } = useTranslation();

  const healthConfig = useMemo(() => {
    if (healthStatus === "error") {
      return {
        dotClass: "bg-destructive",
        label: t("console.health.error", { defaultValue: "系统异常" }),
        href: "/console/system?tab=diagnostics",
      };
    }
    if (healthStatus === "degraded") {
      return {
        dotClass: "bg-[var(--console-status-warn)]",
        label: t("console.health.degraded", { defaultValue: "需关注" }),
        href: "/console/system?tab=diagnostics",
      };
    }
    return {
      dotClass: "bg-[var(--console-status-ok)]",
      label: t("console.health.healthy", { defaultValue: "运行正常" }),
      href: "/console",
    };
  }, [healthStatus, t]);

  return (
    <header className="h-12 border-b border-border bg-background/85 backdrop-blur-sm flex items-center justify-between gap-3 px-4 sm:px-6 shrink-0 sticky top-0 z-20">
      <div className="flex items-center gap-2 min-w-0">
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("layout.open_menu")}
          className="md:hidden h-8 w-8 shrink-0"
          onClick={onOpenMobileNav}
        >
          <Menu className="h-4 w-4" />
        </Button>

        <nav
          aria-label={t("console.breadcrumb.aria")}
          className="flex items-center gap-1.5 text-sm min-w-0"
        >
          {breadcrumb.group && (
            <>
              <span className="hidden lg:inline text-muted-foreground whitespace-nowrap shrink-0">
                {breadcrumb.group}
              </span>
              <ChevronRight className="hidden lg:inline h-3.5 w-3.5 text-muted-foreground/60 shrink-0" />
            </>
          )}
          {breadcrumb.isDetail ? (
            <>
              <Link
                to={breadcrumb.href}
                className="text-muted-foreground hover:text-foreground whitespace-nowrap shrink-0"
              >
                {breadcrumb.name}
              </Link>
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/60 shrink-0" />
              <span className="font-medium text-foreground truncate">
                {entityLabel ||
                  t("console.breadcrumb.detail", {
                    defaultValue: "详情",
                  })}
              </span>
            </>
          ) : (
            <span className="font-medium text-foreground truncate">
              {breadcrumb.name}
            </span>
          )}
        </nav>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <Link
          to={healthConfig.href}
          aria-label={healthConfig.label}
          title={healthConfig.label}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-card/60 px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <span
            aria-hidden="true"
            className={cn(
              "h-2 w-2 rounded-full shrink-0",
              healthConfig.dotClass,
            )}
          />
          <span className="hidden sm:inline">{healthConfig.label}</span>
        </Link>

        {domainScope === "selected" && (
          <Badge
            variant="outline"
            className="hidden sm:inline-flex h-7 text-xs font-medium"
          >
            {t("admins.domain_scope_limited", {
              count: allowedDomainCount,
              defaultValue: `限 ${allowedDomainCount} 个域名`,
            })}
          </Badge>
        )}

        {domains.length > 0 && (
          <Select
            value={selectedDomainId != null ? String(selectedDomainId) : "all"}
            onValueChange={(value) =>
              onDomainChange(value === "all" ? null : Number(value))
            }
          >
            <SelectTrigger
              aria-label={t("console.domain_context.label", {
                defaultValue: "域名上下文",
              })}
              className="h-8 w-[116px] sm:w-[180px] text-xs"
            >
              <SelectValue
                placeholder={t("console.domain_context.all", {
                  defaultValue: "全部域名",
                })}
              />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">
                {t("console.domain_context.all", {
                  defaultValue: "全部域名",
                })}
              </SelectItem>
              {domains.map((domain) => (
                <SelectItem key={domain.id} value={String(domain.id)}>
                  {domain.fqdn}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onOpenCommand}
          className="h-8 gap-2 px-2.5 text-xs text-muted-foreground shrink-0 whitespace-nowrap"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">
            {t("console.command.trigger", {
              defaultValue: "快捷跳转...",
            })}
          </span>
          <kbd className="hidden lg:inline-flex items-center rounded border border-border bg-muted px-1 py-0.5 text-[10px] font-mono">
            ⌘K
          </kbd>
        </Button>
      </div>
    </header>
  );
}
