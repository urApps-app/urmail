import { useCallback, useEffect, useRef, useState } from "react";
import type { ThemeSidebarLayout } from "@/features/mail/theme-tokens";
import type { UserAppearanceSyncPayload } from "@/features/mail/use-webmail-preferences";
import {
  readStoredSidebarMode,
  SIDEBAR_MODE_STORAGE_KEY,
  writeStorageValue,
  type SidebarMode,
} from "../workspace-storage";
import { RAIL_PREFIXES } from "./nav-items";

/**
 * Mail, calendar, notes, contacts, directory, and settings force the rail.
 * A manual toggle there is a session override and never writes preferences.
 */
export function routeWantsRail(pathname: string): boolean {
  return RAIL_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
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
 * Stored preference vs route rail vs this-session override.
 * Write-group toggles (home, tasks, apps, MCP, notifications, trash) persist.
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
  const [trackedRail, setTrackedRail] = useState(rail);
  if (rail !== trackedRail) {
    setTrackedRail(rail);
    if (!rail) setSessionOverride(null);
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
