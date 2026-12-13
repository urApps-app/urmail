import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/**
 * Shared dismissal for lightweight menus/popovers (F10).
 *
 * Closes on outside `mousedown` and on Escape, returning focus to the
 * trigger so keyboard users are not dropped at `document.body`. Listens with
 * capture on `window`, matching the row/folder context-menu convention used
 * by the mail workspace.
 *
 * Generalized from `features/mail/hooks/use-dismissable.ts`: the close
 * callback is read through a ref, so callers may pass an inline arrow
 * without re-subscribing the window listeners on every render.
 */
export function useDismissable(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  triggerRef?: RefObject<HTMLElement | null>,
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        onCloseRef.current();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      onCloseRef.current();
      // Return focus to the trigger. If the trigger is display:none
      // (e.g. a desktop-only menu on mobile) focus() is a silent no-op and
      // the browser drops focus on <body>; after the close re-render,
      // re-focus only when the trigger is actually visible.
      const trigger = triggerRef?.current;
      trigger?.focus();
      requestAnimationFrame(() => {
        if (
          (document.activeElement === null ||
            document.activeElement === document.body) &&
          triggerRef?.current &&
          triggerRef.current.offsetParent !== null
        ) {
          triggerRef.current.focus();
        }
      });
    };
    window.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, containerRef, triggerRef]);
}
