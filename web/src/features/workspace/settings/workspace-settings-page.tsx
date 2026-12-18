import {
  useWorkspaceUIActionList,
  WorkspaceActionPanel,
  WorkspaceUIActions,
} from "../ui-actions";
import { lazy, useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Blocks,
  CalendarDays,
  FileText,
  Filter,
  Forward,
  HardDrive,
  KeyRound,
  Lock,
  Monitor,
  Moon,
  Palette,
  Palmtree,
  PenTool,
  Plug,
  Shield,
  Sun,
  Trash2,
  Upload,
} from "lucide-react";
import { useI18nLocale } from "@/app/providers";
import { useThemeMode, type ThemeMode } from "@/app/theme-provider";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  getMailboxAddress,
  mailboxRequest,
} from "@/features/mailbox/mailbox-api";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import {
  HIGH_CONTRAST_SUPPLEMENT_ID,
  useWebmailPreferences,
  type ReadMarkDelay,
} from "@/features/mail/use-webmail-preferences";
import type { DensityMode } from "@/features/mail/types";
import { executeWorkspaceFrameAction } from "../apps/workspace-app-frame";
import {
  getLocalizedAppDescription,
  getLocalizedAppName,
  hasUserSettingsSchema,
  normalizeWorkspaceApps,
  type WorkspaceAppsResponse,
} from "../apps/workspace-apps-model";
import { PluginSchemaSettings } from "./plugin-schema-settings";
import { SettingsContent } from "./settings-content";
import { SettingsNav, type SettingsNavItem } from "./settings-nav";
import { DAVSourcesSection } from "./dav-sources-section";
import { useWorkspaceTheme } from "../workspace-shell";
import { cn } from "@/lib/utils";
import {
  vellumCard,
  vellumInput,
  wsBadgeNeutral,
  wsBtnSecondarySm,
  wsSelect,
} from "../components/vellum";
import { WorkspaceSegmentedControl } from "../components/segmented-control";
import { useDocumentTitle } from "../components/use-document-title";

const AccountSecuritySection = lazy(() =>
  import("@/features/mail/settings/account-security-section").then((m) => ({
    default: m.AccountSecuritySection,
  })),
);
const StorageQuotaSection = lazy(() =>
  import("@/features/mail/settings/storage-quota-section").then((m) => ({
    default: m.StorageQuotaSection,
  })),
);
const MailboxConnectedAppsSection = lazy(() =>
  import("@/features/mailbox/mailbox-connected-apps-section").then((m) => ({
    default: m.MailboxConnectedAppsSection,
  })),
);
const IdentitiesSignaturesSection = lazy(() =>
  import("@/features/mail/settings/identities-signatures-section").then(
    (m) => ({ default: m.IdentitiesSignaturesSection }),
  ),
);
const SnippetsSection = lazy(() =>
  import("@/features/mail/settings/snippets-section").then((m) => ({
    default: m.SnippetsSection,
  })),
);
const SieveRulesSection = lazy(() =>
  import("@/features/mail/settings/sieve-rules-section").then((m) => ({
    default: m.SieveRulesSection,
  })),
);
const VacationSection = lazy(() =>
  import("@/features/mail/settings/vacation-section").then((m) => ({
    default: m.VacationSection,
  })),
);
const ForwardingSection = lazy(() =>
  import("@/features/mail/settings/forwarding-section").then((m) => ({
    default: m.ForwardingSection,
  })),
);
const RemoteImagesSection = lazy(() =>
  import("@/features/mail/settings/remote-images-section").then((m) => ({
    default: m.RemoteImagesSection,
  })),
);
const ImportMigrationSection = lazy(() =>
  import("@/features/mail/settings/import-migration-section").then((m) => ({
    default: m.ImportMigrationSection,
  })),
);

