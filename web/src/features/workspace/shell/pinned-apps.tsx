import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  AppWindow,
  ArrowDown,
  ArrowUp,
  Bell,
  Blocks,
  Bot,
  Brain,
  Calendar,
  CheckSquare,
  FileText,
  Folder,
  Globe,
  Inbox,
  Layers,
  Mail,
  MailPlus,
  MessageSquare,
  Pin,
  Puzzle,
  RefreshCw,
  Search,
  Send,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Users,
  Wand2,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { workspacePrefetchHandlers } from "@/app/workspace-route-prefetch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { isSafePluginIconUrl } from "@/features/workspace/components/plugin-icon";
import type { NormalizedWorkspaceAppItem } from "@/features/workspace/apps/workspace-apps-model";
import { cn } from "@/lib/utils";
import { vellumNavItemActive, wsPopoverContent } from "../components/vellum";

const APP_ICON_MAP: Record<string, { key: string; Icon: LucideIcon }> = {
  mail: { key: "mail", Icon: Mail },
  email: { key: "mail", Icon: Mail },
  envelope: { key: "mail", Icon: Mail },
  "mail-plus": { key: "mail-plus", Icon: MailPlus },
  inbox: { key: "inbox", Icon: Inbox },
  send: { key: "send", Icon: Send },
  "paper-plane": { key: "send", Icon: Send },
  bot: { key: "bot", Icon: Bot },
  robot: { key: "bot", Icon: Bot },
  sparkles: { key: "sparkles", Icon: Sparkles },
  sparkle: { key: "sparkles", Icon: Sparkles },
  ai: { key: "sparkles", Icon: Sparkles },
  wand: { key: "wand", Icon: Wand2 },
  "wand-2": { key: "wand", Icon: Wand2 },
  wand2: { key: "wand", Icon: Wand2 },
  magic: { key: "wand", Icon: Wand2 },
  brain: { key: "brain", Icon: Brain },
  refresh: { key: "refresh", Icon: RefreshCw },
  "refresh-cw": { key: "refresh", Icon: RefreshCw },
  sync: { key: "refresh", Icon: RefreshCw },
  message: { key: "message", Icon: MessageSquare },
  "message-square": { key: "message", Icon: MessageSquare },
  chat: { key: "message", Icon: MessageSquare },
  bell: { key: "bell", Icon: Bell },
  notification: { key: "bell", Icon: Bell },
  notifications: { key: "bell", Icon: Bell },
  notify: { key: "bell", Icon: Bell },
  globe: { key: "globe", Icon: Globe },
  web: { key: "globe", Icon: Globe },
  calendar: { key: "calendar", Icon: Calendar },
  users: { key: "users", Icon: Users },
  contacts: { key: "users", Icon: Users },
  folder: { key: "folder", Icon: Folder },
  shield: { key: "shield", Icon: Shield },
  security: { key: "shield", Icon: Shield },
  zap: { key: "zap", Icon: Zap },
  automation: { key: "zap", Icon: Zap },
  layers: { key: "layers", Icon: Layers },
  "check-square": { key: "tasks", Icon: CheckSquare },
  tasks: { key: "tasks", Icon: CheckSquare },
  "file-text": { key: "notes", Icon: FileText },
  notes: { key: "notes", Icon: FileText },
  blocks: { key: "blocks", Icon: Blocks },
  search: { key: "search", Icon: Search },
  settings: { key: "settings", Icon: Settings },
  "app-window": { key: "app-window", Icon: AppWindow },
  puzzle: { key: "puzzle", Icon: Puzzle },
};

function normalizeIconToken(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, "-");
}

function resolveAppIconFromToken(
  raw?: string | null,
): { key: string; Icon: LucideIcon } | undefined {
  const token = normalizeIconToken(raw);
  if (!token) return undefined;
  // Own properties only: inherited Object.prototype keys such as
  // "constructor" or "tostring" would resolve to non-icon members and
  // crash the shell when the plugin icon token is attacker-chosen.
  // (F-5def0cae6d)
  if (!Object.prototype.hasOwnProperty.call(APP_ICON_MAP, token)) {
    return undefined;
  }
  return APP_ICON_MAP[token];
}

