import type { PluginVisibilityPolicy } from "@/features/openplatform/plugin-visibility-panel";
import type { DeclarativeAppRecord } from "@/features/declarative-apps/types";
import { compareSemver } from "@/lib/semver";
import {
  getCatalogPluginVersion,
  getPluginId,
  getPluginName,
  getPluginVersion,
  type CatalogPluginEntry,
  type CatalogUpdateRecord,
  type ExtendedPluginRecord,
} from "./types";

export type StoreCategory = "builtin" | "official" | "declarative";
export type StoreFilter =
  "all" | "installed" | "builtin" | "official" | "declarative";

export type BuiltinAppId = "mail" | "contacts" | "calendar" | "tasks" | "notes";
export type ToggleableBuiltinId = "tasks" | "notes";

export interface BuiltinStoreRow {
  rowKind: "builtin";
  id: string;
  builtinId: BuiltinAppId;
  category: "builtin";
  installed: true;
  immutable: boolean;
  name: string;
  description: string;
  enabled: boolean;
  visibilityPolicy?: PluginVisibilityPolicy | null;
}

export interface OfficialInstalledRow {
  rowKind: "official_installed";
  id: string;
  pluginId: string;
  category: "official";
  installed: true;
  name: string;
  description: string;
  version: string;
  publisher?: string;
  plugin: ExtendedPluginRecord;
  updateInfo?: CatalogUpdateRecord;
  catalogEntry?: CatalogPluginEntry;
}

export interface OfficialAvailableRow {
  rowKind: "official_available";
  id: string;
  pluginId: string;
  category: "official";
  installed: false;
  name: string;
  description: string;
  version: string;
  publisher?: string;
  catalogEntry: CatalogPluginEntry;
}

export interface DeclarativeStoreRow {
  rowKind: "declarative";
  id: string;
  appId: string;
  category: "declarative";
  installed: true;
  name: string;
  description: string;
  version: string;
  app: DeclarativeAppRecord;
}

export type AppStoreRow =
  | BuiltinStoreRow
  | OfficialInstalledRow
  | OfficialAvailableRow
  | DeclarativeStoreRow;

export const TOGGLEABLE_BUILTINS: readonly ToggleableBuiltinId[] = [
  "tasks",
  "notes",
];

export const CORE_BUILTINS: readonly BuiltinAppId[] = [
  "mail",
  "contacts",
  "calendar",
];

export function parseStoreFilter(raw: string | null): StoreFilter {
  if (
    raw === "installed" ||
    raw === "builtin" ||
    raw === "official" ||
    raw === "declarative"
  ) {
    return raw;
  }
  return "all";
}

export function isDeclarativePlugin(p: ExtendedPluginRecord): boolean {
  const pid = getPluginId(p);
  return pid.startsWith("local.") || p.install_source === "declarative";
}

export function resolveCatalogUpgrade(
  plugin: ExtendedPluginRecord,
  updateMap: Map<string, CatalogUpdateRecord>,
  catalogById: Map<string, CatalogPluginEntry>,
): CatalogUpdateRecord | undefined {
  const pid = getPluginId(plugin);
  const direct = updateMap.get(pid);
  if (direct) return direct;
  const entry = catalogById.get(pid);
  if (!entry) return undefined;
  const current = getPluginVersion(plugin);
  const target = getCatalogPluginVersion(entry);
  if (
    target !== "-" &&
    current !== "-" &&
    (entry.upgrade_available || compareSemver(target, current) > 0)
  ) {
    return {
      id: pid,
      kind: "plugin",
      current_version: current,
      source_name: entry.source_name ?? "official",
      release: {
        version: target,
        digest: entry.release?.digest ?? "",
      },
    };
  }
  return undefined;
}

