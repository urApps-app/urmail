import type { LocalizedMeta } from "@/lib/extension-meta";
import type {
  CapabilityProviderRecord,
  CatalogSourceRecord,
  CatalogUpdateRecord,
  CompatibilityReport,
  FailedContract,
  HookStageSafeMode,
  PermissionDiff,
  PluginActionManifest,
  PluginActionResult,
  PluginManifest,
  PluginPackageVersion,
  PluginRecord,
  PluginRuntimeStatus,
  TrustedPublisherRecord,
  UpgradePreflightItem,
} from "@/features/openplatform/types";

export type {
  LocalizedMeta,
  CapabilityProviderRecord,
  CatalogSourceRecord,
  CatalogUpdateRecord,
  CompatibilityReport,
  FailedContract,
  HookStageSafeMode,
  PermissionDiff,
  PluginActionManifest,
  PluginActionResult,
  PluginManifest,
  PluginPackageVersion,
  PluginRecord,
  PluginRuntimeStatus,
  TrustedPublisherRecord,
  UpgradePreflightItem,
};

/** 清单 `collections[]` 的一项（只读展示所需字段，M1 声明式集合）。 */
export interface ManifestCollection {
  name: string;
  schema_version?: number;
  indexes?: Array<{ name: string; fields?: string[]; unique?: boolean }>;
  visibility?: string[];
  retention?: { soft_delete_days?: number };
  quota?: { max_records?: number; max_bytes?: number };
}

/** 清单 `events_published[]` 的一项：实际事件 ID 为 plugin.<app_id>.<name>.v<N>。 */
export interface ManifestPublishedEvent {
  name: string;
  version?: number;
  subject?: string;
}

export interface ExtendedPluginManifest extends PluginManifest {
  readme?: string;
  /** `cap:<app_id>.<name>@N` 自定义能力与内建契约名混在同一数组。 */
  provides?: string[];
  requires?: string[];
  collections?: ManifestCollection[];
  events_published?: ManifestPublishedEvent[];
  providers?: {
    event_subscriptions?: Array<{ event: string }>;
  };
  i18n?: Record<string, LocalizedMeta>;
  host_capabilities?: string[];
  provides_capabilities?: string[];
  capabilities?: string[];
  hooks?: Array<{ stage?: string; name?: string } | string>;
}

export interface ExtendedPluginRecord extends Omit<PluginRecord, "manifest"> {
  manifest?: ExtendedPluginManifest;
  staged_manifest?: ExtendedPluginManifest;
  staged_digest?: string;
  catalog_source_id?: number;
  install_source?: string;
}

export interface UpgradePreflightReport {
  target_version: string;
  compatible: UpgradePreflightItem[];
  will_disable: UpgradePreflightItem[];
  available_updates: UpgradePreflightItem[];
}

export interface CatalogRelease {
  version?: string;
  digest?: string;
  scopes?: string[];
  delegated_scopes?: string[];
  allowed_hosts?: string[];
  host_capabilities?: string[];
  status?: string;
  status_reason?: string;
  replacement_version?: string;
  permission_snapshot?: Record<string, unknown>;
  release_notes?: Record<string, { summary: string; upgrade_steps: string }>;
  requires_manual_action?: boolean;
  published_at?: string;
}
export interface CatalogMeta {
  last_synced_at?: string;
  sequence?: number;
  expires_at?: string;
  verified?: boolean;
  error?: string;
}
export interface CatalogPluginEntry {
  id: string;
  name: string;
  kind?: string;
  publisher?: string;
  description?: string;
  readme?: string;
  i18n?: Record<string, LocalizedMeta>;
  source_id?: number | string;
  source_name?: string;
  version?: string;
  latest_version?: string;
  compatible?: boolean;
  warning_untested?: boolean;
  compatibility_reason?: string;
  installed?: boolean;
  installed_version?: string;
  update_available?: boolean;
  auto_update_version?: string;
  installed_status?: string;
  installed_release_status?: string;
  staged_release_status?: string;
  scopes?: string[];
  delegated_scopes?: string[];
  allowed_hosts?: string[];
  host_capabilities?: string[];
  provides_capabilities?: string[];
  release?: CatalogRelease;
  releases?: CatalogRelease[];
}

export function matchesCatalogOrigin(
  plugin: ExtendedPluginRecord,
  record?: Pick<CatalogPluginEntry, "id" | "source_id" | "publisher">,
) {
  return (
    !!plugin.catalog_source_id &&
    record?.id === getPluginId(plugin) &&
    record.source_id === plugin.catalog_source_id &&
    (!plugin.publisher || record.publisher === plugin.publisher)
  );
}

export function activationBlocked(
  plugin: ExtendedPluginRecord,
  entry?: CatalogPluginEntry,
) {
  return (
    !!plugin.staged_version ||
    plugin.status === "pending_reapproval" ||
    entry?.installed_release_status === "revoked" ||
    plugin.last_error === "catalog release revoked"
  );
}

export function restoreBlocked(
  plugin: ExtendedPluginRecord,
  entry?: CatalogPluginEntry,
) {
  return plugin.staged_version
    ? !!entry?.staged_release_status &&
        entry.staged_release_status !== "available"
    : entry?.installed_release_status === "revoked" ||
        plugin.last_error === "catalog release revoked";
}

export interface CatalogTarget {
  id: string;
  source_id?: number | string;
  publisher?: string;
  name?: string;
  release?: CatalogRelease;
  active_version?: string;
  action: "install" | "upgrade" | "restore";
}

