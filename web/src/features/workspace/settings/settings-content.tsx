import type { ReactNode } from "react";
import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { WorkspacePageHeader } from "@/features/workspace/components/workspace-page-header";
import { wsSkeleton } from "@/features/workspace/components/vellum";
import { cn } from "@/lib/utils";

export function SettingsContent({
  title,
  description,
  actions,
  suspenseKey,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  suspenseKey: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <div
      data-testid="workspace-settings-content"
      className="flex-1 overflow-y-auto bg-[var(--um-ground)] px-4 py-3.5 md:px-8 md:py-7"
    >
      <div className="mx-auto max-w-[740px] space-y-4 md:space-y-6">
        <WorkspacePageHeader
          eyebrow={
            <span className="hidden md:inline">
              {t("workspace.settings.title")}
            </span>
          }
          title={title}
          subtitle={description}
          actions={actions}
          className="min-h-0 px-0 pb-3 pt-0 md:px-0 md:pb-4"
        />
        <Suspense
          key={suspenseKey}
          fallback={
            <div className="space-y-3 py-2">
              <div className={cn(wsSkeleton, "h-5 w-40")} />
              <div className={cn(wsSkeleton, "h-28 w-full")} />
            </div>
          }
        >
          <div key={suspenseKey} className="ws-view-enter">
            {children}
          </div>
        </Suspense>
      </div>
    </div>
  );
}
