/** Workspace mail popout paths. Query values are startup fields or a server draft id. */

export const WORKSPACE_POPOUT_READ = "/workspace/popout/read";
export const WORKSPACE_POPOUT_COMPOSE = "/workspace/popout/compose";

/**
 * Marks a popout URL as opened in a real window. Only then does the
 * workspace shell drop its chrome; an in-app popout keeps the shell so the
 * user can navigate back without `history.back()` (decision Q3 A).
 */
export const POPOUT_WINDOW_MODE_PARAM = "window";

const READ_QUERY_KEYS = [
  "folder",
  "uid",
  "uid_validity",
  "source_scope",
] as const;
const COMPOSE_QUERY_KEYS = [
  "to",
  "cc",
  "bcc",
  "subject",
  "folder",
  "uid",
  "uid_validity",
] as const;

export function isWorkspacePopoutPath(pathname: string): boolean {
  const path = pathname.split(/[?#]/)[0] ?? "";
  return path === "/workspace/popout" || path.startsWith("/workspace/popout/");
}

/** True when the popout URL asked for window mode (`window=1`). */
export function isWorkspacePopoutWindowMode(search: string): boolean {
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  return params.get(POPOUT_WINDOW_MODE_PARAM) === "1";
}

/** Add `window=1` to a popout path, keeping its query and hash intact. */
export function withPopoutWindowMode(path: string): string {
  const hashIndex = path.indexOf("#");
  const beforeHash = hashIndex < 0 ? path : path.slice(0, hashIndex);
  const hash = hashIndex < 0 ? "" : path.slice(hashIndex);
  const queryIndex = beforeHash.indexOf("?");
  const pathname =
    queryIndex < 0 ? beforeHash : beforeHash.slice(0, queryIndex);
  const params = new URLSearchParams(
    queryIndex < 0 ? "" : beforeHash.slice(queryIndex + 1),
  );
  params.set(POPOUT_WINDOW_MODE_PARAM, "1");
  return `${pathname}?${params.toString()}${hash}`;
}

export function splitComposeAddresses(
  value: string | null | undefined,
): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function popoutReadPath(
  folder: string,
  uid: number,
  options?: {
    windowMode?: boolean;
    uidValidity?: number;
    sourceScope?: string;
  },
): string {
  const params = new URLSearchParams();
  params.set("folder", folder);
  params.set("uid", String(uid));
  if (options?.uidValidity)
    params.set("uid_validity", String(options.uidValidity));
  if (options?.sourceScope) params.set("source_scope", options.sourceScope);
  if (options?.windowMode) params.set(POPOUT_WINDOW_MODE_PARAM, "1");
  return `${WORKSPACE_POPOUT_READ}?${params.toString()}`;
}

/** Startup fields and a server draft id. Body, HTML, attachments and tokens are never written. */
export function popoutComposePath(fields: {
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  folder?: string;
  uid?: number;
  uidValidity?: number;
  /** Window mode: the shell is hidden and closing the tab is the exit. */
  windowMode?: boolean;
}): string {
  const params = new URLSearchParams();
  const put = (key: string, value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed) params.set(key, trimmed);
  };
  put("to", fields.to);
  put("cc", fields.cc);
  put("bcc", fields.bcc);
  put("subject", fields.subject);
  put("folder", fields.folder);
  if (fields.uid && Number.isSafeInteger(fields.uid) && fields.uid > 0) {
    params.set("uid", String(fields.uid));
  }
  if (
    fields.uidValidity &&
    Number.isSafeInteger(fields.uidValidity) &&
    fields.uidValidity > 0
  ) {
    params.set("uid_validity", String(fields.uidValidity));
  }
  if (fields.windowMode) params.set(POPOUT_WINDOW_MODE_PARAM, "1");
  const qs = params.toString();
  return qs ? `${WORKSPACE_POPOUT_COMPOSE}?${qs}` : WORKSPACE_POPOUT_COMPOSE;
}

/** Old `/workspace/mail/read|compose` search, minus body, attachments and credentials. */
export function legacyPopoutTarget(
  kind: "read" | "compose",
  search: string,
): string {
  const incoming = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  const allowed = kind === "read" ? READ_QUERY_KEYS : COMPOSE_QUERY_KEYS;
  const out = new URLSearchParams();
  for (const key of allowed) {
    const value = incoming.get(key);
    if (value) out.set(key, value);
  }
  const base =
    kind === "read" ? WORKSPACE_POPOUT_READ : WORKSPACE_POPOUT_COMPOSE;
  const qs = out.toString();
  return qs ? `${base}?${qs}` : base;
}
