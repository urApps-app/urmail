import type { ReactNode } from "react";
import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Skeleton } from "@/components/ui/skeleton";
import { WorkspacePageHeader } from "@/features/workspace/components/workspace-page-header";

export function SettingsContent({
  title,
  description,
  suspenseKey,
  children,
}: {
  title: string;
  description?: string;
  suspenseKey: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <div
      data-testid="workspace-settings-content"
      className="flex-1 overflow-y-auto bg-[var(--um-ground)] px-4 py-5 md:px-8 md:py-7"
    >
      <div className="mx-auto max-w-[720px] space-y-6">
        <WorkspacePageHeader
          eyebrow={t("workspace.settings.title")}
          title={title}
          subtitle={description}
          className="px-0 pb-4 pt-0 md:px-0"
        />
        <Suspense
          key={suspenseKey}
          fallback={
            <div className="space-y-3 py-4">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-28 w-full" />
            </div>
          }
        >
          {children}
        </Suspense>
      </div>
    </div>
  );
}
