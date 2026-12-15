import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { useOptionalAuth } from "@/app/auth-context";
import { Badge } from "@/components/ui/badge";

interface ScopeOption {
  scope: string;
  group: string;
  requiredPerm?: string;
  bodyRead?: boolean;
  descKey?: string;
}

const ADMIN_SCOPES: ScopeOption[] = [
  { scope: "ops:read", group: "platform", requiredPerm: "system:read" },
  { scope: "ops:write", group: "platform", requiredPerm: "system:manage" },
  {
    scope: "domains:read",
    group: "provisioning",
    requiredPerm: "domains:read",
  },
  {
    scope: "domains:write",
    group: "provisioning",
    requiredPerm: "domains:write",
  },
  {
    scope: "mailboxes:read",
    group: "provisioning",
    requiredPerm: "mailboxes:read",
  },
  {
    scope: "mailboxes:write",
    group: "provisioning",
    requiredPerm: "mailboxes:write",
  },
  {
    scope: "aliases:read",
    group: "provisioning",
    requiredPerm: "aliases:read",
  },
  {
    scope: "aliases:write",
    group: "provisioning",
    requiredPerm: "aliases:write",
  },
  {
    scope: "directory:sync",
    group: "provisioning",
    requiredPerm: "mailboxes:write",
  },
  {
    scope: "api_keys:read",
    group: "credentials",
    requiredPerm: "open_api:read",
  },
  {
    scope: "api_keys:write",
    group: "credentials",
    requiredPerm: "open_api:write",
  },
  { scope: "pats:read", group: "credentials", requiredPerm: "open_api:read" },
  { scope: "pats:write", group: "credentials", requiredPerm: "open_api:write" },
  {
    scope: "webhooks:read",
    group: "integration",
    requiredPerm: "open_api:read",
  },
  {
    scope: "webhooks:write",
    group: "integration",
    requiredPerm: "open_api:write",
  },
  { scope: "plugins:read", group: "integration", requiredPerm: "plugins:read" },
  {
    scope: "plugins:write",
    group: "integration",
    requiredPerm: "plugins:write",
  },
  { scope: "sso:read", group: "identity", requiredPerm: "sso:read" },
  { scope: "sso:write", group: "identity", requiredPerm: "sso:write" },
  {
    scope: "compliance:read",
    group: "compliance",
    requiredPerm: "archive:read",
  },
  {
    scope: "compliance:write",
    group: "compliance",
    requiredPerm: "archive:manage",
  },
  {
    scope: "messages:send",
    group: "messaging",
    requiredPerm: "delivery:manage",
  },
  { scope: "mail:read", group: "forbidden_body", bodyRead: true },
  { scope: "messages:read", group: "forbidden_body", bodyRead: true },
  { scope: "attachments:read", group: "forbidden_body", bodyRead: true },
];

export const PAT_SCOPES: ScopeOption[] = [
  { scope: "mail:read", group: "mail", descKey: "oauth.scope_mail_read" },
  { scope: "mail:write", group: "mail", descKey: "oauth.scope_mail_write" },
  { scope: "mail:draft", group: "mail", descKey: "oauth.scope_mail_draft" },
  { scope: "mail:send", group: "mail", descKey: "oauth.scope_mail_send" },
  { scope: "mail:delete", group: "mail", descKey: "oauth.scope_mail_delete" },
  {
    scope: "calendar:read",
    group: "calendar",
    descKey: "oauth.scope_calendar_read",
  },
  {
    scope: "calendar:write",
    group: "calendar",
    descKey: "oauth.scope_calendar_write",
  },
  {
    scope: "calendar:delete",
    group: "calendar",
    descKey: "oauth.scope_calendar_delete",
  },
  {
    scope: "contacts:read",
    group: "contacts",
    descKey: "oauth.scope_contacts_read",
  },
  {
    scope: "contacts:write",
    group: "contacts",
    descKey: "oauth.scope_contacts_write",
  },
  {
    scope: "contacts:delete",
    group: "contacts",
    descKey: "oauth.scope_contacts_delete",
  },
  {
    scope: "directory:read",
    group: "contacts",
    descKey: "oauth.scope_directory_read",
  },
  { scope: "tasks:read", group: "tasks", descKey: "oauth.scope_tasks_read" },
  { scope: "tasks:write", group: "tasks", descKey: "oauth.scope_tasks_write" },
  {
    scope: "tasks:delete",
    group: "tasks",
    descKey: "oauth.scope_tasks_delete",
  },
  { scope: "notes:read", group: "notes", descKey: "oauth.scope_notes_read" },
  { scope: "notes:write", group: "notes", descKey: "oauth.scope_notes_write" },
  {
    scope: "notes:delete",
    group: "notes",
    descKey: "oauth.scope_notes_delete",
  },
  { scope: "apps:read", group: "apps", descKey: "oauth.scope_apps_read" },
  { scope: "apps:write", group: "apps", descKey: "oauth.scope_apps_write" },
  {
    scope: "apps:destructive",
    group: "apps",
    descKey: "oauth.scope_apps_destructive",
  },
  {
    scope: "pats:read",
    group: "credentials",
    descKey: "oauth.scope_pats_read",
  },
  {
    scope: "pats:write",
    group: "credentials",
    descKey: "oauth.scope_pats_write",
  },
];

