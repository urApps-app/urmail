import type { QueryClient } from "@tanstack/react-query";
import { refreshI18nCatalogue } from "@/app/providers";
import { request } from "@/lib/api/client";
import type { PluginVisibilityPolicy } from "@/features/openplatform/plugin-visibility-panel";
import {
  extractCatalogPluginEntries,
  approvalFor,
  type CatalogTarget,
  type CatalogPreview,
  type CatalogMeta,
  type lifecycleReview,
  type CapabilityProviderRecord,
  type CatalogPluginEntry,
  type CatalogSourceRecord,
  type CatalogUpdateRecord,
  type DomainItem,
  type ExtendedPluginRecord,
  type HookStageSafeMode,
  type PluginActionResult,
  type PluginConfigResponse,
  type PluginInspectResult,
  type PluginInstallResponse,
  type PluginPackageVersion,
  type TrustedPublisherRecord,
  type UpgradePreflightReport,
} from "./types";

/**
 * Step-Up header for the privileged plugin lifecycle routes. Omitted when no
 * token is available yet, so the first attempt of a `useStepUpRetry` flow goes
 * out bare and the backend's 401 `STEP_UP_REQUIRED` drives the prompt.
 */
export function stepUpHeaders(
  stepUpToken?: string,
): { headers: Record<string, string> } | Record<string, never> {
  return stepUpToken ? { headers: { "X-UrMail-Step-Up": stepUpToken } } : {};
}

export interface PluginAttentionFields {
  last_error?: string;
  incompatible_reason?: unknown;
  permission_diff?: unknown;
  status?: string;
  approved_by_operator?: boolean;
}

export function isPluginNeedsAttention(p: PluginAttentionFields): boolean {
  return Boolean(
    p.last_error ||
    p.incompatible_reason ||
    p.permission_diff ||
    p.status === "degraded" ||
    p.status === "disabled_incompatible" ||
    p.status === "pending_reapproval" ||
    p.approved_by_operator === false,
  );
}

export async function invalidateConsolePluginQueries(
  queryClient: QueryClient,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["console", "context-plugins"] }),
    queryClient.invalidateQueries({
      queryKey: ["console", "context-plugin-updates"],
    }),
    refreshI18nCatalogue(),
  ]);
}

export async function listPlugins(): Promise<{
  plugins: ExtendedPluginRecord[];
  devMode: boolean;
}> {
  const res = await request<
    | { plugins?: ExtendedPluginRecord[]; dev_mode?: boolean }
    | ExtendedPluginRecord[]
  >("/api/open/v1/plugins", { cache: "no-store" });
  const plugins = Array.isArray(res) ? res : (res.plugins ?? []);
  const devMode = Array.isArray(res) ? false : Boolean(res.dev_mode);
  return { plugins, devMode };
}

export async function listSafeMode(): Promise<HookStageSafeMode[]> {
  const res = await request<
    { stages?: HookStageSafeMode[] } | HookStageSafeMode[]
  >("/api/open/v1/plugins/safe-mode", { cache: "no-store" });
  return Array.isArray(res) ? res : (res.stages ?? []);
}

export async function ackSafeMode(
  stage: string,
  stepUpToken: string,
): Promise<void> {
  await request(
    `/api/open/v1/plugins/safe-mode/${encodeURIComponent(stage)}/ack`,
    {
      method: "POST",
      headers: { "X-UrMail-Step-Up": stepUpToken },
      body: {},
    },
  );
}

export interface CatalogSyncAllResult {
  synced: number;
  failed: number;
  errors?: Array<{
    source_id?: number;
    name?: string;
    error?: string;
  }>;
  last_synced_at?: string;
}

export async function listCatalogEntriesWithMeta(kind = "plugin"): Promise<
  CatalogMeta & {
    entries: CatalogPluginEntry[];
    last_synced_at?: string;
  }
