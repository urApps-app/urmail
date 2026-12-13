import type { ComponentType } from "react";
import type { TFunction } from "i18next";
import {
  Activity,
  AtSign,
  Bell,
  Blocks,
  Building2,
  FileJson,
  Globe,
  HardDriveDownload,
  Inbox,
  KeyRound,
  Layers,
  LayoutDashboard,
  MailCheck,
  Palette,
  Plug,
  ScrollText,
  SendHorizontal,
  Server,
  ServerCog,
  ShieldCheck,
  Users,
} from "lucide-react";
import type { PluginConsoleMenuItem } from "@/app/console-context";

export interface ConsoleNavItem {
  id?: string;
  name: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
  permissions?: string[];
  matchPrefix?: boolean;
  activePrefixes?: string[];
  badgeCount?: number;
}

export interface ConsoleNavGroup {
  title: string;
  items: ConsoleNavItem[];
}

export interface ConsoleExternalLink {
  name: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
  internal?: boolean;
  permissions?: string[];
}

/** Command targets before `hasAnyPermission` filtering. */
export interface ConsoleCommandItem {
  name: string;
  href: string;
  group: string;
  icon: ComponentType<{ className?: string }>;
  permissions?: string[];
}

export interface ConsoleNavModel {
  groups: ConsoleNavGroup[];
  externalLinks: ConsoleExternalLink[];
  commandItems: ConsoleCommandItem[];
}

export interface BuildConsoleNavInput {
  t: TFunction;
  pluginConsoleMenus: readonly PluginConsoleMenuItem[];
  pluginAttentionCount: number;
  canReadNotifications: boolean;
}

/**
 * Sidebar groups, external links, and extra command targets.
 * Callers still hide entries with `hasAnyPermission`.
 */
