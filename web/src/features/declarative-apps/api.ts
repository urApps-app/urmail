import { request } from "@/lib/api/client";
import { mailboxRequest } from "@/features/mailbox/mailbox-api";
import { stepUpHeaders } from "@/features/plugins/api";
import type {
  DeclarativeActionRequest,
  DeclarativeActionResponse,
  DeclarativeAppDetail,
  DeclarativeAppRecord,
  DeclarativeExportResult,
  DeclarativeImportResult,
  DeclarativePolicy,
  DeclarativePreview,
  DeclarativeQueryRequest,
  DeclarativeQueryResponse,
  DeclarativeVersionRecord,
  DeclarativeViewsResponse,
  PersonalDeclarativeListResponse,
} from "./types";

/**
 * Every URL this feature talks to lives in `paths` so that aligning with the
 * backend routes is a one-place change.
 *
 * - `member`: the mailbox-bearer runtime API of the declarative runtime
 *   (`internal/api/handlers/declarative_runtime.go`). There is deliberately no
 *   image route: collections hold JSON only, so the `image` node never loads
 *   bytes (see `member-host.ts`).
 * - `admin`: the console (Open API, panel session) lifecycle API of
 *   `internal/services/gateway/declarative_admin.go`:
 *     POST   /declarative-apps/preview   dry run, `{manifest}` -> `{preview}`
 *     POST   /declarative-apps           import, `{manifest, digest}` (super admin)
 *     GET    /declarative-apps           `{apps}`
 *     GET    /declarative-apps/{id}      `{plugin, unsigned, pending_*}`
 *     GET    /declarative-apps/{id}/versions   `{versions}`
 *     GET    /declarative-apps/{id}/export     `{plugin_id, version, digest, manifest}`
 *     POST   /declarative-apps/{id}/approve    `{digest}`   (super admin + Step-Up)
 *     POST   /declarative-apps/{id}/enable                  (super admin + Step-Up)
 *     POST   /declarative-apps/{id}/disable
 *     POST   /declarative-apps/{id}/rollback   `{version}`  (super admin + Step-Up)
 *     DELETE /declarative-apps/{id}            uninstall, data kept (super admin + Step-Up)
 *   Step-Up travels in the `X-UrMail-Step-Up` header. The list is not paginated.
 */
export const declarativePaths = {
  member: {
    views: (id: string) =>
      `/api/v1/mailbox/apps/${encodeURIComponent(id)}/views`,
    query: (id: string) =>
      `/api/v1/mailbox/apps/${encodeURIComponent(id)}/query`,
    actions: (id: string) =>
      `/api/v1/mailbox/apps/${encodeURIComponent(id)}/actions`,
    personalList: "/api/v1/mailbox/declarative-apps",
    personalPreview: "/api/v1/mailbox/declarative-apps/preview",
    personalSave: "/api/v1/mailbox/declarative-apps",
    personalDelete: (id: string) =>
      `/api/v1/mailbox/declarative-apps/${encodeURIComponent(id)}`,
  },
  admin: {
    list: "/api/open/v1/declarative-apps",
    preview: "/api/open/v1/declarative-apps/preview",
    import: "/api/open/v1/declarative-apps",
    policy: "/api/open/v1/declarative-apps/policy",
    personalList: "/api/open/v1/declarative-apps/personal",
    personalDelete: (id: string) =>
      `/api/open/v1/declarative-apps/personal/${encodeURIComponent(id)}`,
    item: (id: string) =>
      `/api/open/v1/declarative-apps/${encodeURIComponent(id)}`,
    approve: (id: string) =>
      `/api/open/v1/declarative-apps/${encodeURIComponent(id)}/approve`,
    enable: (id: string) =>
      `/api/open/v1/declarative-apps/${encodeURIComponent(id)}/enable`,
    disable: (id: string) =>
      `/api/open/v1/declarative-apps/${encodeURIComponent(id)}/disable`,
    versions: (id: string) =>
      `/api/open/v1/declarative-apps/${encodeURIComponent(id)}/versions`,
    rollback: (id: string) =>
      `/api/open/v1/declarative-apps/${encodeURIComponent(id)}/rollback`,
    export: (id: string) =>
      `/api/open/v1/declarative-apps/${encodeURIComponent(id)}/export`,
  },
} as const;

// ---- member runtime --------------------------------------------------------

export function getDeclarativeViews(
  appId: string,
  signal?: AbortSignal,
): Promise<DeclarativeViewsResponse> {
  return mailboxRequest<DeclarativeViewsResponse>(
    declarativePaths.member.views(appId),
    { signal },
  );
}

export function queryDeclarative(
  appId: string,
  body: DeclarativeQueryRequest,
  signal?: AbortSignal,
): Promise<DeclarativeQueryResponse> {
  return mailboxRequest<DeclarativeQueryResponse>(
    declarativePaths.member.query(appId),
    { method: "POST", body, signal },
  );
}

export function runDeclarativeAction(
  appId: string,
  body: DeclarativeActionRequest,
): Promise<DeclarativeActionResponse> {
  return mailboxRequest<DeclarativeActionResponse>(
    declarativePaths.member.actions(appId),
    {
      method: "POST",
      body,
      ...(body.request_id ? { idempotencyKey: body.request_id } : {}),
    },
  );
}

// ---- console ---------------------------------------------------------------

/** A parsed app definition (the request bodies carry it as a JSON object). */
export type DeclarativeManifestDocument = Record<string, unknown>;

/**
 * Parses pasted / uploaded text into the manifest object the API expects, or
 * `null` when it is not a JSON object (the API would answer MANIFEST_REQUIRED).
 */