> {
  const res = await request<
    | CatalogPluginEntry[]
    | (CatalogMeta & {
        entries?: CatalogPluginEntry[];
        items?: CatalogPluginEntry[];
        last_synced_at?: string;
      })
  >(`/api/open/v1/catalog/entries?kind=${encodeURIComponent(kind)}`, {
    cache: "no-store",
  });
  return {
    entries: extractCatalogPluginEntries(res),
    ...(!Array.isArray(res) && {
      last_synced_at: res?.last_synced_at,
      sequence: res?.sequence,
      verified: res?.verified,
      expires_at: res?.expires_at,
      error: res?.error,
    }),
  };
}

export async function listCatalogEntries(
  kind = "plugin",
): Promise<CatalogPluginEntry[]> {
  const { entries } = await listCatalogEntriesWithMeta(kind);
  return entries;
}

export async function syncAllCatalogSources(): Promise<CatalogSyncAllResult> {
  return request<CatalogSyncAllResult>("/api/open/v1/catalog/sync-all", {
    method: "POST",
    body: {},
  });
}

export async function listCatalogUpdates(): Promise<CatalogUpdateRecord[]> {
  const res = await request<
    { updates?: CatalogUpdateRecord[] } | CatalogUpdateRecord[]
  >("/api/open/v1/plugins/catalog-updates", { cache: "no-store" });
  return Array.isArray(res) ? res : (res.updates ?? []);
}

export function catalogDetail(id: string, source?: number | string) {
  const query =
    source != null ? `?source_id=${encodeURIComponent(source)}` : "";
  return request<CatalogPluginEntry>(
    `/api/open/v1/catalog/entries/${encodeURIComponent(id)}${query}`,
    { cache: "no-store" },
  );
}

export function previewCatalogTarget(target: CatalogTarget) {
  return request<CatalogPreview>("/api/open/v1/catalog/preview", {
    method: "POST",
    body: {
      id: target.id,
      source_id: target.source_id,
      version: target.release?.version,
      action: target.action,
    },
  });
}

export function commitCatalogTarget(
  action: CatalogTarget["action"],
  preview: CatalogPreview,
  autoEnable: boolean,
  stepUpToken: string,
) {
  const path =
    action === "install"
      ? "install-from-catalog"
      : `${encodeURIComponent(preview.id)}/${action}-from-catalog`;
  return request<PluginInstallResponse>(`/api/open/v1/plugins/${path}`, {
    method: "POST",
    ...stepUpHeaders(stepUpToken),
    body: {
      id: preview.id,
      version: preview.release.version,
      source_id: preview.source_id,
      digest: preview.release.digest,
      review_id: preview.review_id,
      ...(action === "install" && { auto_enable: autoEnable }),
      ...approvalFor(preview.release),
    },
  });
}

export async function inspectPluginPackage(
  packageB64: string,
): Promise<PluginInspectResult> {
  return request<PluginInspectResult>("/api/open/v1/plugins/inspect", {
    method: "POST",
    body: { package_b64: packageB64 },
  });
}

export async function uploadPluginPackage(
  packageB64: string,
  stepUpToken: string,
  options?: { auto_enable?: boolean },
): Promise<PluginInstallResponse> {
  return request<PluginInstallResponse>("/api/open/v1/plugins", {
    method: "POST",
    headers: { "X-UrMail-Step-Up": stepUpToken },
    body: {
      package_b64: packageB64,
      ...(options?.auto_enable !== undefined
        ? { auto_enable: options.auto_enable }
        : {}),
    },
  });
}

export async function enablePlugin(
  pid: string,
  stepUpToken?: string,
  payload?: Partial<NonNullable<ReturnType<typeof lifecycleReview>>>,
): Promise<void> {
  await request(`/api/open/v1/plugins/${encodeURIComponent(pid)}/enable`, {
    method: "POST",
    ...stepUpHeaders(stepUpToken),
    body: payload ?? {},
  });
}

export async function disablePlugin(pid: string): Promise<void> {
  await request(`/api/open/v1/plugins/${encodeURIComponent(pid)}/disable`, {
    method: "POST",
  });
}

