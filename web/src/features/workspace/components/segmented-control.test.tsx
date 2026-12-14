import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceSegmentedControl } from "./segmented-control";

const OPTIONS = [
  { value: "list", label: "List", badge: 4, testId: "seg-list" },
  { value: "board", label: "Board", testId: "seg-board" },
  { value: "calendar", label: "Calendar", disabled: true, testId: "seg-cal" },
] as const;

describe("WorkspaceSegmentedControl", () => {
  it("renders options with radiogroup semantics and invokes onValueChange on click", () => {
    const onValueChange = vi.fn();
    render(
      <WorkspaceSegmentedControl
        value="list"
        onValueChange={onValueChange}
        options={OPTIONS}
        ariaLabel="Task view"
        testId="task-view-seg"
      />,
    );

    const group = screen.getByRole("radiogroup", { name: "Task view" });
    expect(group).toBeTruthy();

    const listBtn = screen.getByRole("radio", { name: /List/ });
    const boardBtn = screen.getByRole("radio", { name: "Board" });
    const calBtn = screen.getByRole("radio", { name: "Calendar" });

    expect(listBtn.getAttribute("aria-checked")).toBe("true");
    expect(listBtn.getAttribute("tabindex")).toBe("0");
    expect(boardBtn.getAttribute("aria-checked")).toBe("false");
    expect(boardBtn.getAttribute("tabindex")).toBe("-1");
    expect(calBtn).toHaveProperty("disabled", true);
    expect(screen.getByText("4")).toBeTruthy();

    fireEvent.click(boardBtn);
    expect(onValueChange).toHaveBeenCalledWith("board");

    fireEvent.click(calBtn);
    expect(onValueChange).toHaveBeenCalledTimes(1);
  });

  it("supports keyboard navigation with ArrowRight/ArrowLeft/Home/End skipping disabled items", () => {
    const onValueChange = vi.fn();
    render(
      <WorkspaceSegmentedControl
        value="list"
        onValueChange={onValueChange}
        options={OPTIONS}
        role="tablist"
        ariaLabel="Views"
      />,
    );

    const listTab = screen.getByRole("tab", { name: /List/ });
    expect(listTab.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(listTab, { key: "ArrowRight" });
    expect(onValueChange).toHaveBeenLastCalledWith("board");

    const boardTab = screen.getByRole("tab", { name: "Board" });
    fireEvent.keyDown(boardTab, { key: "ArrowRight" });
    // Skips disabled "calendar" and wraps to "list" (value is still "list" in controlled mock, so no redundant call)
    expect(document.activeElement).toBe(listTab);

    fireEvent.keyDown(listTab, { key: "End" });
    expect(onValueChange).toHaveBeenLastCalledWith("board");
    expect(document.activeElement).toBe(boardTab);

    fireEvent.keyDown(boardTab, { key: "Home" });
    expect(document.activeElement).toBe(listTab);
  });

  it("positions the sliding indicator pill from the active button metrics", () => {
    const onValueChange = vi.fn();
    const { rerender } = render(
      <WorkspaceSegmentedControl
        value="list"
        onValueChange={onValueChange}
        options={OPTIONS}
        size="md"
      />,
    );

    const listBtn = screen.getByTestId("seg-list");
    const boardBtn = screen.getByTestId("seg-board");

    Object.defineProperty(listBtn, "offsetLeft", {
      value: 2,
      configurable: true,
    });
    Object.defineProperty(listBtn, "offsetWidth", {
      value: 64,
      configurable: true,
    });
    Object.defineProperty(boardBtn, "offsetLeft", {
      value: 68,
      configurable: true,
    });
    Object.defineProperty(boardBtn, "offsetWidth", {
      value: 72,
      configurable: true,
    });

    rerender(
      <WorkspaceSegmentedControl
        value="board"
        onValueChange={onValueChange}
        options={OPTIONS}
        size="md"
      />,
    );

    const indicator = screen.getByTestId("segmented-indicator");
    expect(indicator.style.transform).toBe("translateX(68px)");
    expect(indicator.style.width).toBe("72px");
  });
});
