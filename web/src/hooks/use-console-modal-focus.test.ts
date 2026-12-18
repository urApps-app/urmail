import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  useConsoleModalFocus,
  useConsoleTriggers,
} from "./use-console-modal-focus";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
});

async function closeDialog(replace = false) {
  history.replaceState(null, "", "/console/mailboxes");
  document.body.innerHTML =
    '<main><h1>Accounts</h1><button data-console-focus="actions-2">Actions</button><button>Other</button></main>';
  const { result } = renderHook(() => {
    useConsoleTriggers();
    return useConsoleModalFocus({});
  });
  const original = document.querySelector("button")!;
  original.focus();
  result.current.onOpenAutoFocus(new Event("open"));
  original.blur();
  if (replace) original.replaceWith(original.cloneNode(true));
  result.current.onCloseAutoFocus(new Event("close"));
  await Promise.resolve();
  return document.querySelector("button")!;
}

it("returns to the remounted action and follows a delayed deletion to the heading", async () => {
  const action = await closeDialog(true);
  expect(document.activeElement).toBe(action);
  action.remove();
  await Promise.resolve();
  expect(document.activeElement).toBe(document.querySelector("h1"));
});

it.each(["navigation", "focus", "modal"])(
  "does not steal focus after %s",
  async (change) => {
    const action = await closeDialog();
    expect(document.activeElement).toBe(action);
    const other = document.querySelectorAll("button")[1];
    if (change === "focus") other.focus();
    if (change === "navigation") history.pushState(null, "", "/console/other");
    if (change === "modal")
      document.body.insertAdjacentHTML(
        "beforeend",
        '<div role="dialog" data-state="open"></div>',
      );
    action.remove();
    await Promise.resolve();
    expect(document.activeElement).toBe(
      change === "focus" ? other : document.body,
    );
  },
);