export async function uninstallPlugin(
  pid: string,
  stepUpToken?: string,
  purgeData?: boolean,
): Promise<void> {
  const query = purgeData ? "?purge_data=true" : "";
  await request(`/api/open/v1/plugins/${encodeURIComponent(pid)}${query}`, {
    method: "DELETE",
    ...stepUpHeaders(stepUpToken),
  });
}

export async function setPluginAutoUpdate(
  pid: string,
  autoUpdate: boolean,
  stepUpToken?: string,
): Promise<void> {
  await request(`/api/open/v1/plugins/${encodeURIComponent(pid)}/auto-update`, {
    method: "POST",
    ...stepUpHeaders(stepUpToken),
    body: { auto_update: autoUpdate },
  });
}

export async function getPluginConfig(
  pid: string,
  signal?: AbortSignal,
): Promise<PluginConfigResponse> {
  return request<PluginConfigResponse>(
    `/api/open/v1/plugins/${encodeURIComponent(pid)}/config`,
    { cache: "no-store", signal },
  );
}

export async function savePluginConfig(
  pid: string,
  config: Record<string, unknown>,
  version: string,
  intent?: "reset" | "clear",
): Promise<PluginConfigResponse> {
  return request<PluginConfigResponse>(
    `/api/open/v1/plugins/${encodeURIComponent(pid)}/config`,
    {
      method: "PUT",
      body: config,
      headers: {
        "If-Match": version,
        ...(intent ? { "X-UrMail-Config-Intent": intent } : {}),
      },
    },
  );
}

export async function runPluginAction(
  pid: string,
  actionId: string,
): Promise<PluginActionResult & { error?: string }> {
  return request<PluginActionResult & { error?: string }>(
    `/api/open/v1/plugins/${encodeURIComponent(pid)}/actions/${encodeURIComponent(actionId)}`,
    { method: "POST" },
  );
}

export async function setPluginDomainScope(
  pid: string,
  domainScope: "all" | "selected",
  domainIds: number[],
  stepUpToken?: string,
): Promise<void> {
  await request(
    `/api/open/v1/plugins/${encodeURIComponent(pid)}/domain-scope`,
    {
      method: "PUT",
      ...stepUpHeaders(stepUpToken),
      body: {
        domain_scope: domainScope,
        domain_ids: domainIds,
      },
    },
  );
}

export async function listPluginPackages(
  pid: string,
): Promise<PluginPackageVersion[]> {
  const res = await request<
    { packages?: PluginPackageVersion[] } | PluginPackageVersion[]
  >(`/api/open/v1/plugins/${encodeURIComponent(pid)}/packages`, {
    cache: "no-store",
  });
  return Array.isArray(res) ? res : (res.packages ?? []);
}

export async function rollbackPlugin(
  pid: string,
  version: string,
  stepUpToken?: string,
): Promise<void> {
  await request(`/api/open/v1/plugins/${encodeURIComponent(pid)}/rollback`, {
    method: "POST",
    ...stepUpHeaders(stepUpToken),
    body: { version },
  });
}

export async function restorePlugin(
  pid: string,
  options?: {
    approveExpanded?: boolean;
    stepUpToken?: string;
    review?: ReturnType<typeof lifecycleReview>;
  },
): Promise<void> {
  await request(`/api/open/v1/plugins/${encodeURIComponent(pid)}/restore`, {
    method: "POST",
    ...stepUpHeaders(options?.stepUpToken),
    body: {
      ...options?.review,
      ...(options?.approveExpanded && { approve_expanded: true }),
    },
  });
}

export async function listCatalogSources(): Promise<CatalogSourceRecord[]> {
  const res = await request<
    { sources?: CatalogSourceRecord[] } | CatalogSourceRecord[]
  >("/api/open/v1/plugins/catalog-sources", { cache: "no-store" });
  return Array.isArray(res) ? res : (res.sources ?? []);
}

