import { useEffect, useRef } from "react";

type Trigger = { element: HTMLElement; location: string };
let recent: Trigger | undefined;
let stopWatching: (() => void) | undefined;

// The list can refresh after the closing animation. Watch only while focus
// belongs to the restored action, never across a new interaction or route.
function restoreTrigger(trigger: Trigger) {
  if (
    trigger.location !== window.location.href ||
    document.activeElement !== document.body
  )
    return;
  const { element } = trigger;
  const parent = element.closest('[role="dialog"], [role="alertdialog"]');
  if (
    [
      ...document.querySelectorAll(
        '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
      ),
    ].some((dialog) => dialog !== parent && !dialog.contains(element))
  )
    return;

  const key = element.dataset.consoleFocus;
  const target = element.isConnected
    ? element
    : key
      ? [
          ...document.querySelectorAll<HTMLElement>(
            "main [data-console-focus]",
          ),
        ].find((el) => el.dataset.consoleFocus === key)
      : element.id
        ? document.getElementById(element.id)
        : null;
  if (!target || target.matches(":disabled")) {
    const heading = document.querySelector<HTMLElement>("main h1,main h2");
    if (heading) {
      if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
      heading.focus();
    }
    return;
  }

  target.focus({ preventScroll: true });
  const main = target.closest("main");
  if (!main || document.activeElement !== target) return;
  stopWatching?.();
  const observer = new MutationObserver(() => {
    if (target.isConnected) return;
    stop();
    restoreTrigger({ element: target, location: trigger.location });
  });
  function stop() {
    observer.disconnect();
    document.removeEventListener("focusin", stop, true);
    document.removeEventListener("pointerdown", stop, true);
    stopWatching = undefined;
  }
  stopWatching = stop;
  document.addEventListener("focusin", stop, true);
  document.addEventListener("pointerdown", stop, true);
  observer.observe(main, { childList: true, subtree: true });
}

// WebKit does not focus pointer-activated buttons. Capture the actual opener,
// including the persistent owner of a transient menu item.
export function useConsoleTriggers() {
  useEffect(() => {
    const capture = (event: Event) => {
      if (event instanceof KeyboardEvent && !["Enter", " "].includes(event.key))
        return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const owner = target
        .closest('[role="menu"]')
        ?.getAttribute("aria-labelledby");
      const element = owner
        ? document.getElementById(owner)
        : target.closest<HTMLElement>('button, a[href], [role="button"]');
      const trigger = element
        ? { element, location: window.location.href }
        : undefined;
      recent = trigger;
      requestAnimationFrame(() => {
        if (recent === trigger) recent = undefined;
      });
    };
    const events = ["click", "keydown", "pointerdown"];
    events.forEach((name) => document.addEventListener(name, capture, true));
    return () => {
      stopWatching?.();
      recent = undefined;
      events.forEach((name) =>
        document.removeEventListener(name, capture, true),
      );
    };
  }, []);
}

// Controlled console modals may have no Radix Trigger. Let explicit handlers
// and native triggers win, then repair focus only if it fell back to body.
export function useConsoleModalFocus(props: {
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const opener = useRef<Trigger | undefined>(undefined);
  return {
    onOpenAutoFocus(event: Event) {
      if (/^\/console(?:\/|$)/.test(window.location.pathname)) {
        const el = document.activeElement;
        const fallback =
          el instanceof HTMLElement && el !== document.body
            ? { element: el, location: window.location.href }
            : undefined;
        opener.current = recent ?? fallback;
      }
      props.onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus(event: Event) {
      props.onCloseAutoFocus?.(event);
      const trigger = opener.current;
      if (event.defaultPrevented || !trigger) return;
      queueMicrotask(() => restoreTrigger(trigger));
    },
  };
}
