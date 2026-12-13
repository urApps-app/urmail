import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Bell, ScrollText } from "lucide-react";
import { useOptionalAuth } from "@/app/auth-context";
import { ConsoleTabs, type ConsoleTabItem } from "@/components/console";

type NotificationsAuditSection = "notifications" | "audit";

export function NotificationsAuditTabs({
  active,
}: {
  active: NotificationsAuditSection;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const auth = useOptionalAuth();
  const canReadNotifications = auth
    ? auth.hasPermission("notifications:read") ||
      auth.hasPermission("notifications:manage")
    : true;
  const canReadAudit = auth
    ? auth.hasPermission("audit:read") || auth.hasPermission("audit:export")
    : true;

  const tabs: ConsoleTabItem<NotificationsAuditSection>[] = [
    {
      id: "notifications",
      label: t("nav.notifications", { defaultValue: "通知" }),
      icon: Bell,
      hidden: !canReadNotifications,
    },
    {
      id: "audit",
      label: t("nav.audit", { defaultValue: "审计日志" }),
      icon: ScrollText,
      hidden: !canReadAudit,
    },
  ];

  return (
    <ConsoleTabs
      tabs={tabs}
      value={active}
      onChange={(next) => {
        if (next !== active) {
          navigate(
            next === "audit" ? "/console/audit" : "/console/notifications",
          );
        }
      }}
      ariaLabel={t("nav.notifications", { defaultValue: "通知" })}
    />
  );
}