function resolveAppIconFromCapabilities(
  app: NormalizedWorkspaceAppItem,
): { key: string; Icon: LucideIcon } | undefined {
  const capabilities = [
    ...(Array.isArray(app.provides) ? app.provides : []),
    ...(Array.isArray(app.delegated_scopes) ? app.delegated_scopes : []),
    ...(Array.isArray(app.granted_scopes) ? app.granted_scopes : []),
  ].map((entry) => entry.trim().toLowerCase());

  if (
    capabilities.some(
      (cap) =>
        cap.startsWith("ai.") ||
        cap.startsWith("ai:") ||
        cap.startsWith("summary@") ||
        cap.includes("assistant"),
    ) ||
    (app.name ?? "").toLowerCase().includes("ai")
  ) {
    return { key: "sparkles", Icon: Sparkles };
  }
  if (
    capabilities.some(
      (cap) =>
        cap.startsWith("mail.source") ||
        cap.startsWith("source.mail") ||
        cap.includes("sync"),
    )
  ) {
    return { key: "refresh", Icon: RefreshCw };
  }
  if (
    capabilities.some(
      (cap) =>
        cap.startsWith("approval.channel") ||
        cap.startsWith("notify.") ||
        cap.startsWith("notification") ||
        cap.startsWith("messaging.") ||
        cap.startsWith("chat.") ||
        cap.startsWith("bot."),
    )
  ) {
    return { key: "send", Icon: Send };
  }
  if (
    capabilities.some(
      (cap) =>
        cap.startsWith("auth.") ||
        cap.startsWith("auth:") ||
        cap.startsWith("security."),
    )
  ) {
    return { key: "shield", Icon: Shield };
  }
  if (
    capabilities.some(
      (cap) => cap.startsWith("calendar.") || cap.startsWith("calendar:"),
    )
  ) {
    return { key: "calendar", Icon: Calendar };
  }
  if (
    capabilities.some(
      (cap) => cap.startsWith("mail.") || cap.startsWith("mail:"),
    )
  ) {
    return { key: "inbox", Icon: Inbox };
  }
  for (const cap of capabilities) {
    if (cap.startsWith("contacts.") || cap.startsWith("contacts:")) {
      return { key: "users", Icon: Users };
    }
    if (cap.startsWith("tasks.") || cap.startsWith("tasks:")) {
      return { key: "tasks", Icon: CheckSquare };
    }
    if (cap.startsWith("notes.") || cap.startsWith("notes:")) {
      return { key: "notes", Icon: FileText };
    }
    if (cap.startsWith("storage.") || cap.startsWith("files.")) {
      return { key: "folder", Icon: Folder };
    }
    if (cap.startsWith("webhook.") || cap.startsWith("workflow.")) {
      return { key: "zap", Icon: Zap };
    }
  }
  return undefined;
}

function resolvePinnedAppIcon(app: NormalizedWorkspaceAppItem): {
  key: string;
  Icon: LucideIcon;
} {
  const withMeta = app as NormalizedWorkspaceAppItem & {
    icon?: string;
    category?: string;
    nav?: { icon?: string };
  };
  return (
    resolveAppIconFromToken(withMeta.icon) ??
    resolveAppIconFromToken(withMeta.nav?.icon) ??
    resolveAppIconFromToken(withMeta.category) ??
    resolveAppIconFromCapabilities(app) ?? {
      key: "app-window",
      Icon: AppWindow,
    }
  );
}

export function PinnedAppIcon({
  app,
  className = "h-4 w-4 shrink-0",
}: {
  app: NormalizedWorkspaceAppItem;
  className?: string;
}) {
  const safeUrl = isSafePluginIconUrl(app.icon_url)
    ? app.icon_url.trim()
    : null;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [safeUrl]);

  if (safeUrl && !imgFailed) {
    return (
      <img
        src={safeUrl}
        alt=""
        aria-hidden="true"
        data-icon="custom"
        className={[className, "object-contain"].filter(Boolean).join(" ")}
        onError={() => setImgFailed(true)}
      />
    );
  }

  const { key, Icon } = resolvePinnedAppIcon(app);
  return <Icon className={className} data-icon={key} aria-hidden="true" />;
}

