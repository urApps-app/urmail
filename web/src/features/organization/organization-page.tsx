import { useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Eye, FolderTree, Plus, Users } from "lucide-react";
import { useAuth } from "@/app/auth-context";
import {
  ConsoleTabs,
  type ConsoleTabItem,
  ForbiddenState,
  PageHeader,
} from "@/components/console";
import { Button } from "@/components/ui/button";
import { DepartmentsPanel } from "./departments-panel";
import { GroupsPanel } from "./groups-panel";
import { VisibilityPanel } from "./visibility-panel";

type OrgTab = "departments" | "groups" | "visibility";

export function OrganizationPage() {
  const { t } = useTranslation();
  const { hasPermission } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const openCreateDept = useRef<(() => void) | null>(null);
  const openCreateGroup = useRef<(() => void) | null>(null);
  const [departmentCount, setDepartmentCount] = useState(0);
  const [groupCount, setGroupCount] = useState(0);

  const canRead =
    hasPermission("mailboxes:read") || hasPermission("mailboxes:write");
  const canWrite = hasPermission("mailboxes:write");

  const rawTab = searchParams.get("tab");
  const activeTab: OrgTab =
    rawTab === "groups" || rawTab === "visibility" ? rawTab : "departments";

  const setActiveTab = (next: OrgTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === "departments") {
      params.delete("tab");
    } else {
      params.set("tab", next);
    }
    setSearchParams(params, { replace: true });
  };

  if (!canRead) {
    return <ForbiddenState />;
  }

  const tabs: ConsoleTabItem<OrgTab>[] = [
    {
      id: "departments",
      label: t("org.tabs.departments", { defaultValue: "部门" }),
      icon: FolderTree,
      count: departmentCount,
    },
    {
      id: "groups",
      label: t("org.tabs.groups", { defaultValue: "群组" }),
      icon: Users,
      count: groupCount,
    },
    {
      id: "visibility",
      label: t("org.tabs.visibility", { defaultValue: "通讯录可见性" }),
      icon: Eye,
    },
  ];

  return (
    <div className="space-y-5 console-view-enter">
      <PageHeader
        title={t("org.title", { defaultValue: "组织架构" })}
        description={t("org.subtitle", {
          defaultValue:
            "管理部门树、协作群组（含邮件别名同步）与通讯录可见性策略。",
        })}
        actions={
          canWrite && activeTab === "departments" ? (
            <Button
              onClick={() => openCreateDept.current?.()}
              size="sm"
              className="h-8 console-press"
            >
              <Plus className="h-3.5 w-3.5 mr-1.5" />
              {t("org.departments.create", { defaultValue: "新建部门" })}
            </Button>
          ) : canWrite && activeTab === "groups" ? (
            <Button
              onClick={() => openCreateGroup.current?.()}
              size="sm"
              className="h-8 console-press"
            >
              <Plus className="h-3.5 w-3.5 mr-1.5" />
              {t("org.groups.create", { defaultValue: "新建群组" })}
            </Button>
          ) : undefined
        }
      />

      <ConsoleTabs
        tabs={tabs}
        value={activeTab}
        onChange={setActiveTab}
        ariaLabel={t("org.title", { defaultValue: "组织架构" })}
      />

      <div hidden={activeTab !== "departments"}>
        <DepartmentsPanel
          canWrite={canWrite}
          createRef={openCreateDept}
          onCountChange={setDepartmentCount}
        />
      </div>
      <div hidden={activeTab !== "groups"}>
        <GroupsPanel
          canWrite={canWrite}
          createRef={openCreateGroup}
          onCountChange={setGroupCount}
        />
      </div>
      <div hidden={activeTab !== "visibility"}>
        <VisibilityPanel canWrite={canWrite} />
      </div>
    </div>
  );
}