const PAT_SCOPE_GROUPS: { id: string; labelKey: string; fallback: string }[] = [
  {
    id: "mail",
    labelKey: "page.open_platform.pats.scope_group.mail",
    fallback: "Mail",
  },
  {
    id: "calendar",
    labelKey: "page.open_platform.pats.scope_group.calendar",
    fallback: "Calendar",
  },
  {
    id: "contacts",
    labelKey: "page.open_platform.pats.scope_group.contacts",
    fallback: "Contacts & Directory",
  },
  {
    id: "tasks",
    labelKey: "page.open_platform.pats.scope_group.tasks",
    fallback: "Tasks",
  },
  {
    id: "notes",
    labelKey: "page.open_platform.pats.scope_group.notes",
    fallback: "Notes",
  },
  {
    id: "apps",
    labelKey: "page.open_platform.pats.scope_group.apps",
    fallback: "Apps",
  },
  {
    id: "credentials",
    labelKey: "page.open_platform.pats.scope_group.credentials",
    fallback: "Credentials",
  },
];

interface ScopeSelectorProps {
  kind: "api_key" | "pat";
  scopeLevel?: "tenant" | "platform";
  selected: string[];
  onChange: (scopes: string[]) => void;
}

export function ScopeSelector({
  kind,
  selected,
  onChange,
}: ScopeSelectorProps) {
  const { t } = useTranslation();
  const auth = useOptionalAuth();

  const options =
    kind === "pat"
      ? PAT_SCOPES
      : ADMIN_SCOPES.filter((o) => {
          if (o.bodyRead) return true;
          if (!auth || auth.isSuperAdmin || !o.requiredPerm) return true;
          return auth.hasPermission(o.requiredPerm);
        });

  const toggle = (scope: string, disabled?: boolean) => {
    if (disabled) return;
    if (selected.includes(scope)) {
      onChange(selected.filter((s) => s !== scope));
    } else {
      onChange([...selected, scope]);
    }
  };

  const renderOption = (opt: ScopeOption) => {
    const active = selected.includes(opt.scope);
    const disabled = kind === "api_key" && Boolean(opt.bodyRead);
    const title = disabled
      ? t("page.open_platform.api_keys.body_read_forbidden_hint")
      : opt.descKey
        ? t(opt.descKey, { defaultValue: opt.scope })
        : opt.scope;
    return (
      <button
        key={opt.scope}
        type="button"
        disabled={disabled}
        onClick={() => toggle(opt.scope, disabled)}
        title={title}
        className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-mono border transition-colors ${
          disabled
            ? "opacity-45 cursor-not-allowed border-dashed border-muted-foreground/40 text-muted-foreground"
            : active
              ? "bg-primary text-primary-foreground border-primary cursor-pointer"
              : "bg-background hover:bg-muted border-border text-foreground cursor-pointer"
        }`}
      >
        <span>{opt.scope}</span>
      </button>
    );
  };

  return (
    <div className="space-y-2">
      {kind === "pat" ? (
        <div className="space-y-2.5 rounded-md border bg-muted/20 p-2.5">
          {PAT_SCOPE_GROUPS.map((grp) => {
            const groupOptions = options.filter((o) => o.group === grp.id);
            if (groupOptions.length === 0) return null;
            return (
              <div key={grp.id} className="space-y-1">
                <div className="text-[11px] font-medium text-muted-foreground">
                  {t(grp.labelKey, { defaultValue: grp.fallback })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {groupOptions.map(renderOption)}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5 rounded-md border bg-muted/20 p-2.5">
          {options.map(renderOption)}
        </div>
      )}
      {kind === "api_key" && (
        <p className="flex items-center gap-1.5 text-[11px] text-[var(--console-status-warn-text)]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            {t("page.open_platform.api_keys.body_read_forbidden_hint")}
          </span>
        </p>
      )}
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {selected.map((s) => (
            <Badge
              key={s}
              variant="secondary"
              className="font-mono text-[10px]"
            >
              {s}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}