export function parseManifestDocument(
  text: string,
): DeclarativeManifestDocument | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as DeclarativeManifestDocument;
    }
  } catch {
    // fall through
  }
  return null;
}

export async function listDeclarativeApps(): Promise<DeclarativeAppRecord[]> {
  const res = await request<{ apps?: DeclarativeAppRecord[] }>(
    declarativePaths.admin.list,
    { cache: "no-store" },
  );
  return res.apps ?? [];
}

export async function previewDeclarativeApp(
  manifest: DeclarativeManifestDocument,
): Promise<DeclarativePreview> {
  const res = await request<{ preview: DeclarativePreview }>(
    declarativePaths.admin.preview,
    { method: "POST", body: { manifest } },
  );
  return res.preview;
}

/** Imports exactly the manifest that was previewed; `digest` is the preview's. */
export function importDeclarativeApp(
  manifest: DeclarativeManifestDocument,
  digest: string,
  stepUpToken?: string,
  overwriteVersion?: boolean,
): Promise<DeclarativeImportResult> {
  return request<DeclarativeImportResult>(declarativePaths.admin.import, {
    method: "POST",
    ...stepUpHeaders(stepUpToken),
    body: {
      manifest,
      digest,
      ...(overwriteVersion ? { overwrite_version: true } : {}),
    },
  });
}

/**
 * One app plus what is waiting for approval. There is no separate "pending"
 * route: the version to review comes back as `pending_digest` /
 * `pending_version` / `pending_permissions`.
 */
export function getDeclarativeApp(id: string): Promise<DeclarativeAppDetail> {
  return request<DeclarativeAppDetail>(declarativePaths.admin.item(id), {
    cache: "no-store",
  });
}

/** Approval is bound to the digest the operator reviewed. */
export async function approveDeclarativeApp(
  id: string,
  digest: string,
  stepUpToken?: string,
): Promise<void> {
  await request(declarativePaths.admin.approve(id), {
    method: "POST",
    ...stepUpHeaders(stepUpToken),
    body: { digest },
  });
}

export async function enableDeclarativeApp(
  id: string,
  stepUpToken?: string,
): Promise<void> {
  await request(declarativePaths.admin.enable(id), {
    method: "POST",
    ...stepUpHeaders(stepUpToken),
  });
}

export async function disableDeclarativeApp(id: string): Promise<void> {
  await request(declarativePaths.admin.disable(id), { method: "POST" });
}

export async function listDeclarativeVersions(
  id: string,
): Promise<DeclarativeVersionRecord[]> {
  const res = await request<{ versions?: DeclarativeVersionRecord[] }>(
    declarativePaths.admin.versions(id),
    { cache: "no-store" },
  );
  return res.versions ?? [];
}

export async function rollbackDeclarativeApp(
  id: string,
  version: string,
  stepUpToken?: string,
): Promise<void> {
  await request(declarativePaths.admin.rollback(id), {
    method: "POST",
    ...stepUpHeaders(stepUpToken),
    body: { version },
  });
}

export function exportDeclarativeApp(
  id: string,
): Promise<DeclarativeExportResult> {
  return request<DeclarativeExportResult>(declarativePaths.admin.export(id), {
    cache: "no-store",
  });
}

/** Uninstalling keeps the app's collection data; purging is a separate, explicit capability. */
export async function uninstallDeclarativeApp(
  id: string,
  stepUpToken?: string,
): Promise<void> {
  await request(declarativePaths.admin.item(id), {
    method: "DELETE",
    ...stepUpHeaders(stepUpToken),
  });
}

// ---- personal declarative apps (member) ------------------------------------

export function listPersonalDeclarativeApps(): Promise<PersonalDeclarativeListResponse> {
  return mailboxRequest<PersonalDeclarativeListResponse>(
    declarativePaths.member.personalList,
  );
}

export async function previewPersonalDeclarativeApp(
  manifest: DeclarativeManifestDocument,
): Promise<DeclarativePreview> {
  const res = await mailboxRequest<{ preview: DeclarativePreview }>(
    declarativePaths.member.personalPreview,
    { method: "POST", body: { manifest } },
  );
  return res.preview;
}

export async function savePersonalDeclarativeApp(
  manifest: DeclarativeManifestDocument,
): Promise<DeclarativeAppRecord> {
  const res = await mailboxRequest<{ plugin: DeclarativeAppRecord }>(
    declarativePaths.member.personalSave,
    { method: "POST", body: { manifest } },
  );
  return res.plugin;
}

export async function deletePersonalDeclarativeApp(id: string): Promise<void> {
  await mailboxRequest(declarativePaths.member.personalDelete(id), {
    method: "DELETE",
  });
}

// ---- declarative governance policy (console) -------------------------------

export async function getDeclarativePolicy(): Promise<DeclarativePolicy> {
  const res = await request<{ policy: DeclarativePolicy }>(
    declarativePaths.admin.policy,
    { cache: "no-store" },
  );
  return res.policy;
}

export async function updateDeclarativePolicy(
  policy: Omit<DeclarativePolicy, "updated_at">,
): Promise<DeclarativePolicy> {
  const res = await request<{ policy: DeclarativePolicy }>(
    declarativePaths.admin.policy,
    { method: "PUT", body: policy },
  );
  return res.policy;
}

export async function listAdminPersonalDeclarativeApps(): Promise<
  DeclarativeAppRecord[]
> {
  const res = await request<{ apps?: DeclarativeAppRecord[] }>(
    declarativePaths.admin.personalList,
    { cache: "no-store" },
  );
  return res.apps ?? [];
}

export async function deleteAdminPersonalDeclarativeApp(
  id: string,
): Promise<void> {
  await request(declarativePaths.admin.personalDelete(id), {
    method: "DELETE",
  });
}
