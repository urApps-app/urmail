import { useContext, useLayoutEffect, useRef } from "react";
import {
  UNSAFE_NavigationContext,
  UNSAFE_LocationContext,
} from "react-router-dom";

// BrowserRouter does not expose a data-router blocker. Share one guard per
// navigator so multiple dirty sections cannot wrap or restore each other.
type Navigator = React.ContextType<
  typeof UNSAFE_NavigationContext
>["navigator"];
type Guard = { current: { message: string; pathname?: string } };
type Registry = { guards: Set<Guard>; dispose: () => void };
const registries = new WeakMap<Navigator, Registry>();

function install(navigator: Navigator): Registry {
  const guards = new Set<Guard>();
  const { push, replace } = navigator;
  let lastField: HTMLElement | null = null;
  const rememberField = () => {
    const field = document.activeElement;
    if (
      field instanceof HTMLInputElement ||
      field instanceof HTMLTextAreaElement ||
      field instanceof HTMLSelectElement ||
      (field instanceof HTMLElement && field.isContentEditable)
    )
      lastField = field;
  };
  rememberField();
  document.addEventListener("focusin", rememberField);
  const allow = (pathname?: string) => {
    for (const guard of guards) {
      if (pathname && pathname === guard.current.pathname) continue;
      if (window.confirm(guard.current.message)) return true;
      const field = lastField;
      if (field)
        requestAnimationFrame(() => {
          if (field.isConnected) field.focus({ preventScroll: true });
        });
      return false;
    }
    return true;
  };
  let index = window.history.state?.idx;
  let reverting = false;
  for (const key of ["push", "replace"] as const) {
    const original = navigator[key];
    navigator[key] = (...args) => {
      const [to, state] = args;
      const menu =
        typeof to === "object" &&
        to.pathname === window.location.pathname &&
        (to.search ?? "") === window.location.search &&
        (state as { workspaceMobileMenu?: string } | null)?.workspaceMobileMenu;
      if (
        !menu &&
        !allow(typeof to === "string" ? to.split(/[?#]/)[0] : to.pathname)
      )
        return;
      original.apply(navigator, args);
      index = window.history.state?.idx;
    };
  }
  const pop = (event: PopStateEvent) => {
    const next = event.state?.idx;
    if (typeof next !== "number" || typeof index !== "number") return;
    if (reverting && next === index) {
      reverting = false;
      event.stopImmediatePropagation();
      return;
    }
    if (next === index) return;
    if (allow(window.location.pathname)) {
      index = next;
      return;
    }
    event.stopImmediatePropagation();
    reverting = true;
    window.history.go(index - next);
  };
  const unload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
  };
  window.addEventListener("popstate", pop, true);
  window.addEventListener("beforeunload", unload);
  return {
    guards,
    dispose: () => {
      navigator.push = push;
      navigator.replace = replace;
      document.removeEventListener("focusin", rememberField);
      window.removeEventListener("popstate", pop, true);
      window.removeEventListener("beforeunload", unload);
      registries.delete(navigator);
    },
  };
}

export function useUnsavedChanges(
  dirty: boolean,
  message: string,
  options?: { allowSamePath?: boolean },
) {
  const context = useContext(UNSAFE_NavigationContext);
  const navigator = context?.navigator;
  const location = useContext(UNSAFE_LocationContext);
  const current = {
    message,
    pathname: options?.allowSamePath ? location?.location.pathname : undefined,
  };
  const guard = useRef(current);
  guard.current = current;
  useLayoutEffect(() => {
    if (!dirty || !navigator) return;
    const registry = registries.get(navigator) ?? install(navigator);
    registries.set(navigator, registry);
    registry.guards.add(guard);
    return () => {
      registry.guards.delete(guard);
      if (registry.guards.size === 0) registry.dispose();
    };
  }, [dirty, navigator]);
}
