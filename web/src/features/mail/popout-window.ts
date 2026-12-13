/** Open mail popouts as real browser windows, preserving user activation across draft saves. */
import { withPopoutWindowMode } from "./popout-url";

/**
 * Read popouts reuse one window: opening another message replaces the
 * current one, which is what the user expects from a reading window.
 */
export const MAIL_POPOUT_READ_TARGET = "urmail-mail-popout-read";
/**
 * Compose popouts get a unique target per window (decision Q1 A / N1): a
 * second letter must never replace one that is still being written.
 */
export const MAIL_POPOUT_COMPOSE_TARGET_PREFIX = "urmail-compose-";

/**
 * Explicit size forces a window chrome popup in Chromium/Safari/Firefox.
 * Do not put `noopener` here — that makes window.open() return null and
 * prevents navigating the placeholder after an async draft save.
 */
export const MAIL_POPOUT_FEATURES =
  "popup=yes,width=1024,height=800,menubar=no,toolbar=no,location=yes,status=yes,resizable=yes,scrollbars=yes";

export function absolutePopoutUrl(path: string): string {
  if (typeof window === "undefined") return path;
  return new URL(path, window.location.origin).href;
}

/** A fresh, unique window target for one compose popout. */
export function newMailPopoutComposeTarget(): string {
  let id: string;
  try {
    id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  } catch {
    id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
  return `${MAIL_POPOUT_COMPOSE_TARGET_PREFIX}${id}`;
}

/**
 * Desktop viewports open a sized window (decision Q2 A). Narrow screens keep
 * the flow inside the app tab so the mobile back gesture still works.
 */
export function shouldOpenPopout(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia !== "function") return false;
  try {
    return !window.matchMedia("(max-width: 767px)").matches;
  } catch {
    return false;
  }
}

function detachOpener(popup: Window): void {
  try {
    popup.opener = null;
  } catch {
    // Cross-origin or browser policy — ignore.
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * A reserved window is blank until the draft save resolves. Write a minimal
 * loading page so the popup never shows an empty white document.
 */
function writeLoadingPlaceholder(popup: Window, label: string): void {
  try {
    const doc = popup.document;
    if (!doc) return;
    const text = escapeHtml(label || "Loading…");
    doc.open();
    doc.write(
      `<!doctype html><html><head><meta charset="utf-8"><title>${text}</title></head>` +
        `<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;gap:10px;font:14px system-ui,-apple-system,sans-serif;color:#6b7280">` +
        `<span style="width:14px;height:14px;border:2px solid #d1d5db;border-top-color:#6b7280;border-radius:50%;display:inline-block;animation:urmail-popout-spin .8s linear infinite"></span>` +
        `<span>${text}</span>` +
        `<style>@keyframes urmail-popout-spin{to{transform:rotate(360deg)}}</style>` +
        `</body></html>`,
    );
    doc.close();
  } catch {
    // Cross-origin or already-closed window: navigation replaces it anyway.
  }
}

/**
 * Synchronously reserve a popout window while the click gesture is still
 * active. Compose windows are unique per call; read windows reuse one target.
 */
export function openMailPopoutPlaceholder(
  target: string = newMailPopoutComposeTarget(),
  label = "",
): Window | null {
  if (typeof window === "undefined") return null;
  let popup: Window | null = null;
  try {
    popup = window.open("about:blank", target, MAIL_POPOUT_FEATURES);
  } catch {
    return null;
  }
  if (!popup) return null;
  detachOpener(popup);
  writeLoadingPlaceholder(popup, label);
  return popup;
}

/**
 * Navigate a reserved popout to the final SPA path. Returns false when the
 * window was already closed or the navigation failed, so the caller keeps
 * its own composer/state instead of silently losing it (F17).
 */
export function navigateMailPopout(popup: Window, path: string): boolean {
  try {
    if (popup.closed) return false;
    popup.location.replace(absolutePopoutUrl(withPopoutWindowMode(path)));
    return true;
  } catch {
    return false;
  }
}

/** Open immediately when no async work is required before navigation. */
export function openMailPopout(
  path: string,
  target: string = newMailPopoutComposeTarget(),
): Window | null {
  if (typeof window === "undefined") return null;
  let popup: Window | null = null;
  try {
    popup = window.open(
      absolutePopoutUrl(withPopoutWindowMode(path)),
      target,
      MAIL_POPOUT_FEATURES,
    );
  } catch {
    return null;
  }
  if (!popup) return null;
  detachOpener(popup);
  return popup;
}

/** react-router navigation callback; type-only so this module stays DOM-only. */
export type PopoutCloseNavigate = {
  (to: string, options?: { replace?: boolean }): void;
  (delta: number): void;
};

/**
 * Unified close for both popout pages (decision Q3 A / F6). Name reuse is
 * still allowed here: `navigate` is passed in so the caller keeps its router.
 */
export const POPOUT_CLOSE_FALLBACK = "/workspace/mail";

/**
 * Close a mail popout. In window mode the tab closes when it can; a popout
 * that refuses to close, and every in-app popout, returns to the source page
 * instead of resetting to Mail. Only a page without history uses the fallback.
 */
export function closeMailPopout(
  navigate: PopoutCloseNavigate,
  options: { windowMode?: boolean; fallback?: string } = {},
): void {
  const fallback = options.fallback ?? POPOUT_CLOSE_FALLBACK;
  if (options.windowMode && typeof window !== "undefined") {
    let closed = false;
    try {
      window.close();
      closed = window.closed === true;
    } catch {
      closed = false;
    }
    if (closed) return;
  }
  const historyLength = typeof history !== "undefined" ? history.length : 0;
  if (historyLength > 1) {
    navigate(-1);
    return;
  }
  navigate(fallback, { replace: true });
}

type PopoutClickEvent = {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault: () => void;
};

/**
 * Left-click opens a sized popout window. The window is opened before
 * `preventDefault` so a blocked popup leaves the anchor working: the caller
 * receives "blocked" and can navigate the same tab (decision F5). Modifier
 * clicks pass through so the browser can still open a normal tab.
 */
export function tryOpenMailPopoutFromClick(
  event: PopoutClickEvent,
  path: string,
  target: string,
): "opened" | "blocked" | "passthrough" {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return "passthrough";
  }
  const popup = openMailPopout(path, target);
  if (!popup) return "blocked";
  event.preventDefault();
  return "opened";
}
