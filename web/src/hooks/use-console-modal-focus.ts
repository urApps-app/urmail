import { useEffect, useRef } from "react";

type Trigger = { element: HTMLElement; location: string };
let recent: Trigger | undefined;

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
      queueMicrotask(() => {
        if (
          trigger.location !== window.location.href ||
          document.activeElement !== document.body
        )
          return;
        const parent = trigger.element.closest(
          '[role="dialog"], [role="alertdialog"]',
        );
        if (
          [
            ...document.querySelectorAll(
              '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
            ),
          ].some(
            (dialog) => dialog !== parent && !dialog.contains(trigger.element),
          )
        )
          return;
        const target = trigger.element.isConnected
          ? trigger.element
          : trigger.element.id
            ? document.getElementById(trigger.element.id)
            : null;
        if (target && !target.matches(":disabled")) {
          target.focus({ preventScroll: true });
        } else {
          const heading =
            document.querySelector<HTMLElement>("main h1,main h2");
          if (heading) {
            if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
            heading.focus();
          }
        }
      });
    },
  };
}
