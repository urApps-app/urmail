import { canOpenBuiltin, useBuiltinAccess } from "../builtin-access";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  Blocks,
  BookUser,
  Calendar,
  CheckCircle2,
  CheckSquare,
  FileText,
  Mail,
  MoreHorizontal,
  Pin,
  PinOff,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Unlink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/notice-dialog";
import { toast } from "@/components/ui/toast";
import { PluginIcon } from "@/features/workspace/components/plugin-icon";
import {
  vellumCard,
  vellumTag,
  wsBadgeNeutral,
  wsBadgeSuccess,
  wsBadgeWarning,
  wsBtnPrimary,
  wsBtnPrimarySm,
  wsBtnSecondary,
  wsBtnSecondarySm,
  wsDialogContent,
  wsIconBtn,
  wsPopoverContent,
  wsSkeleton,
} from "@/features/workspace/components/vellum";
import { WorkspacePageHeader } from "@/features/workspace/components/workspace-page-header";
import { useDocumentTitle } from "@/features/workspace/components/use-document-title";
import {
  getMailboxAddress,
  mailboxRequest,
} from "@/features/mailbox/mailbox-api";
import { refreshI18nCatalogue } from "@/app/providers";
import { clearApiEtagCache } from "@/lib/api/client";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import { cn } from "@/lib/utils";
import { useDismissable } from "@/hooks/use-dismissable";
import {
  executeWorkspaceFrameAction,
  WorkspaceAppFrame,
} from "./workspace-app-frame";
import { DeclarativeAppContent } from "@/features/declarative-apps/declarative-app-content";
import { PersonalAppsPanel } from "@/features/declarative-apps/personal-apps-panel";
import { useWorkspaceTheme } from "../workspace-shell";

import {
  getLocalizedAppDescription,
  getLocalizedAppName,
  hasPluginSettingsTab,
  hasUserSettingsSchema,
  isDeclarativeWorkspaceApp,
  isSettingsOnlyWorkspaceApp,
  normalizeWorkspaceApps,
  type NormalizedWorkspaceAppItem,
  type WorkspaceAppItem,
  type WorkspaceAppsResponse,
} from "./workspace-apps-model";

export {
  getLocalizedAppDescription,
  getLocalizedAppName,
  hasPluginSettingsTab,
  hasUserSettingsSchema,
  isSettingsOnlyWorkspaceApp,
  normalizeWorkspaceApps,
  type NormalizedWorkspaceAppItem,
  type WorkspaceAppItem,
  type WorkspaceAppsResponse,
};

const SCOPE_I18N_KEYS: Record<string, string> = {
  "source.mail:read": "workspace.apps.scopes.source_mail_read",
  "source.mail:write": "workspace.apps.scopes.source_mail_write",
  "source.mail:send": "workspace.apps.scopes.source_mail_send",
  "mail:read": "workspace.apps.scopes.mail_read",
  "mail:write": "workspace.apps.scopes.mail_write",
  "mail:send": "workspace.apps.scopes.mail_send",
  "ai:summarize": "workspace.apps.scopes.ai_summarize",
  "auth:challenge:respond": "workspace.apps.scopes.auth_challenge_respond",
  "contacts:read": "workspace.apps.scopes.contacts_read",
  "contacts:write": "workspace.apps.scopes.contacts_write",
  "calendar:read": "workspace.apps.scopes.calendar_read",
  "calendar:write": "workspace.apps.scopes.calendar_write",
  "tasks:read": "workspace.apps.scopes.tasks_read",
  "tasks:write": "workspace.apps.scopes.tasks_write",
  "notes:read": "workspace.apps.scopes.notes_read",
  "notes:write": "workspace.apps.scopes.notes_write",
};

function formatScopeLabel(
  scope: string,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  const key = SCOPE_I18N_KEYS[scope];
  if (!key) return scope;
  return t(key, { defaultValue: scope });
}

function isConsentRequired(app: NormalizedWorkspaceAppItem): boolean {
  if (app.admin_approval_required) return true;
  if (typeof app.needs_consent === "boolean") {
    return app.needs_consent;
  }
  return !app.connected;
}