export function WorkspaceSettingsPage() {
  const { t } = useTranslation();
  const { locale, setLocale } = useI18nLocale();
  const { mode, setMode } = useThemeMode();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const workspaceTheme = useWorkspaceTheme();

  useDocumentTitle(t("workspace.settings.title"));

  const activeTab = searchParams.get("tab") || "account";
  const ruleFrom = searchParams.get("rule_from") || undefined;
  const ruleFolder = searchParams.get("rule_folder") || undefined;
  const initialRuleDraft = useMemo(
    () =>
      ruleFrom || ruleFolder
        ? { from: ruleFrom, folder: ruleFolder }
        : undefined,
    [ruleFrom, ruleFolder],
  );

  const setActiveTab = (tabId: string) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("tab", tabId);
        if (tabId !== "rules") {
          next.delete("rule_from");
          next.delete("rule_folder");
        }
        return next;
      },
      { replace: true },
    );
  };

  const {
    readMarkDelay,
    setReadMarkDelay,
    density,
    setDensity,
    highContrast,
    setHighContrast,
  } = useWebmailPreferences({
    serverPreferences: workspaceTheme?.userPreferences,
    colorModeLocked: workspaceTheme?.themeOptions?.color_mode_locked,
    colorModeDefault: workspaceTheme?.themeOptions?.color_mode_default,
    fetchOnMount: !workspaceTheme,
  });

  const effectiveHighContrast =
    highContrast ||
    Boolean(
      workspaceTheme?.userChoice?.selected_supplement_ids?.includes(
        HIGH_CONTRAST_SUPPLEMENT_ID,
      ),
    );

  const handleToggleHighContrast = useCallback(
    (enabled: boolean) => {
      void setHighContrast(enabled).finally(() => {
        workspaceTheme?.reloadThemeBootstrap();
      });
    },
    [setHighContrast, workspaceTheme],
  );

  const mailboxScope = (getMailboxAddress() || "").toLowerCase();
  const appsQuery = useQuery({
    queryKey: workspaceKeys.apps(mailboxScope),
    queryFn: async () => {
      const res = await mailboxRequest<WorkspaceAppsResponse>(
        "/api/v1/mailbox/workspace/apps",
      );
      return normalizeWorkspaceApps(res);
    },
  });

  const pluginSettingsApps = useMemo(
    () =>
      workspaceTheme?.safeMode?.active
        ? []
        : (appsQuery.data ?? []).filter(hasUserSettingsSchema),
    [appsQuery.data, workspaceTheme?.safeMode?.active],
  );

  const accountGroup: SettingsNavItem[] = [
    {
      id: "account",
      label: t("settings.nav.account", "Security"),
      icon: KeyRound,
    },
    {
      id: "appearance",
      label: t("settings.nav.appearance", "Appearance"),
      icon: Palette,
    },
    {
      id: "quota",
      label: t("settings.nav.quota", "Storage"),
      icon: HardDrive,
    },
    {
      id: "connected_apps",
      label: t("settings.nav.connected_apps", "Connected Apps"),
      icon: Plug,
    },
    { id: "dav_sources", label: t("workspace.dav.title"), icon: CalendarDays },
  ];

  const mailGroup: SettingsNavItem[] = [
    {
      id: "signatures",
      label: t("settings.nav.signatures", "Identities & Signatures"),
      icon: PenTool,
    },
    {
      id: "snippets",
      label: t("settings.nav.snippets", "Snippets"),
      icon: FileText,
    },
    {
      id: "rules",
      label: t("settings.nav.rules", "Sieve Filters"),
      icon: Filter,
    },
    {
      id: "vacation",
      label: t("settings.nav.vacation", "Vacation"),
      icon: Palmtree,
    },
    {
      id: "forwarding",
      label: t("settings.nav.forwarding", "Forwarding"),
      icon: Forward,
    },
    {
      id: "privacy",
      label: t("settings.nav.privacy", "Privacy & Security"),
      icon: Shield,
    },
    {
      id: "import",
      label: t("settings.nav.import", "Import & Export"),
      icon: Upload,
    },
  ];

  const settingsActions = useWorkspaceUIActionList("settings.tabs");
  const actionTab = (action: { plugin_id: string; id: string }) => {
    const app = appsQuery.data?.find(
      (item) => item.plugin_id === action.plugin_id,
    );
    return app && app.settings_tab === action.id && !hasUserSettingsSchema(app)
      ? "plugin:" + action.plugin_id
      : "action:" + action.plugin_id + "/" + action.id;
  };
  const activeAction = settingsActions.find(
    (action) => actionTab(action) === activeTab,
  );
  const pluginGroup: SettingsNavItem[] = pluginSettingsApps.map((app) => ({
    id: `plugin:${app.plugin_id}`,
    label: getLocalizedAppName(app, t),
    icon: Blocks,
    pluginIcon: app.icon,
    pluginIconUrl: app.icon_url,
  }));

  const actionCountByPlugin = new Map<string, number>();
  for (const action of settingsActions) {
    actionCountByPlugin.set(
      action.plugin_id,
      (actionCountByPlugin.get(action.plugin_id) ?? 0) + 1,
    );
  }

  pluginGroup.push(
    ...settingsActions.map((action) => {
      const app = (appsQuery.data ?? []).find(
        (item) => item.plugin_id === action.plugin_id,
      );
      const appName = app
        ? getLocalizedAppName(app, t)
        : t(`plugin.${action.plugin_id}.name`, {
            defaultValue: action.plugin_id,
          });
      const hasMultipleTabs =
        (actionCountByPlugin.get(action.plugin_id) ?? 0) > 1 ||
        (app ? hasUserSettingsSchema(app) : false);
      const actionLabel = action.label?.trim();
      const label =
        hasMultipleTabs && actionLabel && actionLabel !== appName
          ? `${appName} · ${actionLabel}`
          : appName;
      return {
        id: actionTab(action),
        label,
        icon: Blocks,
        pluginIcon: app?.icon,
        pluginIconUrl: app?.icon_url,
      };
    }),
  );

  const activePluginId = activeTab.startsWith("plugin:")
    ? activeTab.slice("plugin:".length)
    : null;
  const activePluginApp =
    activePluginId && !workspaceTheme?.safeMode?.active
      ? (appsQuery.data ?? []).find((a) => a.plugin_id === activePluginId)
      : undefined;

  const handleFrameAction = useCallback(
    (type: string, payload?: unknown) => {
      executeWorkspaceFrameAction(type, payload, navigate);
    },
    [navigate],
  );

  const activeTabHeader = useMemo<{
    title: string;
    description?: string;
  }>(() => {
    if (activePluginId) {
      const title = activePluginApp
        ? getLocalizedAppName(activePluginApp, t)
        : t(`plugin.${activePluginId}.name`, { defaultValue: activePluginId });
      const description = activePluginApp
        ? getLocalizedAppDescription(activePluginApp, t)
        : undefined;
      return { title, description };
    }
    if (activeTab.startsWith("action:")) {
      const rest = activeTab.slice("action:".length);
      const slashIdx = rest.indexOf("/");
      const actionPluginId =
        activeAction?.plugin_id ??
        (slashIdx >= 0 ? rest.slice(0, slashIdx) : rest);
      const app = (appsQuery.data ?? []).find(
        (item) => item.plugin_id === actionPluginId,
      );
      const appName = app
        ? getLocalizedAppName(app, t)
        : t(`plugin.${actionPluginId}.name`, { defaultValue: actionPluginId });
      const actionLabel = activeAction?.label?.trim();
      const title =
        actionLabel && actionLabel !== appName
          ? `${appName} · ${actionLabel}`
          : appName;
      const description = app ? getLocalizedAppDescription(app, t) : undefined;
      return { title, description };
    }
    switch (activeTab) {
      case "account":
        return {
          title: t("settings.nav.account", "Security"),
          description: t(
            "settings.account.description",
            "Manage your password, sessions, and two-factor authentication.",
          ),
        };
      case "appearance":
        return {
          title: t("settings.appearance.title", "Appearance"),
          description: t(
            "settings.appearance.description",
            "Language and theme preferences for this browser.",
          ),
        };
      case "quota":
        return {
          title: t("settings.nav.quota", "Storage"),
          description: t(
            "settings.quota.description",
            "View your mailbox storage usage and limits.",
          ),
        };
      case "connected_apps":
        return {
          title: t("page.webmail.connected_apps.title"),
          description: t("page.webmail.connected_apps.desc"),
        };
      case "dav_sources":
        return {
          title: t("workspace.dav.title"),
          description: t("workspace.dav.description"),
        };
      case "signatures":
        return {
          title: t("settings.nav.signatures", "Identities & Signatures"),
          description: t("settings.identities.subtitle"),
        };
      case "snippets":
        return {
          title: t("settings.nav.snippets", "Snippets"),
          description: t("settings.snippets.subtitle"),
        };
      case "rules":
        return {
          title: t("settings.nav.rules", "Sieve Filters"),
          description: t("settings.rules.subtitle"),
        };
      case "vacation":
        return {
          title: t("settings.nav.vacation", "Vacation"),
          description: t("settings.vacation.subtitle"),
        };
      case "forwarding":
        return {
          title: t("settings.nav.forwarding", "Forwarding"),
          description: t("settings.forwarding.subtitle"),
        };
      case "privacy":
        return {
          title: t("settings.nav.privacy", "Privacy & Security"),
          description: t("settings.privacy.subtitle"),
        };
      case "import":
        return {
          title: t("settings.nav.import", "Import & Export"),
          description: t("settings.import.subtitle"),
        };
      default:
        return {
          title: t("workspace.settings.title"),
        };
    }
  }, [
    activeAction,
    activePluginApp,
    activePluginId,
    activeTab,
    appsQuery.data,
    t,
  ]);

  const navGroups = [
    {
      key: "account",
      label: t("workspace.settings.group_account"),
      items: accountGroup,
    },
    {
      key: "mail",
      label: t("workspace.settings.group_mail"),
      items: mailGroup,
    },
    ...(pluginGroup.length > 0
      ? [
          {
            key: "plugins",
            label: t("workspace.settings.group_plugins"),
            items: pluginGroup,
          },
        ]
      : []),
  ];

  const colorModeLocked = Boolean(
    workspaceTheme?.themeOptions?.color_mode_locked,
  );
  const colorModeDefault = workspaceTheme?.themeOptions?.color_mode_default;
  const effectiveThemeMode: ThemeMode =
    colorModeLocked && colorModeDefault ? colorModeDefault : mode;

  const handleThemeModeChange = useCallback(
    (nextMode: ThemeMode) => {
      if (colorModeLocked) return;
      setMode(nextMode);
      workspaceTheme?.patchUserPreferences?.({ theme_mode: nextMode });
      void mailboxRequest("/api/v1/mailbox/preferences/appearance", {
        method: "PATCH",
        body: { theme_mode: nextMode },
      }).catch(() => {
        // localStorage already persisted the choice.
      });
    },
    [colorModeLocked, setMode, workspaceTheme],
  );

  const themeModeOptions = useMemo(
    () => [
      {
        value: "light" as ThemeMode,
        label: t("appearance.light"),
        icon: <Sun className="h-3.5 w-3.5" />,
        disabled: colorModeLocked,
        testId: "settings-theme-mode-light",
      },
      {
        value: "dark" as ThemeMode,
        label: t("appearance.dark"),
        icon: <Moon className="h-3.5 w-3.5" />,
        disabled: colorModeLocked,
        testId: "settings-theme-mode-dark",
      },
      {
        value: "system" as ThemeMode,
        label: t("appearance.system"),
        icon: <Monitor className="h-3.5 w-3.5" />,
        disabled: colorModeLocked,
        testId: "settings-theme-mode-system",
      },
    ],
    [colorModeLocked, t],
  );

  return (
    <div
      data-testid="workspace-settings-page"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--um-ground)] md:flex-row"
    >
      <SettingsNav
        activeTab={activeTab}
        onSelect={setActiveTab}
        accountGroup={accountGroup}
        mailGroup={mailGroup}
        pluginGroup={pluginGroup}
        navGroups={navGroups}
      />

      <SettingsContent
        title={activeTabHeader.title}
        description={activeTabHeader.description}
        actions={
          activeTab === "dav_sources" ? (
            <Link to="/workspace/trash" className={wsBtnSecondarySm}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("workspace.sync.trash_link")}</span>
            </Link>
          ) : undefined
        }
        suspenseKey={activeTab}
      >
        {activeTab === "account" && <AccountSecuritySection hideHeader />}

        {activeTab === "appearance" && (
          <section
            data-testid="settings-appearance-section"
            className={cn(
              vellumCard,
              "ws-view-enter divide-y divide-[var(--um-border)]",
            )}
          >
            <div className="flex min-w-0 flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <Label
                htmlFor="workspace-settings-language"
                className="text-[13px] font-medium text-[var(--um-ink)]"
              >
                {t("appearance.language")}
              </Label>
              <select
                id="workspace-settings-language"
                data-testid="settings-language-select"
                className={cn(wsSelect, "w-full sm:w-52")}
                value={locale}
                onChange={(event) => setLocale(event.target.value)}
              >
                <option value="zh-CN" lang="zh-CN">
                  简体中文
                </option>
                <option value="en" lang="en">
                  English
                </option>
              </select>
            </div>

            <div className="flex min-w-0 flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Label className="text-[13px] font-medium text-[var(--um-ink)]">
                    {t("appearance.theme")}
                  </Label>
                  {colorModeLocked && (
                    <span className={wsBadgeNeutral}>
                      <Lock className="h-3 w-3" aria-hidden="true" />
                    </span>
                  )}
                </div>
                {colorModeLocked && (
                  <p
                    data-testid="color-mode-locked-hint"
                    className="text-xs text-[var(--um-ink-muted)]"
                  >
                    {t("webmail_next.appearance.color_mode_locked_hint", {
                      defaultValue:
                        "Color mode is locked by your administrator.",
                    })}
                  </p>
                )}
              </div>
              <WorkspaceSegmentedControl
                value={effectiveThemeMode}
                onValueChange={handleThemeModeChange}
                options={themeModeOptions}
                size="md"
                ariaLabel={t("appearance.theme")}
                testId="settings-theme-mode-segmented"
                className="flex w-full sm:inline-flex sm:w-auto [&>button]:flex-1 sm:[&>button]:flex-none"
              />
            </div>

            <div
              data-testid="settings-high-contrast-toggle"
              className="flex items-center justify-between gap-4 px-5 py-4"
            >
              <Label
                htmlFor="workspace-settings-high-contrast"
                className="cursor-pointer text-[13px] font-medium text-[var(--um-ink)]"
              >
                {t("appearance.high_contrast", {
                  defaultValue: "High Contrast",
                })}
              </Label>
              <Switch
                id="workspace-settings-high-contrast"
                checked={effectiveHighContrast}
                onCheckedChange={handleToggleHighContrast}
                aria-label={t("appearance.high_contrast", {
                  defaultValue: "High Contrast",
                })}
              />
            </div>

            <div className="flex min-w-0 flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <Label className="text-[13px] font-medium text-[var(--um-ink)]">
                {t("webmail_next.density_menu", {
                  defaultValue: "Display Density",
                })}
              </Label>
              <Select
                value={density}
                onValueChange={(value) => setDensity(value as DensityMode)}
              >
                <SelectTrigger className={cn(vellumInput, "w-full sm:w-52")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="compact">
                    {t("webmail_next.density_compact")}
                  </SelectItem>
                  <SelectItem value="comfortable">
                    {t("webmail_next.density_comfortable")}
                  </SelectItem>
                  <SelectItem value="list_only">
                    {t("webmail_next.density_list_only")}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex min-w-0 flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <Label className="text-[13px] font-medium text-[var(--um-ink)]">
                {t("webmail_next.mark_read")}
              </Label>
              <Select
                value={readMarkDelay}
                onValueChange={(value) =>
                  setReadMarkDelay(value as ReadMarkDelay)
                }
              >
                <SelectTrigger className={cn(vellumInput, "w-full sm:w-52")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="5s">
                    {t("page.webmail.read_timer_5s")}
                  </SelectItem>
                  <SelectItem value="instant">
                    {t("page.webmail.read_timer_immediate")}
                  </SelectItem>
                  <SelectItem value="manual">
                    {t("page.webmail.read_timer_manual")}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </section>
        )}

        {activeTab === "quota" && <StorageQuotaSection hideHeader />}

        {activeTab === "connected_apps" && (
          <section
            data-testid="settings-connected-apps-section"
            className="space-y-4"
          >
            <MailboxConnectedAppsSection hideHeader />
          </section>
        )}
        {activeTab === "dav_sources" && <DAVSourcesSection hideTrashLink />}

        {activeTab === "signatures" && (
          <IdentitiesSignaturesSection hideHeader />
        )}
        {activeTab === "snippets" && <SnippetsSection hideHeader />}
        {activeTab === "rules" && (
          <SieveRulesSection initialRuleDraft={initialRuleDraft} hideHeader />
        )}
        {activeTab === "vacation" && <VacationSection hideHeader />}
        {activeTab === "forwarding" && <ForwardingSection hideHeader />}
        {activeTab === "privacy" && <RemoteImagesSection hideHeader />}
        {activeTab === "import" && <ImportMigrationSection hideHeader />}

        {activeAction &&
          (activeAction.page ? (
            <WorkspaceActionPanel action={activeAction} context={{}} />
          ) : (
            <WorkspaceUIActions
              point="settings.tabs"
              only={activeAction.id}
              plugin={activeAction.plugin_id}
              context={{}}
            />
          ))}
        {activePluginId && !activeAction
          ? (() => {
              const hasSchema = hasUserSettingsSchema(activePluginApp ?? {});

              if (hasSchema && activePluginApp) {
                return (
                  <PluginSchemaSettings
                    pluginId={activePluginApp.plugin_id}
                    pluginName={getLocalizedAppName(activePluginApp, t)}
                    schema={activePluginApp.user_settings_schema!}
                    accountLinking={activePluginApp.account_linking}
                    onAction={handleFrameAction}
                  />
                );
              }

              return (
                <Card className={vellumCard}>
                  <CardHeader>
                    <CardDescription>
                      {t("workspace.settings.plugin_not_connected_desc")}
                    </CardDescription>
                  </CardHeader>
                  <CardFooter>
                    <Button
                      asChild
                      size="sm"
                      variant="outline"
                      className={wsBtnSecondarySm}
                    >
                      <Link to="/workspace/apps">
                        {t("workspace.settings.go_to_apps")}
                      </Link>
                    </Button>
                  </CardFooter>
                </Card>
              );
            })()
          : null}
      </SettingsContent>
    </div>
  );
}
