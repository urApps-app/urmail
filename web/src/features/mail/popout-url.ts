/** Workspace mail popout paths. Query values are startup fields or a server draft id. */

export const WORKSPACE_POPOUT_READ = "/workspace/popout/read";
export const WORKSPACE_POPOUT_COMPOSE = "/workspace/popout/compose";

const READ_QUERY_KEYS = ["folder", "uid", "uid_validity"] as const;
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

export function splitComposeAddresses(
  value: string | null | undefined,
): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function popoutReadPath(folder: string, uid: number): string {
  const params = new URLSearchParams();
  params.set("folder", folder);
  params.set("uid", String(uid));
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