export async function addCatalogSource(
  payload: {
    name: string;
    index_url: string;
    publisher: string;
    public_key_b64: string;
  },
  stepUpToken?: string,
): Promise<void> {
  await request("/api/open/v1/plugins/catalog-sources", {
    method: "POST",
    ...stepUpHeaders(stepUpToken),
    body: payload,
  });
}

export async function syncCatalogSource(id: string | number): Promise<void> {
  await request(
    `/api/open/v1/plugins/catalog-sources/${encodeURIComponent(String(id))}/sync`,
    {
      method: "POST",
      body: {},
    },
  );
}

export async function deleteCatalogSource(
  id: string | number,
  stepUpToken?: string,
): Promise<void> {
  await request(
    `/api/open/v1/plugins/catalog-sources/${encodeURIComponent(String(id))}`,
    {
      method: "DELETE",
      ...stepUpHeaders(stepUpToken),
    },
  );
}

export async function listTrustedPublishers(): Promise<
  TrustedPublisherRecord[]
> {
  const res = await request<
    { publishers?: TrustedPublisherRecord[] } | TrustedPublisherRecord[]
  >("/api/open/v1/plugins/trusted-publishers", { cache: "no-store" });
  return Array.isArray(res) ? res : (res.publishers ?? []);
}

export async function addTrustedPublisher(
  payload: { publisher: string; public_key_b64: string },
  stepUpToken: string,
): Promise<void> {
  await request("/api/open/v1/plugins/trusted-publishers", {
    method: "POST",
    headers: { "X-UrMail-Step-Up": stepUpToken },
    body: payload,
  });
}

export async function revokeTrustedPublisher(
  publisher: string,
  stepUpToken: string,
): Promise<void> {
  await request(
    `/api/open/v1/plugins/trusted-publishers/${encodeURIComponent(publisher)}/revoke`,
    {
      method: "POST",
      headers: { "X-UrMail-Step-Up": stepUpToken },
      body: {},
    },
  );
}

export async function listCapabilities(): Promise<CapabilityProviderRecord[]> {
  const res = await request<
    { capabilities?: CapabilityProviderRecord[] } | CapabilityProviderRecord[]
  >("/api/open/v1/plugins/capabilities", { cache: "no-store" });
  return Array.isArray(res) ? res : (res.capabilities ?? []);
}

export async function setDefaultCapability(
  capability: string,
  pluginId: string,
): Promise<void> {
  await request(
    `/api/open/v1/plugins/capabilities/${encodeURIComponent(capability)}/default`,
    {
      method: "PUT",
      body: { plugin_id: pluginId },
    },
  );
}

export async function runUpgradePreflightCheck(
  targetVersion: string,
): Promise<UpgradePreflightReport> {
  return request<UpgradePreflightReport>(
    "/api/v1/console/system/upgrade-check",
    {
      method: "POST",
      body: { target_version: targetVersion },
    },
  );
}

export async function listDomains(): Promise<DomainItem[]> {
  const res = await request<{ domains?: DomainItem[] } | DomainItem[]>(
    "/api/v1/domains?page_size=100",
    { cache: "no-store" },
  );
  return Array.isArray(res) ? res : (res.domains ?? []);
}

export async function getBuiltinAppVisibility(
  builtinId: "tasks" | "notes",
): Promise<PluginVisibilityPolicy> {
  return request<PluginVisibilityPolicy>(
    `/api/v1/apps/builtin/${encodeURIComponent(builtinId)}/visibility`,
    { cache: "no-store" },
  );
}

export async function putBuiltinAppVisibility(
  builtinId: "tasks" | "notes",
  policy: { version: string; deny_all: boolean },
): Promise<PluginVisibilityPolicy> {
  return request<PluginVisibilityPolicy>(
    `/api/v1/apps/builtin/${encodeURIComponent(builtinId)}/visibility`,
    {
      method: "PUT",
      body: policy,
    },
  );
}
