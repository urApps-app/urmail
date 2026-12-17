import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConsoleTabs } from "./console-tabs";
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: String }) }));
afterEach(cleanup);
it("roves focus independently of selection across visible tabs", () => {
  const change = vi.fn();
  render(
    <ConsoleTabs
      tabs={[
        { id: "a", label: "A" },
        { id: "b", label: "B", hidden: true },
        { id: "c", label: "C" },
      ]}
      value="a"
      onChange={change}
    />,
  );
  const [a, c] = screen.getAllByRole("tab");
  expect([a.tabIndex, c.tabIndex]).toEqual([0, -1]);
  fireEvent.keyDown(a, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(c);
  expect([a.tabIndex, c.tabIndex]).toEqual([-1, 0]);
  expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(c, { key: "Home" });
  expect(document.activeElement).toBe(a);
  fireEvent.keyDown(a, { key: "End" });
  fireEvent.click(c);
  expect(change).toHaveBeenCalledWith("c");
});