export function buildConsoleNav({
  t,
  pluginConsoleMenus,
  pluginAttentionCount,
  canReadNotifications,
}: BuildConsoleNavInput): ConsoleNavModel {
  const appsGroup = t("nav.group_appearance_plugins", {
    defaultValue: "工作台与应用",
  });
  const infraGroup = t("nav.group_infra", {
    defaultValue: "基础设施与安全",
  });

  const groups: ConsoleNavGroup[] = [
    {
      title: "",
      items: [
        {
          name: t("layout.dashboard", { defaultValue: "总览" }),
          href: "/console",
          icon: LayoutDashboard,
        },
      ],
    },
    {
      title: t("nav.group_mail", { defaultValue: "邮件与组织" }),
      items: [
        {
          name: t("layout.domains", { defaultValue: "域名" }),
          href: "/console/domains",
          icon: Globe,
          permissions: ["domains:read", "domains:write"],
          matchPrefix: true,
        },
        {
          name: t("layout.mailboxes", { defaultValue: "邮箱" }),
          href: "/console/mailboxes",
          icon: Inbox,
          permissions: ["mailboxes:read", "mailboxes:write"],
        },
        {
          name: t("layout.aliases", { defaultValue: "别名" }),
          href: "/console/aliases",
          icon: AtSign,
          permissions: ["aliases:read", "aliases:write"],
        },
        {
          name: t("nav.organization", { defaultValue: "组织架构" }),
          href: "/console/organization",
          icon: Building2,
          permissions: ["mailboxes:read", "mailboxes:write"],
        },
        {
          name: t("delivery.title", { defaultValue: "投递与队列" }),
          href: "/console/delivery",
          icon: SendHorizontal,
          permissions: ["delivery:read", "delivery:manage"],
        },
      ],
    },
    {
      title: appsGroup,
      items: [
        {
          id: "plugins",
          name: t("nav.plugins", { defaultValue: "应用中心" }),
          href: "/console/plugins",
          icon: Blocks,
          permissions: ["plugins:read", "plugins:write"],
          matchPrefix: true,
          badgeCount: pluginAttentionCount,
        },
        {
          id: "appearance",
          name: t("nav.group_appearance", { defaultValue: "外观与品牌" }),
          href: "/console/appearance",
          icon: Palette,
          permissions: ["appearance:read", "appearance:write"],
          matchPrefix: true,
        },
        {
          name: t("nav.open_platform_api", {
            defaultValue: "开放 API",
          }),
          href: "/console/open-platform",
          icon: KeyRound,
          permissions: ["open_api:read", "open_api:write"],
        },
      ],
    },
    {
      title: infraGroup,
      items: [
        {
          name: t("system.tab_sites", { defaultValue: "Web 站点 (Caddy)" }),
          href: "/console/sites",
          icon: Server,
          permissions: ["system:read", "system:manage"],
          matchPrefix: true,
          activePrefixes: ["/console/sites", "/console/certificates"],
        },
        {
          name: t("system.tab_backup", { defaultValue: "备份与恢复" }),
          href: "/console/backup",
          icon: HardDriveDownload,
          permissions: ["backup:read", "backup:manage"],
        },
        {
          name: t("nav.admins", { defaultValue: "管理员与权限" }),
          href: "/console/admins",
          icon: Users,
          permissions: [
            "admins:read",
            "admins:manage",
            "sso:read",
            "sso:write",
          ],
        },
        {
          name: t("nav.notifications", { defaultValue: "通知" }),
          href: canReadNotifications
            ? "/console/notifications"
            : "/console/audit",
          icon: Bell,
          permissions: [
            "notifications:read",
            "notifications:manage",
            "audit:read",
            "audit:export",
          ],
          activePrefixes: ["/console/notifications", "/console/audit"],
        },
        {
          name: t("nav.system", { defaultValue: "系统设置" }),
          href: "/console/system",
          icon: ServerCog,
          permissions: ["system:read", "system:manage"],
        },
      ],
    },
  ];

  const externalLinks: ConsoleExternalLink[] = [
    {
      name: t("console.nav.workspace", { defaultValue: "工作台" }),
      href: "/workspace",
      icon: MailCheck,
      internal: true,
    },
    {
      name: t("nav.monitoring", { defaultValue: "系统监控" }),
      href: "/dashboard/?__urmail_enter=1",
      icon: Activity,
      internal: false,
      permissions: ["monitoring:read"],
    },
  ];

  const pluginPermissions = ["plugins:read", "plugins:write"];
  const commandItems: ConsoleCommandItem[] = [
    {
      name: t("nav.plugins_catalog", { defaultValue: "应用市场" }),
      href: "/console/plugins/catalog",
      group: appsGroup,
      icon: Blocks,
      permissions: pluginPermissions,
    },
    {
      name: t("nav.plugins_sources_governance", {
        defaultValue: "目录源与治理",
      }),
      href: "/console/plugins/sources",
      group: appsGroup,
      icon: Blocks,
      permissions: pluginPermissions,
    },
    {
      name: t("page.plugins.tab_capabilities_preflight", {
        defaultValue: "能力与升级预检",
      }),
      href: "/console/plugins/governance",
      group: appsGroup,
      icon: Layers,
      permissions: pluginPermissions,
    },
    {
      name: t("declarative_app.tab", {
        defaultValue: "自建应用",
      }),
      href: "/console/plugins/declarative",
      group: appsGroup,
      icon: FileJson,
      permissions: pluginPermissions,
    },
    ...pluginConsoleMenus.map((menu) => ({
      name: t(menu.labelKey, { defaultValue: menu.pluginName }),
      href: menu.path,
      group: appsGroup,
      icon: Plug,
      permissions: pluginPermissions,
    })),
    {
      name: t("system.tab_certificates", { defaultValue: "证书与 ACME" }),
      href: "/console/sites?tab=certificates",
      group: infraGroup,
      icon: ShieldCheck,
      permissions: ["system:read", "system:manage"],
    },
    {
      name: t("nav.audit", { defaultValue: "审计日志" }),
      href: "/console/audit",
      group: infraGroup,
      icon: ScrollText,
      permissions: ["audit:read", "audit:export"],
    },
    {
      name: t("console.account.title", { defaultValue: "个人账号与安全" }),
      href: "/console/account",
      group: t("account_menu.label", { defaultValue: "账号" }),
      icon: ShieldCheck,
    },
  ];

  return { groups, externalLinks, commandItems };
}
