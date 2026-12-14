import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ForbiddenStateProps {
  requiredPermissions?: string[];
}

export function ForbiddenState({ requiredPermissions }: ForbiddenStateProps) {
  const { t } = useTranslation();

  return (
    <div className="flex min-h-[55vh] flex-col items-center justify-center text-center px-4 console-view-enter">
      <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)] text-[var(--console-ink-secondary,var(--muted-foreground))] mb-4">
        <ShieldAlert className="h-6 w-6" />
      </div>
      <h1 className="text-xl font-semibold tracking-[-0.02em] text-foreground">
        {t("console.forbidden.title", { defaultValue: "暂无权限访问此页面" })}
      </h1>
      <p className="mt-2 max-w-md text-sm text-[var(--console-ink-secondary,var(--muted-foreground))]">
        {t("console.forbidden.desc", {
          defaultValue:
            "您的管理员角色未包含访问该模块所需的权限。如需开通，请联系超级管理员调整 RBAC 权限配置。",
        })}
      </p>
      {requiredPermissions && requiredPermissions.length > 0 && (
        <p className="mt-3 rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] px-2.5 py-1 font-mono text-xs text-[var(--console-ink-secondary,var(--muted-foreground))]">
          {requiredPermissions.join(" | ")}
        </p>
      )}
      <Button asChild className="mt-6 h-8 console-press" size="sm">
        <Link to="/console">
          {t("console.forbidden.back", { defaultValue: "返回控制台总览" })}
        </Link>
      </Button>
    </div>
  );
}
