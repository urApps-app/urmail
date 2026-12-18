import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Copy,
  ExternalLink,
  Link2,
  Plug,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Unlink,
} from "lucide-react";
import { ApiRequestError, getCSRFToken, request } from "@/lib/api/client";
import { formatH23DateTime } from "@/lib/format-h23";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "@/components/ui/toast";
import { getMailboxToken, hasMailboxSession } from "./mailbox-api";

const SCOPE_LABEL_KEYS: Record<string, string> = {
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
  "source.mail:read": "workspace.apps.scopes.source_mail_read",
  "source.mail:write": "workspace.apps.scopes.source_mail_write",
  "source.mail:send": "workspace.apps.scopes.source_mail_send",
};

const SCOPE_DESC_KEYS: Record<string, string> = {
  "mail:write": "page.webmail.connected_apps.scope_desc_mail_write",
};

export interface ConnectedAppLink {
  id: number | string;
  plugin_id: string;
  plugin_name?: string;
  mailbox_id?: number;
  external_subject: string;
  delegated_scopes?: string[];
  content_policy?: string;
  is_active_selection?: boolean;
  status?: string;
  created_at?: string;
  revoked_at?: string | null;
}

export interface ConnectedAppPlugin {
  id?: string;
  plugin_id?: string;
  name?: string;
  description?: string;
  version?: string;
  enabled?: boolean;
  status?: string;
  content_policy?: string;
  delegated_scopes?: string[];
  approved_scopes?: string[];
  links?: ConnectedAppLink[];
}

export interface ConnectedAppsResponse {
  apps?: ConnectedAppPlugin[];
  plugins?: ConnectedAppPlugin[];
  items?: ConnectedAppPlugin[];
  links?: ConnectedAppLink[];
}

export interface ConnectedAppBindTokenResponse {
  token: string;
  deep_link?: string;
  instructions?: string;
  command?: string;
  delegated_scopes?: string[];
  expires_at?: string;
}