export function buildStoreRows(params: {
  plugins: ExtendedPluginRecord[];
  catalogEntries: CatalogPluginEntry[];
  declarativeApps: DeclarativeAppRecord[];
  updateMap: Map<string, CatalogUpdateRecord>;
  builtinPolicies: Partial<
    Record<ToggleableBuiltinId, PluginVisibilityPolicy | null>
  >;
  loadError: string | null;
  resolvePluginMeta: (p: ExtendedPluginRecord) => {
    name: string;
    description?: string;
  };
  resolveCatalogMeta: (e: CatalogPluginEntry) => {
    name: string;
    description?: string;
  };
  t: (key: string, opts?: Record<string, unknown>) => string;
}): AppStoreRow[] {
  const {
    plugins,
    catalogEntries,
    declarativeApps,
    updateMap,
    builtinPolicies,
    loadError,
    resolvePluginMeta,
    resolveCatalogMeta,
    t,
  } = params;

  const rows: AppStoreRow[] = [];

  const declarativeIds = new Set(declarativeApps.map((a) => a.id));
  const catalogById = new Map<string, CatalogPluginEntry>();
  for (const entry of catalogEntries) {
    catalogById.set(entry.id, entry);
  }

  const installedOfficialIds = new Set<string>();

  if (!loadError) {
    for (const plugin of plugins) {
      const pid = getPluginId(plugin);
      if (declarativeIds.has(pid) || isDeclarativePlugin(plugin)) {
        continue;
      }
      installedOfficialIds.add(pid);
      const meta = resolvePluginMeta(plugin);
      const catalogEntry = catalogById.get(pid);
      const updateInfo = resolveCatalogUpgrade(plugin, updateMap, catalogById);
      rows.push({
        rowKind: "official_installed",
        id: `official:${pid}`,
        pluginId: pid,
        category: "official",
        installed: true,
        name: meta.name || getPluginName(plugin),
        description:
          meta.description ||
          catalogEntry?.description ||
          t("workspace.apps.no_description", { defaultValue: "" }),
        version: getPluginVersion(plugin),
        publisher: plugin.publisher ?? plugin.manifest?.publisher,
        plugin,
        updateInfo,
        catalogEntry,
      });
    }

    for (const entry of catalogEntries) {
      if (installedOfficialIds.has(entry.id) || declarativeIds.has(entry.id)) {
        continue;
      }
      const meta = resolveCatalogMeta(entry);
      rows.push({
        rowKind: "official_available",
        id: `catalog:${entry.id}`,
        pluginId: entry.id,
        category: "official",
        installed: false,
        name: meta.name || entry.name || entry.id,
        description:
          meta.description ||
          entry.description ||
          t("workspace.apps.no_description", { defaultValue: "" }),
        version: getCatalogPluginVersion(entry),
        publisher: entry.publisher,
        catalogEntry: entry,
      });
    }
  }

  for (const builtinId of TOGGLEABLE_BUILTINS) {
    const policy = builtinPolicies[builtinId] ?? null;
    rows.push({
      rowKind: "builtin",
      id: `builtin:${builtinId}`,
      builtinId,
      category: "builtin",
      installed: true,
      immutable: false,
      name: t(`workspace.nav.${builtinId}`),
      description: t(`workspace.apps.builtin.${builtinId}_desc`),
      enabled: !policy?.deny_all,
      visibilityPolicy: policy,
    });
  }

  for (const builtinId of CORE_BUILTINS) {
    rows.push({
      rowKind: "builtin",
      id: `builtin:${builtinId}`,
      builtinId,
      category: "builtin",
      installed: true,
      immutable: true,
      name: t(`workspace.nav.${builtinId}`),
      description: t(`workspace.apps.builtin.${builtinId}_desc`),
      enabled: true,
    });
  }

  if (!loadError) {
    for (const app of declarativeApps) {
      rows.push({
        rowKind: "declarative",
        id: `declarative:${app.id}`,
        appId: app.id,
        category: "declarative",
        installed: true,
        name: app.manifest.name || app.id,
        description:
          app.manifest.description ||
          t("declarative_app.description", { defaultValue: app.id }),
        version: app.active_version || app.version,
        app,
      });
    }
  }

  return rows;
}
