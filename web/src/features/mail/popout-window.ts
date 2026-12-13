/** Open mail popouts as real browser windows, preserving user activation across draft saves. */

/** Named targets reuse one window per kind instead of stacking tabs. */
export const MAIL_POPOUT_COMPOSE_TARGET = "urmail-mail-popout-compose";
export const MAIL_POPOUT_READ_TARGET = "urmail-mail-popout-read";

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

function detachOpener(popup: Window): void {
  try {
    popup.opener = null;
  } catch {
    // Cross-origin or browser policy — ignore.
  }
}

/** Synchronously reserve a popout window while the click gesture is still active. */
export function openMailPopoutPlaceholder(
  target = MAIL_POPOUT_COMPOSE_TARGET,
): Window | null {
  if (typeof window === "undefined") return null;
  const popup = window.open("about:blank", target, MAIL_POPOUT_FEATURES);
  if (!popup) return null;
  detachOpener(popup);
  return popup;
}

/** Navigate a reserved popout to the final SPA path. */
export function navigateMailPopout(popup: Window, path: string): void {
  popup.location.replace(absolutePopoutUrl(path));
}

/** Open immediately when no async work is required before navigation. */
export function openMailPopout(
  path: string,
  target = MAIL_POPOUT_COMPOSE_TARGET,
): Window | null {
  if (typeof window === "undefined") return null;
  const popup = window.open(
    absolutePopoutUrl(path),
    target,
    MAIL_POPOUT_FEATURES,
  );
  if (!popup) return null;
  detachOpener(popup);
  return popup;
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
 * Left-click opens a sized popout window. Modifier clicks pass through so the
 * browser can still open a normal tab from the anchor href.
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
  event.preventDefault();
  return openMailPopout(path, target) ? "opened" : "blocked";
}