async function mailboxConnectedAppsRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PATCH" | "DELETE";
    body?: unknown;
  } = {},
): Promise<T> {
  const token = getMailboxToken();
  if (!token) {
    return request<T>(path, {
      method: options.method ?? "GET",
      body: options.body,
      cache: "no-store",
    });
  }
  const method = options.method ?? "GET";
  const csrf = getCSRFToken();
  const res = await fetch(path, {
    method,
    credentials: "include",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(csrf && method !== "GET" ? { "X-CSRF-Token": csrf } : {}),
      ...(options.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
  });
  if (!res.ok) {
    let code = "";
    let message = `HTTP ${res.status}`;
    try {
      const payload = (await res.json()) as {
        error?: { code?: string; message?: string };
      };
      if (payload?.error?.code) code = payload.error.code;
      if (payload?.error?.message) message = payload.error.message;
    } catch {
      // ignore json parse failure
    }
    throw new ApiRequestError(res.status, {
      error: {
        code: code || `HTTP_${res.status}`,
        message,
      },
    });
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function normalizeConnectedApps(
  payload: ConnectedAppsResponse | ConnectedAppPlugin[],
): {
  plugins: ConnectedAppPlugin[];
  links: ConnectedAppLink[];
} {
  const rawPlugins = Array.isArray(payload)
    ? payload
    : (payload.apps ?? payload.plugins ?? payload.items ?? []);
  const topLinks = Array.isArray(payload) ? [] : (payload.links ?? []);

  const seenLinkIds = new Set<string>();
  const links: ConnectedAppLink[] = [];

  for (const link of topLinks) {
    const key = String(link.id);
    if (!seenLinkIds.has(key)) {
      seenLinkIds.add(key);
      links.push(link);
    }
  }

  for (const plugin of rawPlugins) {
    const pluginId = plugin.plugin_id ?? plugin.id ?? "";
    for (const link of plugin.links ?? []) {
      const key = String(link.id);
      if (!seenLinkIds.has(key)) {
        seenLinkIds.add(key);
        links.push({
          ...link,
          plugin_id: link.plugin_id || pluginId,
          plugin_name: link.plugin_name || plugin.name,
          content_policy: link.content_policy || plugin.content_policy,
        });
      }
    }
  }

  return { plugins: rawPlugins, links };
}

export interface MailboxConnectedAppsSectionProps {
  hideHeader?: boolean;
  /** Scope to a single plugin (used when embedded in that plugin's settings tab). */
  pluginId?: string;
  /** Render without outer card chrome so it fits cleanly inside an existing CardContent. */
  embedded?: boolean;
  /** Notify parent when links or delegated scopes change or are refreshed. */
  onLinksChanged?: () => void;
}

export function MailboxConnectedAppsSection({
  hideHeader = false,
  pluginId: filterPluginId,
  embedded = false,
  onLinksChanged,
}: MailboxConnectedAppsSectionProps = {}) {
  const { t } = useTranslation();
  const [plugins, setPlugins] = useState<ConnectedAppPlugin[]>([]);
  const [links, setLinks] = useState<ConnectedAppLink[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bindTokens, setBindTokens] = useState<
    Record<string, ConnectedAppBindTokenResponse>
  >({});
  const [editingLinkId, setEditingLinkId] = useState<string | null>(null);
  const [draftScopes, setDraftScopes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const formatErr = useCallback(
    (err: unknown, fallbackKey: string): string => {
      if (err instanceof ApiRequestError && err.code) {
        return t(`error.${err.code}`, { defaultValue: t(fallbackKey) });
      }
      if (err instanceof Error && err.message) return err.message;
      return t(fallbackKey);
    },
    [t],
  );

  const loadConnectedApps = useCallback(async () => {
    if (!filterPluginId && !hasMailboxSession()) return;
    setLoading(true);
    setError(null);
    try {
      const data = await mailboxConnectedAppsRequest<
        ConnectedAppsResponse | ConnectedAppPlugin[]
      >("/api/v1/mailbox/connected-apps");
      const normalized = normalizeConnectedApps(data);
      setPlugins(normalized.plugins);
      setLinks(normalized.links);
    } catch (err: unknown) {
      setError(formatErr(err, "page.webmail.connected_apps.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [filterPluginId, formatErr]);

  useEffect(() => {
    void loadConnectedApps();
  }, [loadConnectedApps]);

  const handleGenerateBindToken = async (
    pluginId: string,
    requestedScopes?: string[],
  ) => {
    setBusyKey(`bind:${pluginId}`);
    setError(null);
    try {
      const body =
        requestedScopes && requestedScopes.length > 0
          ? { delegated_scopes: requestedScopes }
          : {};
      const res =
        await mailboxConnectedAppsRequest<ConnectedAppBindTokenResponse>(
          `/api/v1/mailbox/connected-apps/${encodeURIComponent(pluginId)}/bind-token`,
          { method: "POST", body },
        );
      setBindTokens((prev) => ({ ...prev, [pluginId]: res }));
      if (res.deep_link) {
        window.open(res.deep_link, "_blank", "noopener,noreferrer");
      }
    } catch (err: unknown) {
      setError(formatErr(err, "page.webmail.connected_apps.bind_failed"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenScopeEditor = (link: ConnectedAppLink) => {
    const key = String(link.id);
    if (editingLinkId === key) {
      setEditingLinkId(null);
      setDraftScopes([]);
      return;
    }
    setEditingLinkId(key);
    setDraftScopes([...(link.delegated_scopes ?? [])]);
  };

  const handleToggleDraftScope = (scope: string, checked: boolean) => {
    setDraftScopes((prev) => {
      if (checked) {
        return prev.includes(scope) ? prev : [...prev, scope];
      }
      return prev.filter((item) => item !== scope);
    });
  };

  const handleSaveLinkScopes = async (
    linkId: number | string,
    orderedAllowed: string[],
  ) => {
    const nextScopes = orderedAllowed.filter((s) => draftScopes.includes(s));
    setBusyKey(`scopes:${linkId}`);
    setError(null);
    try {
      await mailboxConnectedAppsRequest(
        `/api/v1/mailbox/connected-apps/links/${encodeURIComponent(String(linkId))}/scopes`,
        {
          method: "PATCH",
          body: { delegated_scopes: nextScopes },
        },
      );
      toast.success(t("page.webmail.connected_apps.permissions_saved"));
      setEditingLinkId(null);
      setDraftScopes([]);
      await loadConnectedApps();
      onLinksChanged?.();
    } catch (err: unknown) {
      setError(
        formatErr(err, "page.webmail.connected_apps.permissions_save_failed"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const formatScopeLabel = (scope: string): string => {
    const key = SCOPE_LABEL_KEYS[scope];
    if (!key) return scope;
    return t(key, { defaultValue: scope });
  };

  const formatScopeDesc = (scope: string): string | null => {
    const key = SCOPE_DESC_KEYS[scope];
    if (!key) return null;
    const text = t(key, { defaultValue: "" });
    return text || null;
  };

  const handleUnbind = async (linkId: number | string) => {
    setBusyKey(`unbind:${linkId}`);
    setError(null);
    try {
      await mailboxConnectedAppsRequest(
        `/api/v1/mailbox/connected-apps/links/${encodeURIComponent(String(linkId))}`,
        { method: "DELETE" },
      );
      toast.success(t("page.webmail.connected_apps.unbind_success"));
      await loadConnectedApps();
      onLinksChanged?.();
    } catch (err: unknown) {
      setError(formatErr(err, "page.webmail.connected_apps.unbind_failed"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopyToken = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("page.webmail.connected_apps.token_copied"));
    } catch {
      toast.error(t("common.copy_failed", { defaultValue: "Copy failed" }));
    }
  };

  const formatContentPolicy = (policy?: string): string => {
    if (!policy) return t("page.webmail.connected_apps.policy_default");
    return t(`page.webmail.connected_apps.policy_${policy}`, {
      defaultValue: policy,
    });
  };

  const activeLinks = links.filter((link) => !link.revoked_at);
  const pluginIds = new Set(
    plugins
      .map((plugin) => plugin.plugin_id ?? plugin.id ?? "")
      .filter((id) => id.length > 0),
  );
  const linksByPluginId = new Map<string, ConnectedAppLink[]>();
  const orphanLinks: ConnectedAppLink[] = [];
  for (const link of activeLinks) {
    if (pluginIds.has(link.plugin_id)) {
      const list = linksByPluginId.get(link.plugin_id) ?? [];
      list.push(link);
      linksByPluginId.set(link.plugin_id, list);
    } else {
      orphanLinks.push(link);
    }
  }

  const visiblePlugins = filterPluginId
    ? plugins.filter((p) => (p.plugin_id ?? p.id ?? "") === filterPluginId)
    : plugins;
  const visibleOrphanLinks = filterPluginId
    ? orphanLinks.filter((l) => l.plugin_id === filterPluginId)
    : orphanLinks;
  const isSingleEmbedded = Boolean(embedded && filterPluginId);

  if (
    loading &&
    visiblePlugins.length === 0 &&
    visibleOrphanLinks.length === 0
  ) {
    return (
      <p className="text-xs text-[var(--um-ink-muted)]">{t("state.loading")}</p>
    );
  }

  return (
    <div
      className="space-y-4"
      data-testid={
        filterPluginId ? `connected-apps-embedded-${filterPluginId}` : undefined
      }
    >
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-[var(--um-danger-border)] bg-[var(--um-danger-fill-soft)] px-3 py-2 text-xs text-[var(--um-danger-text)]"
        >
          {error}
        </p>
      )}

      <div
        className={
          embedded
            ? "space-y-3"
            : "space-y-3 rounded-xl border border-[var(--um-border)] bg-[var(--um-surface)] p-5 shadow-[var(--um-shadow-card)]"
        }
      >
        {(!isSingleEmbedded || visiblePlugins.length === 0) && (
          <div
            className={
              hideHeader
                ? "flex items-center justify-end gap-2"
                : "flex items-center justify-between gap-2"
            }
          >
            {!hideHeader && (
              <h3 className="flex items-center gap-1.5 text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
                <Plug className="h-4 w-4 text-[var(--um-ink-muted)]" />
                {t("page.webmail.connected_apps.title")}
              </h3>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={loading || busyKey !== null}
              onClick={() => {
                void loadConnectedApps().then(() => onLinksChanged?.());
              }}
            >
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
              {t("page.webmail.connected_apps.refresh_status")}
            </Button>
          </div>
        )}

        {visiblePlugins.length === 0 && visibleOrphanLinks.length === 0 ? (
          <p className="py-4 text-center text-xs text-[var(--um-ink-muted)]">
            {t("page.webmail.connected_apps.empty")}
          </p>
        ) : (
          <div className="divide-y divide-[var(--um-border)]">
            {visiblePlugins.map((plugin) => {
              const pluginId = plugin.plugin_id ?? plugin.id ?? "";
              if (!pluginId) return null;
              const pluginLinks = linksByPluginId.get(pluginId) ?? [];
              const bindToken = bindTokens[pluginId];
              const bindBusy = busyKey === `bind:${pluginId}`;
              const scopes = plugin.delegated_scopes ?? [];
              const approvedScopes =
                plugin.approved_scopes !== undefined
                  ? plugin.approved_scopes
                  : scopes;
              const approvedScopeSet = new Set(approvedScopes);
              const pluginDisabled = plugin.enabled === false;
              const noApprovedScopes =
                scopes.length > 0 && approvedScopes.length === 0;
              const copyValue = bindToken?.command || bindToken?.token || "";
              const localizedName = t(`plugin.${pluginId}.name`, {
                defaultValue: plugin.name || pluginId,
              });
              const localizedDesc = t(`plugin.${pluginId}.description`, {
                defaultValue: plugin.description ?? "",
              });

              return (
                <div
                  key={pluginId}
                  className={
                    isSingleEmbedded
                      ? "space-y-3"
                      : "space-y-3 py-4 first:pt-1 last:pb-1"
                  }
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    {isSingleEmbedded ? (
                      <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1 text-xs text-[var(--um-ink-muted)]">
                        <span>
                          {t("page.webmail.connected_apps.content_policy")}:{" "}
                          <span className="font-medium text-[var(--um-ink)]">
                            {formatContentPolicy(plugin.content_policy)}
                          </span>
                        </span>
                        {pluginLinks.length > 0 && (
                          <Badge variant="success">
                            {t("page.webmail.connected_apps.bound_count", {
                              count: pluginLinks.length,
                            })}
                          </Badge>
                        )}
                        {pluginDisabled && (
                          <Badge variant="secondary">
                            {t("page.webmail.connected_apps.plugin_disabled")}
                          </Badge>
                        )}
                        {noApprovedScopes && (
                          <Badge variant="secondary">
                            {t(
                              "page.webmail.connected_apps.admin_approval_required",
                            )}
                          </Badge>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium">
                            {localizedName}
                          </span>
                          {plugin.version && (
                            <Badge
                              variant="outline"
                              className="font-mono text-[11px]"
                            >
                              v{plugin.version}
                            </Badge>
                          )}
                          {pluginLinks.length > 0 && (
                            <Badge variant="success">
                              {t("page.webmail.connected_apps.bound_count", {
                                count: pluginLinks.length,
                              })}
                            </Badge>
                          )}
                          {pluginDisabled && (
                            <Badge variant="secondary">
                              {t("page.webmail.connected_apps.plugin_disabled")}
                            </Badge>
                          )}
                          {noApprovedScopes && (
                            <Badge variant="secondary">
                              {t(
                                "page.webmail.connected_apps.admin_approval_required",
                              )}
                            </Badge>
                          )}
                        </div>
                        {localizedDesc && (
                          <p className="text-xs text-[var(--um-ink-muted)]">
                            {localizedDesc}
                          </p>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5">
                      {isSingleEmbedded && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={loading || busyKey !== null}
                          onClick={() => {
                            void loadConnectedApps().then(() =>
                              onLinksChanged?.(),
                            );
                          }}
                        >
                          <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                          {t("page.webmail.connected_apps.refresh_status")}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          pluginDisabled || noApprovedScopes || busyKey !== null
                        }
                        onClick={() =>
                          void handleGenerateBindToken(pluginId, approvedScopes)
                        }
                      >
                        <Link2 className="h-3.5 w-3.5 mr-1.5" />
                        {bindBusy
                          ? t("state.loading")
                          : pluginLinks.length > 0
                            ? t("page.webmail.connected_apps.bind_new_account")
                            : t("page.webmail.connected_apps.generate_token")}
                      </Button>
                    </div>
                  </div>

                  {!isSingleEmbedded && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--um-ink-muted)]">
                      <span>
                        {t("page.webmail.connected_apps.content_policy")}:{" "}
                        <span className="font-medium text-[var(--um-ink)]">
                          {formatContentPolicy(plugin.content_policy)}
                        </span>
                      </span>
                    </div>
                  )}

                  {scopes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-[var(--um-ink-muted)] mr-1">
                        {t("page.webmail.connected_apps.delegated_scopes")}:
                      </span>
                      {scopes.map((scope) => (
                        <Badge
                          key={scope}
                          variant="secondary"
                          className="font-mono text-[11px]"
                        >
                          {scope}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {pluginLinks.length > 0 && (
                    <div className="space-y-2 pt-1">
                      {pluginLinks.map((link) => {
                        const linkKey = String(link.id);
                        const unbindBusy = busyKey === `unbind:${link.id}`;
                        const saveBusy = busyKey === `scopes:${link.id}`;
                        const isEditing = editingLinkId === linkKey;
                        const linkScopes = link.delegated_scopes ?? [];
                        const hasMissingApprovedScope = approvedScopes.some(
                          (scope) => !linkScopes.includes(scope),
                        );
                        const nextOrderedScopes = approvedScopes.filter((s) =>
                          draftScopes.includes(s),
                        );
                        const currentOrderedScopes = approvedScopes.filter(
                          (s) => linkScopes.includes(s),
                        );
                        const scopesChanged =
                          nextOrderedScopes.length !==
                            currentOrderedScopes.length ||
                          nextOrderedScopes.some(
                            (s, idx) => s !== currentOrderedScopes[idx],
                          );
                        const emptyDisallowed =
                          scopes.length > 0 && nextOrderedScopes.length === 0;
                        return (
                          <div
                            key={linkKey}
                            className="space-y-2 rounded-lg bg-[var(--um-surface-subtle)] px-3 py-2.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <Badge variant="success">
                                  {t("page.webmail.connected_apps.bound")}
                                </Badge>
                                {hasMissingApprovedScope && (
                                  <Badge variant="outline">
                                    {t(
                                      "page.webmail.connected_apps.new_scopes_available",
                                    )}
                                  </Badge>
                                )}
                                {link.external_subject && (
                                  <span className="font-mono text-[var(--um-ink)]">
                                    {link.external_subject}
                                  </span>
                                )}
                                {link.created_at && (
                                  <span className="text-[var(--um-ink-muted)]">
                                    {t("page.webmail.connected_apps.linked_at")}
                                    : {formatH23DateTime(link.created_at)}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {scopes.length > 0 && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant={
                                      isEditing ? "secondary" : "outline"
                                    }
                                    className="h-7 text-xs"
                                    disabled={
                                      pluginDisabled || busyKey !== null
                                    }
                                    onClick={() => handleOpenScopeEditor(link)}
                                  >
                                    <SlidersHorizontal className="h-3.5 w-3.5 mr-1.5" />
                                    {t(
                                      "page.webmail.connected_apps.manage_permissions",
                                    )}
                                  </Button>
                                )}
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 border-[var(--um-danger-border)] text-xs text-[var(--um-danger-text)] hover:bg-[var(--um-danger-fill-soft)] hover:text-[var(--um-danger-text)]"
                                  disabled={busyKey !== null}
                                  onClick={() => void handleUnbind(link.id)}
                                >
                                  <Unlink className="h-3.5 w-3.5 mr-1.5" />
                                  {unbindBusy
                                    ? t("state.loading")
                                    : t("page.webmail.connected_apps.unbind")}
                                </Button>
                              </div>
                            </div>
                            {!isEditing &&
                              linkScopes.length > 0 &&
                              linkScopes.length !== scopes.length && (
                                <div className="flex flex-wrap gap-1">
                                  {linkScopes.map((scope) => (
                                    <Badge
                                      key={scope}
                                      variant="outline"
                                      className="font-mono text-[10px]"
                                    >
                                      {scope}
                                    </Badge>
                                  ))}
                                </div>
                              )}
                            {isEditing && (
                              <div className="space-y-2.5 rounded-md border border-[var(--um-border)] bg-[var(--um-surface)] p-3">
                                <div className="space-y-2">
                                  {scopes.map((scope) => {
                                    const approved =
                                      approvedScopeSet.has(scope);
                                    const checked =
                                      approved && draftScopes.includes(scope);
                                    const label = formatScopeLabel(scope);
                                    const desc = formatScopeDesc(scope);
                                    const checkboxId = `connected-app-scope-${linkKey}-${scope}`;
                                    return (
                                      <label
                                        key={scope}
                                        htmlFor={checkboxId}
                                        className={
                                          approved
                                            ? "flex items-start gap-2.5 text-xs cursor-pointer"
                                            : "flex items-start gap-2.5 text-xs opacity-60 cursor-not-allowed"
                                        }
                                      >
                                        <Checkbox
                                          id={checkboxId}
                                          checked={checked}
                                          disabled={
                                            !approved || busyKey !== null
                                          }
                                          onCheckedChange={(state) =>
                                            handleToggleDraftScope(
                                              scope,
                                              state === true,
                                            )
                                          }
                                          className="mt-0.5"
                                        />
                                        <span className="min-w-0 flex-1 space-y-0.5">
                                          <span className="flex flex-wrap items-center gap-1.5">
                                            <span className="font-medium text-[var(--um-ink)]">
                                              {label}
                                            </span>
                                            <code className="rounded bg-[var(--um-surface-subtle)] px-1 py-0.5 font-mono text-[10px] text-[var(--um-ink-muted)]">
                                              {scope}
                                            </code>
                                            {!approved && (
                                              <Badge
                                                variant="secondary"
                                                className="text-[10px]"
                                              >
                                                {t(
                                                  "page.webmail.connected_apps.admin_approval_required",
                                                )}
                                              </Badge>
                                            )}
                                          </span>
                                          {desc && (
                                            <span className="block text-[11px] text-[var(--um-ink-muted)]">
                                              {desc}
                                            </span>
                                          )}
                                        </span>
                                      </label>
                                    );
                                  })}
                                </div>
                                {emptyDisallowed && (
                                  <p className="text-[11px] text-[var(--um-danger-text)]">
                                    {t(
                                      "page.webmail.connected_apps.permissions_empty_hint",
                                    )}
                                  </p>
                                )}
                                <div className="flex items-center justify-end gap-2 pt-1">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 text-xs"
                                    disabled={busyKey !== null}
                                    onClick={() => {
                                      setEditingLinkId(null);
                                      setDraftScopes([]);
                                    }}
                                  >
                                    {t("action.cancel")}
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    className="h-7 text-xs"
                                    disabled={
                                      !scopesChanged ||
                                      emptyDisallowed ||
                                      busyKey !== null
                                    }
                                    onClick={() =>
                                      void handleSaveLinkScopes(
                                        link.id,
                                        approvedScopes,
                                      )
                                    }
                                  >
                                    {saveBusy
                                      ? t("state.loading")
                                      : t(
                                          "page.webmail.connected_apps.permissions_save",
                                        )}
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {bindToken && (
                    <div className="space-y-2 rounded-lg bg-[var(--um-surface-subtle)] p-3 text-xs">
                      <p className="text-[var(--um-ink-muted)]">
                        {bindToken.instructions ||
                          t("page.webmail.connected_apps.bind_instructions")}
                      </p>
                      {bindToken.deep_link && (
                        <a
                          href={bindToken.deep_link}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-[var(--um-ink)] underline underline-offset-4 break-all"
                        >
                          <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                          {bindToken.deep_link}
                        </a>
                      )}
                      {copyValue && (
                        <div className="flex items-center gap-2">
                          <code className="flex-1 rounded-md border border-[var(--um-border)] bg-[var(--um-surface)] px-2 py-1 font-mono text-xs select-all break-all">
                            {copyValue}
                          </code>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void handleCopyToken(copyValue)}
                          >
                            <Copy className="h-3.5 w-3.5 mr-1" />
                            {t("action.copy")}
                          </Button>
                        </div>
                      )}
                      {bindToken.expires_at && (
                        <p className="text-[11px] text-[var(--um-ink-muted)]">
                          {t("page.webmail.connected_apps.expires_at")}:{" "}
                          {formatH23DateTime(bindToken.expires_at)}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {visibleOrphanLinks.length > 0 && (
              <div className="space-y-2.5 pt-4">
                <h4 className="text-xs font-medium text-[var(--um-ink-muted)] flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {t("page.webmail.connected_apps.other_bound_title")}
                </h4>
                <div className="space-y-2">
                  {visibleOrphanLinks.map((link) => {
                    const unbindBusy = busyKey === `unbind:${link.id}`;
                    const displayName = t(`plugin.${link.plugin_id}.name`, {
                      defaultValue: link.plugin_name || link.plugin_id,
                    });
                    return (
                      <div
                        key={String(link.id)}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--um-surface-subtle)] px-3 py-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{displayName}</span>
                          <Badge variant="success">
                            {t("page.webmail.connected_apps.bound")}
                          </Badge>
                          {link.external_subject && (
                            <span className="font-mono text-[var(--um-ink-muted)]">
                              {link.external_subject}
                            </span>
                          )}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 border-[var(--um-danger-border)] text-xs text-[var(--um-danger-text)] hover:bg-[var(--um-danger-fill-soft)] hover:text-[var(--um-danger-text)]"
                          disabled={busyKey !== null}
                          onClick={() => void handleUnbind(link.id)}
                        >
                          <Unlink className="h-3.5 w-3.5 mr-1.5" />
                          {unbindBusy
                            ? t("state.loading")
                            : t("page.webmail.connected_apps.unbind")}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