const BUILTIN_APPS = [
  {
    id: "mail",
    to: "/workspace/mail",
    icon: Mail,
    labelKey: "workspace.nav.mail",
    defaultLabel: "Mail",
    descKey: "workspace.apps.builtin.mail_desc",
    defaultDesc: "Read, compose, organize threads, and manage folders.",
  },
  {
    id: "calendar",
    to: "/workspace/calendar",
    icon: Calendar,
    labelKey: "workspace.nav.calendar",
    defaultLabel: "Calendar",
    descKey: "workspace.apps.builtin.calendar_desc",
    defaultDesc: "Schedule events, view upcoming agendas, and manage invites.",
  },
  {
    id: "contacts",
    to: "/workspace/contacts",
    icon: BookUser,
    labelKey: "workspace.nav.contacts",
    defaultLabel: "Contacts",
    descKey: "workspace.apps.builtin.contacts_desc",
    defaultDesc: "Browse organization directory and personal contacts.",
  },
  {
    id: "tasks",
    to: "/workspace/tasks",
    icon: CheckSquare,
    labelKey: "workspace.nav.tasks",
    defaultLabel: "Tasks",
    descKey: "workspace.apps.builtin.tasks_desc",
    defaultDesc: "Track personal and shared team to-dos with due dates.",
  },
  {
    id: "notes",
    to: "/workspace/notes",
    icon: FileText,
    labelKey: "workspace.nav.notes",
    defaultLabel: "Notes",
    descKey: "workspace.apps.builtin.notes_desc",
    defaultDesc: "Create and collaborate on team spaces and markdown notes.",
  },
] as const;

const appsEmptyState =
  "rounded-[var(--um-radius-lg)] border-solid border-[var(--um-border)] bg-[var(--um-surface)] shadow-[var(--um-shadow-card)]";
const appsDialogContent = cn(wsDialogContent, "ws-modal-in gap-4 p-6");

/** 36px soft square that holds an app icon (no brand blue). */
function AppIconTile({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--um-surface-muted)] text-[var(--um-ink-secondary)]">
      {children}
    </div>
  );
}

function AppsSectionHeading({ title }: { title: string }) {
  return (
    <div className="flex items-center justify-between border-b border-[var(--um-border)] pb-2.5">
      <h2 className="text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
        {title}
      </h2>
    </div>
  );
}

/**
 * F10: card menus must not stack. Outside mousedown already dismisses the
 * previous menu, but keyboard activation on another card would not, so the
 * most recently opened menu closes its predecessor through this module slot.
 */
let closeActiveAppCardMenu: (() => void) | null = null;

