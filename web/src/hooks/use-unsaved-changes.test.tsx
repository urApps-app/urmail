import { useState } from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { MemoryRouter, Link, useLocation } from "react-router-dom";
import { afterEach, it, expect, vi } from "vitest";
import { useUnsavedChanges } from "./use-unsaved-changes";

function Editor({ inPlace }: { inPlace: boolean }) {
  const [value, setValue] = useState("");
  const location = useLocation();
  useUnsavedChanges(value !== "", "discard?", { allowSamePath: inPlace });
  return (
    <>
      <input
        aria-label="draft"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <Link replace to="?tab=b">
        replace
      </Link>
      <Link to="/outside">leave</Link>
      <span>{location.pathname + location.search}</span>
    </>
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("keeps a cancelled draft, protects reload, and stops prompting after revert", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(
    <MemoryRouter initialEntries={["/settings?tab=a"]}>
      <Editor inPlace={false} />
    </MemoryRouter>,
  );
  const input = screen.getByLabelText("draft") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "private" } });
  fireEvent.click(screen.getByText("replace"));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(screen.getByText("/settings?tab=a")).toBeTruthy();
  expect(input.value).toBe("private");
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(false);
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.click(screen.getByText("replace"));
  expect(screen.getByText("/settings?tab=b")).toBeTruthy();
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(true);
});
it("allows an in-place tab but asks before leaving the object", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  render(
    <MemoryRouter initialEntries={["/settings?tab=a"]}>
      <Editor inPlace />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText("draft"), {
    target: { value: "changed" },
  });
  fireEvent.click(screen.getByText("replace"));
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("leave"));
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.getByText("/outside")).toBeTruthy();
});