export function getAppLabel(
  app: NormalizedWorkspaceAppItem,
  t: TFunction,
  i18n?: { exists?: (key: string) => boolean },
): string {
  const fallback = app.name?.trim() || app.plugin_id;
  const slug = app.plugin_id.replace(/^urmail-/, "");
  const underscoreId = app.plugin_id.replace(/-/g, "_");
  const underscoreSlug = slug.replace(/-/g, "_");
  const candidates = Array.from(
    new Set(
      [
        `plugin.${app.plugin_id}.name`,
        `plugin.${underscoreId}.name`,
        `plugin.${slug}.name`,
        `plugin.${underscoreSlug}.name`,
      ].filter((k): k is string => Boolean(k && k.trim())),
    ),
  );
  if (typeof i18n?.exists === "function") {
    for (const key of candidates) {
      if (i18n.exists(key)) {
        return String(t(key, { defaultValue: fallback }));
      }
    }
  }
  return fallback;
}

export function userInitials(email: string, displayName?: string): string {
  const source = (displayName || email || "U").trim();
  const parts = source.split(/[\s@.]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function PinnedAppsSection({
  expanded,
  pathname,
  visibleApps,
  pinnedApps,
  onTogglePinApp,
  onMovePinnedApp,
}: {
  expanded: boolean;
  pathname: string;
  visibleApps: NormalizedWorkspaceAppItem[];
  pinnedApps: NormalizedWorkspaceAppItem[];
  onTogglePinApp: (pluginId: string) => void;
  onMovePinnedApp: (pluginId: string, direction: -1 | 1) => void;
}) {
  const { t, i18n } = useTranslation();
  const [managePinnedOpen, setManagePinnedOpen] = useState(false);
  const managePinnedRef = useRef<HTMLDivElement>(null);
  const managePinnedBtnRef = useRef<HTMLButtonElement>(null);
  const effectivePinnedIds = pinnedApps.map((app) => app.plugin_id);

  useEffect(() => {
    if (!managePinnedOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !managePinnedRef.current?.contains(target) &&
        !managePinnedBtnRef.current?.contains(target)
      ) {
        setManagePinnedOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setManagePinnedOpen(false);
        managePinnedBtnRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [managePinnedOpen]);

  if (!(pinnedApps.length > 0 || (expanded && visibleApps.length > 0))) {
    return null;
  }

  return (
    <>
      {expanded ? (
        <div className="relative mt-1">
          <div className="flex items-center justify-between px-2.5 pb-1.5 pt-4">
            <span className="text-[11px] tracking-[0.04em] text-[var(--um-ink-muted)]">
              {t("workspace.nav.pinned_apps", {
                defaultValue: "Pinned Apps",
              })}
            </span>
            {visibleApps.length > 0 && (
              <button
                ref={managePinnedBtnRef}
                type="button"
                data-testid="workspace-manage-pinned-btn"
                onClick={() => setManagePinnedOpen((prev) => !prev)}
                aria-expanded={managePinnedOpen}
                aria-label={t("workspace.nav.manage_pinned", {
                  defaultValue: "Manage Pinned",
                })}
                title={t("workspace.nav.manage_pinned", {
                  defaultValue: "Manage Pinned",
                })}
                className="flex h-6 w-6 items-center justify-center rounded-[var(--um-radius-sm)] text-[var(--um-ink-muted)] transition-colors ws-press hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {managePinnedOpen && (
            <div
              ref={managePinnedRef}
              role="dialog"
              aria-label={t("workspace.nav.manage_pinned", {
                defaultValue: "Manage Pinned",
              })}
              data-testid="workspace-manage-pinned-popover"
              className={cn(
                wsPopoverContent,
                "ws-popover-in absolute left-0 right-0 top-full z-50 mt-1 p-2",
              )}
            >
              <div className="mb-1.5 flex items-center justify-between px-1">
                <span className="text-[11px] font-semibold text-[var(--um-ink)]">
                  {t("workspace.nav.manage_pinned", {
                    defaultValue: "Manage Pinned",
                  })}
                </span>
                <Pin className="h-3 w-3 text-[var(--um-ink-muted)]" />
              </div>
              <div className="max-h-52 space-y-1 overflow-y-auto">
                {[
                  ...pinnedApps,
                  ...visibleApps.filter(
                    (app) => !effectivePinnedIds.includes(app.plugin_id),
                  ),
                ].map((app) => {
                  const appLabel = getAppLabel(app, t, i18n);
                  const pinIdx = effectivePinnedIds.indexOf(app.plugin_id);
                  const isPinned = pinIdx !== -1;
                  return (
                    <div
                      key={app.plugin_id}
                      className="flex items-center gap-1 rounded-md px-1 py-1 text-xs hover:bg-[var(--um-row-hover)]"
                    >
                      <button
                        type="button"
                        data-testid={`workspace-pin-toggle-${app.plugin_id}`}
                        aria-pressed={isPinned}
                        onClick={() => onTogglePinApp(app.plugin_id)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <span
                          className={[
                            "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border text-[9px]",
                            isPinned
                              ? "border-[var(--um-ink)] bg-[var(--um-ink)] text-[var(--um-ground)]"
                              : "border-[var(--um-border-strong)] bg-[var(--um-surface)]",
                          ].join(" ")}
                        >
                          {isPinned ? "✓" : ""}
                        </span>
                        <PinnedAppIcon
                          app={app}
                          className="h-3.5 w-3.5 shrink-0 text-[var(--um-ink-muted)]"
                        />
                        <span className="truncate text-[var(--um-ink)]">
                          {appLabel}
                        </span>
                      </button>
                      {isPinned && (
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            data-testid={`workspace-pin-up-${app.plugin_id}`}
                            disabled={pinIdx === 0}
                            onClick={() => onMovePinnedApp(app.plugin_id, -1)}
                            aria-label={t("common.move_up", {
                              defaultValue: "Move up",
                            })}
                            className="rounded p-0.5 text-[var(--um-ink-muted)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] disabled:opacity-30"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            data-testid={`workspace-pin-down-${app.plugin_id}`}
                            disabled={pinIdx === effectivePinnedIds.length - 1}
                            onClick={() => onMovePinnedApp(app.plugin_id, 1)}
                            aria-label={t("common.move_down", {
                              defaultValue: "Move down",
                            })}
                            className="rounded p-0.5 text-[var(--um-ink-muted)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] disabled:opacity-30"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div
          className="my-1 h-px w-8 bg-[var(--um-border)]"
          aria-hidden="true"
        />
      )}

      {pinnedApps.map((app) => {
        const appLabel = getAppLabel(app, t, i18n);
        const pinnedTo = `/workspace/apps/${encodeURIComponent(app.plugin_id)}`;
        const isPinnedActive =
          pathname === pinnedTo || pathname.startsWith(`${pinnedTo}/`);
        const pinnedLink = (
          <Link
            key={app.plugin_id}
            data-testid={`workspace-pinned-app-${app.plugin_id}`}
            to={pinnedTo}
            {...workspacePrefetchHandlers("/workspace/apps")}
            aria-label={appLabel}
            className={cn(
              "flex items-center rounded-[var(--um-radius-md)] text-[13px] transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
              expanded
                ? "w-full gap-2.5 px-2.5 py-[7px]"
                : "h-8 w-8 justify-center",
              isPinnedActive
                ? vellumNavItemActive
                : "text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]",
            )}
          >
            <PinnedAppIcon app={app} className="h-3.5 w-3.5 shrink-0" />
            {expanded && <span className="flex-1 truncate">{appLabel}</span>}
          </Link>
        );

        if (expanded) {
          return pinnedLink;
        }

        return (
          <Tooltip key={app.plugin_id}>
            <TooltipTrigger asChild>{pinnedLink}</TooltipTrigger>
            <TooltipContent side="right">{appLabel}</TooltipContent>
          </Tooltip>
        );
      })}
    </>
  );
}
