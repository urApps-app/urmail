/**
 * Shared mail entry plumbing for workspace read/compose links (decision Q2 A).
 *
 * Desktop viewports open a real sized window; narrow screens keep the flow in
 * the current tab so the mobile back gesture still works. When the browser
 * blocks the popup the same tab navigates to the in-app route, which keeps the
 * workspace shell and `history.back()` (decision Q3 A). Links therefore always
 * carry the in-app path in `href` (no `window=1`); the helper only adds the
 * window marker to the URLs it hands to `window.open`.
 */
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { popoutComposePath, popoutReadPath } from "@/features/mail/popout-url";
import {
  MAIL_POPOUT_READ_TARGET,
  newMailPopoutComposeTarget,
  openMailPopout,
  shouldOpenPopout,
  tryOpenMailPopoutFromClick,
} from "@/features/mail/popout-window";

/** Locale keys for the blocked-popup fallback notices (F18 split). */
export const POPOUT_BLOCKED_READ_KEY = "webmail_next.popout_blocked_read";
export const POPOUT_BLOCKED_COMPOSE_KEY = "webmail_next.popout_blocked_compose";

/**
 * `opened`: a real window opened.
 * `inapp`: narrow screen; the click stayed in the current tab.
 * `blocked`: the popup was blocked; the same tab navigated as a fallback.
 * `passthrough`: modifier/middle click; the browser default wins.
 */
export type MailEntryResult = "opened" | "inapp" | "blocked" | "passthrough";

export type MailEntryNavigate = (to: string) => void;

/** Fields a composer entry may prefill (nothing sensitive ever enters the URL). */
export type MailComposeFields = Parameters<typeof popoutComposePath>[0];

/** Structural subset of a React mouse event, so pure helpers stay testable. */
export interface MailEntryClick {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault: () => void;
}

/**
 * jsdom (and legacy browsers) expose no `matchMedia`. Treat those as desktop
 * so a click keeps the "open a window" behavior; only a real narrow viewport
 * (matching the media query) stays in the tab.
 */
function prefersWindowPopout(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia !== "function") return true;
  return shouldOpenPopout();
}

function isPlainLeftClick(event: MailEntryClick): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/** In-app reading route (never carries `window=1`); used for hrefs/fallbacks. */
export function mailReadEntryPath(
  folder: string,
  uid: number,
  uidValidity?: number,
  sourceScope?: string,
): string {
  return popoutReadPath(folder, uid, { uidValidity, sourceScope });
}

/** In-app composer route (never carries `window=1`). */
export function mailComposeEntryPath(fields: MailComposeFields): string {
  return popoutComposePath(fields);
}

/**
 * Reading entry for an anchor click: a window on desktop, same-tab navigation
 * on narrow screens, same-tab fallback when the window was blocked.
 */
export function openMailReadEntry(
  event: MailEntryClick,
  folder: string,
  uid: number,
  navigate: MailEntryNavigate,
  uidValidity?: number,
  sourceScope?: string,
): MailEntryResult {
  if (!isPlainLeftClick(event)) return "passthrough";
  const path = mailReadEntryPath(folder, uid, uidValidity, sourceScope);
  if (!prefersWindowPopout()) {
    event.preventDefault();
    navigate(path);
    return "inapp";
  }
  // The window opens before `preventDefault`, so a blocked popup leaves the
  // anchor usable and we can take over with an in-app navigation (F5).
  const result = tryOpenMailPopoutFromClick(
    event,
    path,
    MAIL_POPOUT_READ_TARGET,
  );
  if (result === "opened") return "opened";
  if (result === "blocked") {
    event.preventDefault();
    navigate(path);
    return "blocked";
  }
  return "passthrough";
}

/**
 * Composer entry for an anchor click. Every call reserves a unique window so a
 * second letter never replaces one that is still being written (N1).
 */
export function openMailComposeEntry(
  event: MailEntryClick,
  fields: MailComposeFields,
  navigate: MailEntryNavigate,
): MailEntryResult {
  if (!isPlainLeftClick(event)) return "passthrough";
  const path = mailComposeEntryPath(fields);
  if (!prefersWindowPopout()) {
    event.preventDefault();
    navigate(path);
    return "inapp";
  }
  const result = tryOpenMailPopoutFromClick(
    event,
    path,
    newMailPopoutComposeTarget(),
  );
  if (result === "opened") return "opened";
  if (result === "blocked") {
    event.preventDefault();
    navigate(path);
    return "blocked";
  }
  return "passthrough";
}

/**
 * Composer entry without a click event (callbacks that only receive addresses,
 * e.g. the contacts pane). The caller must invoke it synchronously inside the
 * originating click handler so the browser still counts it as user activation.
 */
export function openMailComposeEntryFromAction(
  fields: MailComposeFields,
  navigate: MailEntryNavigate,
): MailEntryResult {
  const path = mailComposeEntryPath(fields);
  if (!prefersWindowPopout()) {
    navigate(path);
    return "inapp";
  }
  if (!openMailPopout(path, newMailPopoutComposeTarget())) {
    navigate(path);
    return "blocked";
  }
  return "opened";
}

/** Bound entry helpers for components; keeps `useNavigate` out of call sites. */
export function useMailEntry() {
  const navigate = useNavigate();
  return useMemo(
    () => ({
      openRead: (
        event: MailEntryClick,
        folder: string,
        uid: number,
        uidValidity?: number,
        sourceScope?: string,
      ) =>
        openMailReadEntry(
          event,
          folder,
          uid,
          navigate,
          uidValidity,
          sourceScope,
        ),
      openCompose: (event: MailEntryClick, fields: MailComposeFields = {}) =>
        openMailComposeEntry(event, fields, navigate),
      composeTo: (fields: MailComposeFields) =>
        openMailComposeEntryFromAction(fields, navigate),
    }),
    [navigate],
  );
}