/** Unmounts menu contents when closed so secondary actions stay off the a11y tree. */
function AppCardMoreMenu({
  testId,
  children,
}: {
  testId: string;
  children: (close: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismissable(open, containerRef, close, triggerRef);

  useEffect(() => {
    if (!open) return;
    if (closeActiveAppCardMenu && closeActiveAppCardMenu !== close) {
      closeActiveAppCardMenu();
    }
    closeActiveAppCardMenu = close;
    return () => {
      if (closeActiveAppCardMenu === close) closeActiveAppCardMenu = null;
    };
  }, [close, open]);

  return (
    <div className="relative" ref={containerRef}>
      {/* Native trigger keeps a DOM ref for the dismiss/focus-return contract. */}
      <Button asChild size="icon" variant="ghost" className={wsIconBtn}>
        <button
          ref={triggerRef}
          type="button"
          data-testid={testId}
          aria-label={t("workspace.nav.more")}
          aria-expanded={open}
          aria-haspopup="menu"
          onClick={() => setOpen((value) => !value)}
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </Button>
      {open ? (
        <div
          role="menu"
          className={cn(
            wsPopoverContent,
            "ws-popover-in absolute right-0 bottom-full z-30 mb-1 min-w-44 p-1",
          )}
        >
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}

function AppMoreMenuItem({
  testId,
  onClick,
  disabled,
  children,
}: {
  testId?: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      disabled={disabled}
      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] hover:bg-[var(--um-row-hover)] disabled:pointer-events-none disabled:opacity-50"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function WorkspaceAppsPage() {
  const builtinAccess = useBuiltinAccess();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const workspaceTheme = useWorkspaceTheme();
  const { pluginId: activePluginId, view: activeViewId } = useParams<{
    pluginId?: string;
    view?: string;
  }>();
  const hiddenCoreApps = workspaceTheme?.hiddenCoreApps ?? [];

  const [consentTarget, setConsentTarget] =
    useState<NormalizedWorkspaceAppItem | null>(null);
  const [revokeTarget, setRevokeTarget] =
    useState<NormalizedWorkspaceAppItem | null>(null);

  const mailboxScope = (getMailboxAddress() || "").toLowerCase();
  const appsQueryKey = workspaceKeys.apps(mailboxScope);
  const appsQuery = useQuery({
    queryKey: appsQueryKey,
    queryFn: async () => {
      const res = await mailboxRequest<WorkspaceAppsResponse>(
        "/api/v1/mailbox/workspace/apps",
      );
      return normalizeWorkspaceApps(res);
    },
    enabled: !workspaceTheme?.safeMode?.active,
  });

  const apps = useMemo(
    () =>
      workspaceTheme?.safeMode?.active || appsQuery.isError
        ? []
        : (appsQuery.data ?? []),
    [appsQuery.data, appsQuery.isError, workspaceTheme?.safeMode?.active],
  );

  const activeApp = useMemo(() => {
    if (!activePluginId) return undefined;
    return apps.find((item) => item.plugin_id === activePluginId);
  }, [apps, activePluginId]);

  const pageTitle = activePluginId
    ? activeApp
      ? getLocalizedAppName(activeApp, t)
      : t(`plugin.${activePluginId}.name`, { defaultValue: activePluginId })
    : t("workspace.apps.title");
  useDocumentTitle(pageTitle);

  async function refreshGrantedApps() {
    clearApiEtagCache();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: appsQueryKey }),
      queryClient.resetQueries({
        queryKey: workspaceKeys.appContributions(mailboxScope),
      }),
      refreshI18nCatalogue(),
    ]);
  }

  const grantMutation = useMutation({
    mutationFn: async (app: NormalizedWorkspaceAppItem) => {
      if (app.admin_approval_required || !apps.includes(app))
        throw new Error("Workspace grant needs review");
      return mailboxRequest<{ granted?: boolean; connected?: boolean }>(
        `/api/v1/mailbox/workspace/apps/${encodeURIComponent(app.plugin_id)}/grant`,
        {
          method: "POST",
          body: {
            scopes: app.delegated_scopes ?? [],
          },
        },
      );
    },
    onSuccess: async (_res, app) => {
      await refreshGrantedApps();
      toast.success(
        t("workspace.apps.grant_success", {
          name: getLocalizedAppName(app, t),
        }),
      );
      setConsentTarget(null);
      const target = isSettingsOnlyWorkspaceApp(app)
        ? `/workspace/settings?tab=${encodeURIComponent(`plugin:${app.plugin_id}`)}`
        : `/workspace/apps/${encodeURIComponent(app.plugin_id)}`;
      navigate(target);
    },
    onError: () => {
      toast.error(t("workspace.apps.grant_error"));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (app: NormalizedWorkspaceAppItem) => {
      return mailboxRequest<{ revoked?: boolean }>(
        `/api/v1/mailbox/workspace/apps/${encodeURIComponent(app.plugin_id)}/grant`,
        {
          method: "DELETE",
        },
      );
    },
    onSuccess: async (_res, app) => {
      await refreshGrantedApps();
      toast.success(
        t("workspace.apps.revoke_success", {
          name: getLocalizedAppName(app, t),
        }),
      );
      if (activePluginId === app.plugin_id) {
        navigate("/workspace/apps");
      }
    },
    onError: () => {
      toast.error(t("workspace.apps.revoke_error"));
    },
  });

  const handleOpenOrAdd = (app: NormalizedWorkspaceAppItem) => {
    if (isConsentRequired(app)) {
      setConsentTarget(app);
      return;
    }
    navigate(`/workspace/apps/${encodeURIComponent(app.plugin_id)}`);
  };

  const handleFrameAction = (type: string, payload?: unknown) => {
    executeWorkspaceFrameAction(type, payload, navigate);
  };

  const revokeConfirmDialog = (
    <ConfirmDialog
      open={Boolean(revokeTarget)}
      onOpenChange={(open) => {
        if (!open && !revokeMutation.isPending) {
          setRevokeTarget(null);
        }
      }}
      title={t("workspace.apps.revoke_access")}
      description={
        revokeTarget ? getLocalizedAppName(revokeTarget, t) : undefined
      }
      confirmLabel={t("workspace.apps.revoke_access")}
      destructive
      onConfirm={async () => {
        if (!revokeTarget) return;
        const target = revokeTarget;
        setRevokeTarget(null);
        await revokeMutation.mutateAsync(target).catch(() => {});
      }}
    />
  );

  if (activePluginId) {
    const needsConsent = activeApp ? isConsentRequired(activeApp) : false;
    if (
      activeApp &&
      activeApp.connected &&
      !needsConsent &&
      isSettingsOnlyWorkspaceApp(activeApp)
    ) {
      return (
        <Navigate
          to={`/workspace/settings?tab=${encodeURIComponent(`plugin:${activePluginId}`)}`}
          replace
        />
      );
    }
    const displayName = activeApp
      ? getLocalizedAppName(activeApp, t)
      : t(`plugin.${activePluginId}.name`, { defaultValue: activePluginId });
    const showSettingsShortcut = Boolean(
      activeApp && !needsConsent && hasPluginSettingsTab(activeApp),
    );

    return (
      <div
        data-testid="workspace-app-detail-view"
        className="flex flex-1 flex-col overflow-auto"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--um-border)] px-4 py-3 md:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={wsBtnSecondarySm}
              onClick={() => navigate("/workspace/apps")}
              data-testid="workspace-app-back-btn"
            >
              <ArrowLeft className="h-4 w-4" />
              {t("workspace.apps.back_to_apps")}
            </Button>
            <AppIconTile>
              <PluginIcon
                name={activeApp?.icon}
                iconUrl={activeApp?.icon_url}
                className="h-5 w-5"
              />
            </AppIconTile>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
                {displayName}
              </h1>
              <p className="truncate font-mono text-xs text-[var(--um-ink-muted)]">
                {activePluginId}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {showSettingsShortcut && (
              <Button
                asChild
                variant="outline"
                size="sm"
                className={wsBtnSecondarySm}
                data-testid={`workspace-app-detail-settings-${activePluginId}`}
              >
                <Link
                  to={`/workspace/settings?tab=${encodeURIComponent(`plugin:${activePluginId}`)}`}
                >
                  <Settings className="h-4 w-4" />
                  {t("workspace.apps.settings_shortcut", {
                    defaultValue: t("workspace.apps.settings"),
                  })}
                </Link>
              </Button>
            )}
            {activeApp && !needsConsent && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={wsBtnSecondarySm}
                disabled={revokeMutation.isPending}
                onClick={() => setRevokeTarget(activeApp)}
                data-testid={`workspace-app-revoke-${activeApp.plugin_id}`}
              >
                <Unlink className="h-4 w-4" />
                {t("workspace.apps.revoke_access")}
              </Button>
            )}
          </div>
        </div>

        {appsQuery.isLoading ? (
          <div
            data-testid="workspace-app-detail-loading"
            className="flex flex-1 flex-col gap-4 px-4 py-4 md:px-6"
          >
            <div className={cn(wsSkeleton, "h-8 w-64")} />
            <div className={cn(wsSkeleton, "min-h-[400px] flex-1")} />
          </div>
        ) : !activeApp || activeApp.admin_approval_required ? (
          <div
            role="status"
            className={cn(vellumCard, "m-4 space-y-3 p-4 text-sm")}
          >
            <p>
              {t(
                appsQuery.isError
                  ? "workspace.apps.load_error"
                  : activeApp
                    ? "workspace.apps.admin_required"
                    : "workspace.apps.access_unavailable",
              )}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={wsBtnSecondarySm}
              onClick={() => appsQuery.refetch()}
            >
              {t("workspace.apps.retry")}
            </Button>
          </div>
        ) : needsConsent && activeApp ? (
          <div
            className={cn(
              vellumCard,
              "ws-view-enter mx-4 mt-8 w-auto max-w-lg self-center p-5 sm:mx-auto sm:w-full",
            )}
          >
            <div className="space-y-1.5">
              <h2 className="flex items-center gap-2 text-base font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
                <ShieldAlert
                  className="h-5 w-5 text-[var(--um-ink-secondary)]"
                  aria-hidden="true"
                />
                {t("workspace.apps.consent.title")}
              </h2>
              <p className="text-sm text-[var(--um-ink-secondary)]">
                {t("workspace.apps.consent.description", {
                  name: displayName,
                })}
              </p>
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-[var(--um-border)] pt-4">
              <Button
                type="button"
                variant="outline"
                className={wsBtnSecondary}
                onClick={() => navigate("/workspace/apps")}
              >
                {t("workspace.apps.back_to_apps")}
              </Button>
              <Button
                type="button"
                className={wsBtnPrimary}
                onClick={() => setConsentTarget(activeApp)}
                data-testid={`workspace-app-authorize-${activeApp.plugin_id}`}
              >
                {t("workspace.apps.add_open")}
              </Button>
            </div>
          </div>
        ) : activeApp && isDeclarativeWorkspaceApp(activeApp) ? (
          <DeclarativeAppContent
            appId={activeApp.plugin_id}
            viewId={activeViewId}
          />
        ) : (
          <WorkspaceAppFrame
            borderless
            fillHeight
            pluginId={activePluginId}
            entry={activeApp?.entry}
            renderMode={activeApp?.render_mode}
            title={displayName}
            grantedScopes={
              activeApp?.granted_scopes ?? activeApp?.delegated_scopes ?? []
            }
            onAction={handleFrameAction}
            className="min-h-[600px] flex-1"
          />
        )}

        <ConsentScopeDialog
          app={consentTarget}
          open={Boolean(
            consentTarget &&
            apps.includes(consentTarget) &&
            !consentTarget.admin_approval_required,
          )}
          isSubmitting={grantMutation.isPending}
          onClose={() => setConsentTarget(null)}
          onConfirm={(app) => grantMutation.mutate(app)}
        />
        {revokeConfirmDialog}
      </div>
    );
  }

  return (
    <div
      data-testid="workspace-apps-view"
      className="flex flex-1 flex-col overflow-auto"
    >
      <div className="ws-view-enter mx-auto flex w-full max-w-[1080px] flex-col gap-8 px-4 py-5 md:px-9 md:py-8">
        <WorkspacePageHeader
          title={t("workspace.apps.title")}
          subtitle={t("workspace.apps.desc")}
          className="px-0 pb-5 pt-0 md:px-0"
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={wsBtnSecondarySm}
              disabled={appsQuery.isFetching}
              onClick={() => {
                void refreshGrantedApps();
              }}
              data-testid="workspace-apps-refresh-btn"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${appsQuery.isFetching ? "animate-spin" : ""}`}
              />
              {t("workspace.apps.refresh")}
            </Button>
          }
        />

        {/* Section 1: Built-in Apps */}
        <section
          data-testid="workspace-builtin-apps-section"
          className="space-y-3"
        >
          <AppsSectionHeading
            title={t("workspace.apps.builtin_section_title", {
              defaultValue: "Built-in Apps",
            })}
          />
          <div
            data-testid="workspace-builtin-apps-grid"
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
          >
            {BUILTIN_APPS.filter((app) =>
              canOpenBuiltin(builtinAccess, app.to),
            ).map((app) => {
              const Icon = app.icon;
              const isPinned = !hiddenCoreApps.includes(app.id);
              return (
                <div
                  key={app.id}
                  data-testid={`workspace-builtin-app-card-${app.id}`}
                  className={cn(vellumCard, "flex flex-col justify-between")}
                >
                  <div className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-3">
                        <AppIconTile>
                          <Icon className="h-[18px] w-[18px]" />
                        </AppIconTile>
                        <h3 className="truncate text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
                          {t(app.labelKey, { defaultValue: app.defaultLabel })}
                        </h3>
                      </div>
                      <span className={cn(vellumTag, "shrink-0")}>
                        {t("workspace.apps.builtin_badge", {
                          defaultValue: "Built-in",
                        })}
                      </span>
                    </div>
                    <p className="line-clamp-2 text-[13px] leading-relaxed text-[var(--um-ink-secondary)]">
                      {t(app.descKey, { defaultValue: app.defaultDesc })}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--um-border)] px-4 py-3">
                    <AppCardMoreMenu testId={`workspace-app-more-${app.id}`}>
                      {(close) => (
                        <AppMoreMenuItem
                          testId={`workspace-builtin-pin-${app.id}`}
                          onClick={() => {
                            workspaceTheme?.toggleCoreAppPin?.(app.id);
                            close();
                          }}
                        >
                          {isPinned ? (
                            <>
                              <PinOff className="h-3.5 w-3.5" />
                              {t("workspace.apps.unpin_sidebar", {
                                defaultValue: "Unpin from Sidebar",
                              })}
                            </>
                          ) : (
                            <>
                              <Pin className="h-3.5 w-3.5" />
                              {t("workspace.apps.pin_sidebar", {
                                defaultValue: "Pin to Sidebar",
                              })}
                            </>
                          )}
                        </AppMoreMenuItem>
                      )}
                    </AppCardMoreMenu>
                    <Button
                      asChild
                      size="sm"
                      variant="outline"
                      className={wsBtnSecondarySm}
                      data-testid={`workspace-builtin-open-${app.id}`}
                    >
                      <Link to={app.to}>
                        {t("workspace.apps.open")}
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Section 2: Extension Plugins */}
        <section
          data-testid="workspace-plugin-apps-section"
          className="space-y-3"
        >
          <AppsSectionHeading
            title={t("workspace.apps.plugins_section_title", {
              defaultValue: "Extension Plugins",
            })}
          />

          {workspaceTheme?.safeMode?.active ? (
            <EmptyState
              icon={<ShieldAlert className="h-6 w-6" />}
              className={appsEmptyState}
              title={t("workspace.apps.plugins_section_title", {
                defaultValue: "Extension Plugins",
              })}
              description={
                workspaceTheme.safeMode.reason === "server"
                  ? t("workspace.safe_mode.banner_server")
                  : t("workspace.safe_mode.banner_query")
              }
            />
          ) : appsQuery.isLoading ? (
            <div
              data-testid="workspace-apps-loading"
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
            >
              {[0, 1, 2].map((idx) => (
                <div key={idx} className={cn(vellumCard, "space-y-3 p-4")}>
                  <div className="flex items-center gap-3">
                    <div className={cn(wsSkeleton, "h-9 w-9 rounded-lg")} />
                    <div className={cn(wsSkeleton, "h-4 w-32")} />
                  </div>
                  <div className={cn(wsSkeleton, "h-4 w-full")} />
                  <div className={cn(wsSkeleton, "h-5 w-24")} />
                  <div className={cn(wsSkeleton, "h-8 w-full")} />
                </div>
              ))}
            </div>
          ) : appsQuery.isError ? (
            <div className={cn(vellumCard, "space-y-3 p-4")}>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-[var(--um-danger-text)]">
                  {t("workspace.apps.load_error")}
                </h3>
                <p className="text-[13px] text-[var(--um-ink-secondary)]">
                  {t("workspace.apps.load_error_desc")}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={wsBtnSecondarySm}
                onClick={() => appsQuery.refetch()}
              >
                {t("workspace.apps.retry")}
              </Button>
            </div>
          ) : apps.length === 0 ? (
            <EmptyState
              icon={<Blocks className="h-6 w-6" />}
              className={appsEmptyState}
              title={t("workspace.apps.empty_title")}
              description={t("workspace.apps.empty_desc")}
            />
          ) : (
            <div
              data-testid="workspace-apps-grid"
              className="grid items-stretch gap-3 sm:grid-cols-2 lg:grid-cols-3"
            >
              {apps.map((app) => {
                const needsConsent = isConsentRequired(app);
                const scopes = app.delegated_scopes ?? [];
                const displayName = getLocalizedAppName(app, t);
                const displayDescription = getLocalizedAppDescription(app, t);

                return (
                  <div
                    key={app.plugin_id}
                    data-testid={`workspace-app-card-${app.plugin_id}`}
                    className={cn(
                      vellumCard,
                      "flex h-full flex-col justify-between",
                    )}
                  >
                    <div className="flex flex-1 flex-col gap-3 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-3">
                          <AppIconTile>
                            <PluginIcon
                              name={app.icon}
                              iconUrl={app.icon_url}
                              className="h-[18px] w-[18px]"
                            />
                          </AppIconTile>
                          <div className="min-w-0 space-y-0.5">
                            <h3 className="truncate text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
                              {displayName}
                            </h3>
                            {(app.publisher || app.version) && (
                              <p className="truncate text-xs tabular-nums text-[var(--um-ink-muted)]">
                                {app.publisher
                                  ? `${app.publisher}${app.version ? " · " : ""}`
                                  : ""}
                                {app.version ? `v${app.version}` : ""}
                              </p>
                            )}
                          </div>
                        </div>
                        <span
                          className={cn(
                            needsConsent ? wsBadgeWarning : wsBadgeSuccess,
                            "shrink-0",
                          )}
                        >
                          {needsConsent ? (
                            t("workspace.apps.status_not_connected")
                          ) : (
                            <>
                              <CheckCircle2
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                              {t("workspace.apps.status_connected")}
                            </>
                          )}
                        </span>
                      </div>
                      <p className="line-clamp-2 min-h-[2.6rem] text-[13px] leading-relaxed text-[var(--um-ink-secondary)]">
                        {displayDescription}
                      </p>

                      <div className="mt-auto space-y-1.5 pt-1">
                        <div className="text-xs text-[var(--um-ink-muted)]">
                          {t("workspace.apps.delegated_scopes")}
                        </div>
                        {scopes.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {scopes.map((scope) => (
                              <span
                                key={scope}
                                title={scope}
                                className={wsBadgeNeutral}
                              >
                                {formatScopeLabel(scope, t)}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-[var(--um-ink-muted)]">
                            {t("workspace.apps.no_scopes")}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--um-border)] px-4 py-3">
                      {app.admin_approval_required ? (
                        <p className="text-xs text-[var(--um-ink-secondary)]">
                          {t("workspace.apps.admin_required")}
                        </p>
                      ) : needsConsent ? (
                        <Button
                          type="button"
                          size="sm"
                          className={wsBtnPrimarySm}
                          onClick={() => handleOpenOrAdd(app)}
                          data-testid={`workspace-app-add-${app.plugin_id}`}
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          {t("workspace.apps.add_open")}
                        </Button>
                      ) : isSettingsOnlyWorkspaceApp(app) ? (
                        <>
                          <AppCardMoreMenu
                            testId={`workspace-app-more-${app.plugin_id}`}
                          >
                            {(close) => (
                              <AppMoreMenuItem
                                testId={`workspace-app-revoke-${app.plugin_id}`}
                                disabled={revokeMutation.isPending}
                                onClick={() => {
                                  setRevokeTarget(app);
                                  close();
                                }}
                              >
                                <Unlink className="h-3.5 w-3.5" />
                                {t("workspace.apps.revoke_access")}
                              </AppMoreMenuItem>
                            )}
                          </AppCardMoreMenu>
                          <Button
                            asChild
                            size="sm"
                            variant="outline"
                            className={wsBtnSecondarySm}
                            data-testid={`workspace-app-settings-${app.plugin_id}`}
                          >
                            <Link
                              to={`/workspace/settings?tab=${encodeURIComponent(`plugin:${app.plugin_id}`)}`}
                            >
                              <Settings className="h-3.5 w-3.5" />
                              {t("workspace.apps.manage_settings", {
                                defaultValue: "管理设置",
                              })}
                            </Link>
                          </Button>
                        </>
                      ) : (
                        <>
                          <AppCardMoreMenu
                            testId={`workspace-app-more-${app.plugin_id}`}
                          >
                            {(close) => (
                              <>
                                {hasPluginSettingsTab(app) ? (
                                  <Link
                                    role="menuitem"
                                    data-testid={`workspace-app-settings-${app.plugin_id}`}
                                    to={`/workspace/settings?tab=${encodeURIComponent(`plugin:${app.plugin_id}`)}`}
                                    className="flex items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
                                    onClick={close}
                                  >
                                    <Settings className="h-3.5 w-3.5" />
                                    {t("workspace.apps.settings")}
                                  </Link>
                                ) : null}
                                <AppMoreMenuItem
                                  testId={`workspace-app-revoke-${app.plugin_id}`}
                                  disabled={revokeMutation.isPending}
                                  onClick={() => {
                                    setRevokeTarget(app);
                                    close();
                                  }}
                                >
                                  <Unlink className="h-3.5 w-3.5" />
                                  {t("workspace.apps.revoke_access")}
                                </AppMoreMenuItem>
                              </>
                            )}
                          </AppCardMoreMenu>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className={wsBtnSecondarySm}
                            onClick={() => handleOpenOrAdd(app)}
                            data-testid={`workspace-app-open-${app.plugin_id}`}
                          >
                            {t("workspace.apps.open")}
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {!workspaceTheme?.safeMode?.active && (
          <PersonalAppsPanel
            onOpenApp={(appId) =>
              navigate(`/workspace/apps/${encodeURIComponent(appId)}`)
            }
            onChanged={refreshGrantedApps}
          />
        )}
      </div>

      <ConsentScopeDialog
        app={consentTarget}
        open={Boolean(
          consentTarget &&
          apps.includes(consentTarget) &&
          !consentTarget.admin_approval_required,
        )}
        isSubmitting={grantMutation.isPending}
        onClose={() => setConsentTarget(null)}
        onConfirm={(app) => grantMutation.mutate(app)}
      />
      {revokeConfirmDialog}
    </div>
  );
}

interface ConsentScopeDialogProps {
  app: NormalizedWorkspaceAppItem | null;
  open: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onConfirm: (app: NormalizedWorkspaceAppItem) => void;
}

function ConsentScopeDialog({
  app,
  open,
  isSubmitting,
  onClose,
  onConfirm,
}: ConsentScopeDialogProps) {
  const { t } = useTranslation();
  const scopes = app?.delegated_scopes ?? [];
  const appName = app ? getLocalizedAppName(app, t) : "";

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isSubmitting) {
          onClose();
        }
      }}
    >
      <DialogContent
        data-testid="workspace-app-consent-dialog"
        className={appsDialogContent}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
            <ShieldCheck
              className="h-5 w-5 text-[var(--um-ink-secondary)]"
              aria-hidden="true"
            />
            {t("workspace.apps.consent.title")}
          </DialogTitle>
          <DialogDescription className="text-[13px] text-[var(--um-ink-secondary)]">
            {t("workspace.apps.consent.description", { name: appName })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 border-t border-[var(--um-border)] pt-4">
          <div className="text-xs text-[var(--um-ink-muted)]">
            {t("workspace.apps.consent.requested_scopes")}
          </div>
          {scopes.length > 0 ? (
            <ul
              data-testid="workspace-app-consent-scopes"
              className="rounded-lg border border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-3"
            >
              {scopes.map((scope) => (
                <li
                  key={scope}
                  className="flex items-center justify-between gap-2 border-b border-[var(--um-border)] py-2.5 text-sm last:border-b-0"
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[var(--um-ink)]">
                      {formatScopeLabel(scope, t)}
                    </div>
                    <div className="font-mono text-[11px] text-[var(--um-ink-muted)]">
                      {scope}
                    </div>
                  </div>
                  <span className={cn(vellumTag, "shrink-0")}>
                    {t("workspace.apps.consent.delegated_badge")}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-lg border border-[var(--um-border)] bg-[var(--um-surface-subtle)] p-3 text-xs text-[var(--um-ink-muted)]">
              {t("workspace.apps.no_scopes")}
            </p>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            className={wsBtnSecondary}
            disabled={isSubmitting}
            onClick={onClose}
            data-testid="workspace-app-consent-cancel"
          >
            {t("workspace.apps.consent.cancel")}
          </Button>
          <Button
            type="button"
            className={wsBtnPrimary}
            disabled={!app || isSubmitting}
            onClick={() => app && onConfirm(app)}
            data-testid="workspace-app-consent-confirm"
          >
            {isSubmitting
              ? t("workspace.apps.consent.authorizing")
              : t("workspace.apps.consent.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
