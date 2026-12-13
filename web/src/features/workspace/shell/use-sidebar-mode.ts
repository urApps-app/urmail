import { useCallback, useEffect, useRef, useState } from "react";
import type { ThemeSidebarLayout } from "@/features/mail/theme-tokens";
import type { UserAppearanceSyncPayload } from "@/features/mail/use-webmail-preferences";
import {
  readStoredSidebarMode,
  SIDEBAR_MODE_STORAGE_KEY,
  writeStorageValue,
  type SidebarMode,
} from "../workspace-storage";

const WORKSPACE_ROOT = "/workspace";

/** `/workspace` and `/workspace/` are the home page and keep the saved preference. */
export function isWorkspaceHomePath(pathname: string): boolean {
  return pathname === WORKSPACE_ROOT || pathname === `${WORKSPACE_ROOT}/`;
}

/**
 * F16: every workspace route except the home page forces the 68px rail.
 * `/console` (and any other non-workspace path) is unaffected and keeps the
 * saved preference.
 */
export function routeWantsRail(pathname: string): boolean {
  return (
    pathname.startsWith(`${WORKSPACE_ROOT}/`) && !isWorkspaceHomePath(pathname)
  );
}

/**
 * Page-section key of a forced-rail route (`/workspace/mail/u/1` -> `mail`).
 * A temporary expansion belongs to one section and resets when it changes.
 */
export function routeRailSection(pathname: string): string | null {
  if (!routeWantsRail(pathname)) return null;
  return pathname.slice(WORKSPACE_ROOT.length + 1).split("/")[0] || "root";
}

function initialStoredMode(): SidebarMode {
  return (
    readStoredSidebarMode() ??
    (typeof window !== "undefined" && window.innerWidth >= 1280
      ? "expanded"
      : "rail")
  );
}

/**
 * Stored preference vs route rail vs per-page override.
 *
 * The home page writes the preference. On a forced-rail route the toggle is
 * a temporary expansion: it lives only for that page section, never writes
 * preferences, and is dropped as soon as the section changes (F16/Q6+Q11).
 * Bootstrap does not overwrite a preference written earlier in this session.
 */
export function useSidebarMode(input: {
  pathname: string;
  bootstrapVersion: number;
  userPreferences: UserAppearanceSyncPayload | undefined;
  themeSidebar: ThemeSidebarLayout | undefined;
  patchUserPreferences: (patch: Partial<UserAppearanceSyncPayload>) => void;
  patchAppearancePreference: (payload: Record<string, unknown>) => void;
}): { mode: SidebarMode; toggle: () => void } {
  const {
    pathname,
    bootstrapVersion,
    userPreferences,
    themeSidebar,
    patchUserPreferences,
    patchAppearancePreference,
  } = input;

  const [storedMode, setStoredMode] = useState<SidebarMode>(initialStoredMode);
  const [sessionOverride, setSessionOverride] = useState<SidebarMode | null>(
    null,
  );
  const persistedThisSessionRef = useRef(false);

  const rail = routeWantsRail(pathname);
  const railSection = routeRailSection(pathname);
  const [trackedSection, setTrackedSection] = useState(railSection);
  if (railSection !== trackedSection) {
    // Leaving the page section drops a "this page only" expansion.
    setTrackedSection(railSection);
    setSessionOverride(null);
  }

  useEffect(() => {
    if (bootstrapVersion === 0) return;
    if (persistedThisSessionRef.current) return;
    const serverSidebarMode = userPreferences?.sidebar_mode;
    if (serverSidebarMode === "rail" || serverSidebarMode === "expanded") {
      setStoredMode(serverSidebarMode);
      writeStorageValue(SIDEBAR_MODE_STORAGE_KEY, serverSidebarMode);
      return;
    }
    if (!readStoredSidebarMode()) {
      setStoredMode(themeSidebar === "full" ? "expanded" : "rail");
    }
  }, [bootstrapVersion, userPreferences, themeSidebar]);

  const effectiveOverride = rail ? sessionOverride : null;
  const mode = effectiveOverride ?? (rail ? "rail" : storedMode);

  const toggle = useCallback(() => {
    const nextMode: SidebarMode = mode === "expanded" ? "rail" : "expanded";
    if (routeWantsRail(pathname)) {
      setSessionOverride(nextMode);
      return;
    }
    persistedThisSessionRef.current = true;
    setSessionOverride(null);
    setStoredMode(nextMode);
    writeStorageValue(SIDEBAR_MODE_STORAGE_KEY, nextMode);
    patchUserPreferences({ sidebar_mode: nextMode });
    patchAppearancePreference({ sidebar_mode: nextMode });
  }, [mode, pathname, patchAppearancePreference, patchUserPreferences]);

  return { mode, toggle };
}
