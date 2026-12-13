import type { ReactNode } from "react";
import { PageHeader } from "@/components/console";
import {
  PluginsGovernanceTabs,
  type PluginsAppCenterTab,
} from "./plugins-governance-tabs";

export interface AppCenterFrameProps {
  active: PluginsAppCenterTab;
  title: string;
  description?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}

export function AppCenterFrame({
  active,
  title,
  description,
  badge,
  actions,
  children,
}: AppCenterFrameProps) {
  return (
    <div className="space-y-6">
      <PageHeader
        title={title}
        description={description}
        badge={badge}
        actions={actions}
      />
      <PluginsGovernanceTabs active={active} />
      {children}
    </div>
  );
}
