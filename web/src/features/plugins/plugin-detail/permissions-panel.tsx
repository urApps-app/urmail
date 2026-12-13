import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import type { ExtendedPluginRecord } from "../types";

function PermissionTagGroup({
  title,
  items,
  mono,
}: {
  title: string;
  items: string[];
  mono?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <section className="rounded-lg border border-border bg-card p-4 space-y-2.5">
      <h4 className="text-[15px] font-semibold text-foreground">{title}</h4>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("common.none", { defaultValue: "None" })}
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <Badge
              key={item}
              variant="secondary"
              className={mono ? "font-mono text-[11px]" : "text-[11px]"}
            >
              {item}
            </Badge>
          ))}
        </div>
      )}
    </section>
  );
}

export function PluginPermissionsPanel({
  plugin,
}: {
  plugin: ExtendedPluginRecord;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      <PermissionTagGroup
        title={t("page.plugins.approved_scopes", {
          defaultValue: "Approved Platform Scopes",
        })}
        items={plugin.approved_scopes ?? plugin.manifest?.scopes ?? []}
        mono
      />
      <PermissionTagGroup
        title={t("page.plugins.delegated_scopes", {
          defaultValue: "Delegated Mailbox Scopes",
        })}
        items={plugin.manifest?.delegated_scopes ?? []}
        mono
      />
      <PermissionTagGroup
        title={t("page.open_platform.plugins.allowed_hosts")}
        items={plugin.approved_hosts ?? plugin.manifest?.allowed_hosts ?? []}
        mono
      />
      <PermissionTagGroup
        title={t("page.plugins.host_capabilities", {
          defaultValue: "Host Capabilities",
        })}
        items={
          plugin.approved_host_capabilities ??
          plugin.manifest?.host_capabilities ??
          []
        }
        mono
      />
      <PermissionTagGroup
        title={t("page.plugins.declared_hooks", {
          defaultValue: "Declared Hooks",
        })}
        items={(plugin.manifest?.hooks ?? []).map((h) =>
          typeof h === "string" ? h : `${h.stage ?? ""}:${h.name ?? ""}`,
        )}
        mono
      />
      <PermissionTagGroup
        title={t("page.plugins.provided_capabilities", {
          defaultValue: "Capabilities Provided",
        })}
        items={
          plugin.manifest?.provides_capabilities ??
          plugin.manifest?.capabilities ??
          []
        }
        mono
      />
    </div>
  );
}