export interface CatalogPreview {
  id: string;
  source_id: number | string;
  publisher: string;
  active_version?: string;
  review_id: string;
  release: CatalogRelease;
  signature_valid: boolean;
  visibility: "all" | "restricted" | "none";
  visibility_policy?: import("@/features/openplatform/plugin-visibility-panel").PluginVisibilityPolicy;
  domain_scope?: "all" | "selected";
  domain_ids?: number[];
  local?: boolean;
  permission_diff?: Record<string, string[]>;
}

export function updateTarget(update: CatalogUpdateRecord): CatalogTarget {
  return {
    id: update.id,
    source_id: update.source_id,
    publisher: update.publisher,
    release: update.release,
    active_version: update.current_version,
    action:
      update.action === "compat_downgrade" || update.action === "restore"
        ? "restore"
        : "upgrade",
  };
}

export function approvalFor(
  manifest: Pick<
    CatalogRelease,
    "scopes" | "delegated_scopes" | "allowed_hosts" | "host_capabilities"
  >,
) {
  return {
    approved_scopes: [
      ...new Set([
        ...(manifest.scopes ?? []),
        ...(manifest.delegated_scopes ?? []),
      ]),
    ],
    approved_hosts: manifest.allowed_hosts ?? [],
    approved_host_capabilities: manifest.host_capabilities ?? [],
  };
}

export function lifecycleReview(
  plugin: ExtendedPluginRecord,
  approve: boolean,
) {
  const staged = Boolean(plugin.staged_version);
  const digest = staged ? plugin.staged_digest : plugin.image_digest;
  const version = staged ? plugin.staged_version : getPluginVersion(plugin);
  if (!digest || !version) return undefined;
  const manifest = staged ? plugin.staged_manifest : plugin.manifest;
  return {
    version,
    digest,
    ...(approve && manifest
      ? approvalFor(manifest)
      : {
          approved_scopes: plugin.approved_scopes ?? [],
          approved_hosts: plugin.approved_hosts ?? [],
          approved_host_capabilities: plugin.approved_host_capabilities ?? [],
        }),
  };
}

export interface DomainItem {
  id: number;
  name: string;
  domain?: string;
}

export interface PluginConfigResponse {
  config_version?: string;
  config?: Record<string, unknown>;
  configured_secrets?: Record<string, boolean>;
  decryption_reset_required?: boolean;
}

export interface PluginInspectResult {
  manifest: ExtendedPluginManifest;
  publisher?: string;
  signed?: boolean;
  signature_valid?: boolean;
  trusted?: boolean;
  trust_reason?: string;
  compatible?: boolean;
  compatibility_reason?: string;
  failed_contracts?: FailedContract[];
  high_risk_scopes?: string[];
  already_installed?: boolean;
  installed_version?: string;
}

export interface PluginInstallResponse {
  pending_approval?: boolean;
  enable_error?: string;
  skipped?: boolean;
  plugin?: ExtendedPluginRecord;
  package?: PluginPackageVersion;
}

export const KNOWN_HIGH_RISK_SCOPES = new Set([
  "auth:challenge:respond",
  "mail:send",
]);

export function getPluginId(p: PluginRecord | ExtendedPluginRecord): string {
  return String(p.plugin_id ?? p.manifest?.id ?? p.id);
}

export function getPluginName(p: PluginRecord | ExtendedPluginRecord): string {
  return p.manifest?.name ?? getPluginId(p);
}

export function getPluginVersion(
  p: PluginRecord | ExtendedPluginRecord,
): string {
  return p.active_version ?? p.version ?? p.manifest?.version ?? "-";
}

export function getHighRiskScopes(
  scopes?: string[],
  delegatedScopes?: string[],
  explicitHighRisk?: string[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of explicitHighRisk ?? []) {
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  for (const s of [...(scopes ?? []), ...(delegatedScopes ?? [])]) {
    if (KNOWN_HIGH_RISK_SCOPES.has(s) && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out.sort();
}

export function getRuntimeStatusVariant(
  status?: string,
): "success" | "destructive" | "secondary" {
  if (status === "running") return "success";
  if (status === "degraded") return "destructive";
  return "secondary";
}

export function getActionButtonVariant(
  kind?: string,
): "default" | "destructive" | "outline" {
  if (kind === "primary") return "default";
  if (kind === "danger") return "destructive";
  return "outline";
}

export function getCatalogPluginVersion(entry: CatalogPluginEntry): string {
  return entry.release?.version || entry.version || "-";
}

export function extractCatalogPluginEntries(
  res:
    | CatalogPluginEntry[]
    | { entries?: CatalogPluginEntry[]; items?: CatalogPluginEntry[] }
    | null
    | undefined,
): CatalogPluginEntry[] {
  const entries = Array.isArray(res) ? res : (res?.entries ?? res?.items);
  if (!Array.isArray(entries)) return [];
  return entries.filter((item) => !item.kind || item.kind === "plugin");
}

export function encodeArrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

const KNOWN_INSTALL_SOURCES = new Set([
  "catalog",
  "upload",
  "cli",
  "bundled",
  "builtin",
]);

export function getInstallSourceI18nKey(source?: string): string | null {
  if (!source) return null;
  const normalized = source.trim().toLowerCase();
  if (!normalized) return null;
  return KNOWN_INSTALL_SOURCES.has(normalized)
    ? `page.plugins.source.${normalized}`
    : "page.plugins.source.unknown";
}
