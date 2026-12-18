export const SCOPE_LABEL_KEYS: Record<string, string> = {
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
  "source.calendar:read": "workspace.apps.scopes.source_calendar_read",
  "source.calendar:write": "workspace.apps.scopes.source_calendar_write",
  "source.contacts:read": "workspace.apps.scopes.source_contacts_read",
  "source.contacts:write": "workspace.apps.scopes.source_contacts_write",
};

export const SCOPE_DESC_KEYS: Record<string, string> = {
  "mail:write": "page.webmail.connected_apps.scope_desc_mail_write",
};

type TranslateFn = (key: string, opts?: Record<string, unknown>) => string;

export function formatScopeLabel(scope: string, t: TranslateFn): string {
  const key = SCOPE_LABEL_KEYS[scope];
  if (!key) return scope;
  return t(key, { defaultValue: scope });
}

export function formatScopeDesc(scope: string, t: TranslateFn): string | null {
  const key = SCOPE_DESC_KEYS[scope];
  if (!key) return null;
  const text = t(key, { defaultValue: "" });
  return text || null;
}
