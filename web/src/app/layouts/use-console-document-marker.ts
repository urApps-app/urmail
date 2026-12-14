import { useLayoutEffect } from "react";

/**
 * Sets `html[data-console-surface]` while any ConsoleLayout instance is mounted
 * so portaled Radix primitives (DetailDrawer, Dialog, CommandPalette, Sheet,
 * Select, DropdownMenu, Tooltip, Toaster) inherit Ink & Vellum Console tokens.
 *
 * Strictly isolated from Workspace (`html[data-ws-surface]` / `.um-shell`).
 * Ref-counted so nested or concurrent mounts only clear the marker when the
 * final console layout unmounts.
 */
let activeConsoleUsers = 0;

export function useConsoleDocumentMarker(): void {
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    activeConsoleUsers += 1;
    root.setAttribute("data-console-surface", "");
    return () => {
      activeConsoleUsers -= 1;
      if (activeConsoleUsers <= 0) {
        activeConsoleUsers = 0;
        root.removeAttribute("data-console-surface");
      }
    };
  }, []);
}
