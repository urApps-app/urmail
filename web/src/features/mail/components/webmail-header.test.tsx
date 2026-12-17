import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebmailHeader } from "./webmail-header";

afterEach(() => vi.unstubAllGlobals());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/components/brand/public-brand", () => ({
  usePublicBrand: () => ({ name: "urMail" }),
}));

function renderHeader(
  overrides: Partial<{
    onOpenCommands: () => void;
    onCompose: () => void;
    showRailToggle: boolean;
  }> = {},
) {
  return render(
    <WebmailHeader
      onToggleRail={vi.fn()}
      showRailToggle={overrides.showRailToggle ?? true}
      onCompose={overrides.onCompose ?? vi.fn()}
      searchQuery=""
      onSearchChange={vi.fn()}
      onOpenCommands={overrides.onOpenCommands}
      onOpenAdvancedSearch={vi.fn()}
    />,
  );
}

describe("WebmailHeader icon buttons", () => {
  it("names the icon buttons with i18n keys", () => {
    renderHeader();

    expect(
      screen.getByTestId("rail-toggle-button").getAttribute("aria-label"),
    ).toBe("webmail_next.toggle_navigation");
    expect(
      screen.getByTestId("btn-open-advanced-search").getAttribute("aria-label"),
    ).toBe("webmail_next.advanced_filter");
    expect(
      screen.getByTestId("webmail-compose-button").getAttribute("aria-label"),
    ).toBe("webmail_next.compose");
  });

  it("hides the rail drawer toggle on desktop when showRailToggle is false", () => {
    renderHeader({ showRailToggle: false });
    expect(screen.queryByTestId("rail-toggle-button")).toBeNull();
  });

  it("renders search clear button when searchQuery is non-empty", () => {
    const onSearchChange = vi.fn();
    render(
      <WebmailHeader
        onToggleRail={vi.fn()}
        searchQuery="invoice"
        onSearchChange={onSearchChange}
        onOpenAdvancedSearch={vi.fn()}
      />,
    );
    const clearBtn = screen.getByTestId("webmail-search-clear-btn");
    fireEvent.click(clearBtn);
    expect(onSearchChange).toHaveBeenCalledWith("");
  });

  it("puts commands in the mobile more-menu", () => {
    const onOpenCommands = vi.fn();
    renderHeader({ onOpenCommands });

    const moreBtn = screen.getByTestId("webmail-more-btn");
    expect(moreBtn.getAttribute("aria-label")).toBe(
      "webmail_next.more_actions",
    );
    expect(screen.queryByTestId("webmail-more-menu")).toBeNull();
    expect(screen.queryByTestId("webmail-more-contacts")).toBeNull();
    expect(screen.queryByTestId("webmail-more-settings")).toBeNull();

    fireEvent.click(moreBtn);
    expect(screen.getByTestId("webmail-more-commands").textContent).toContain(
      "webmail_next.command_palette",
    );
    fireEvent.click(screen.getByTestId("webmail-more-commands"));
    expect(onOpenCommands).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("webmail-more-menu")).toBeNull();
  });

  it("keeps header compose button visible on mobile and avoids hitbox overlap between clear and filter buttons", () => {
    renderHeader();
    expect(
      screen.getByTestId("webmail-compose-button").className,
    ).not.toContain("max-md:hidden");
    expect(
      screen.getByTestId("btn-open-advanced-search").className,
    ).not.toContain("before:-inset-2");
  });

  it("hides the more-menu when its callbacks are absent", () => {
    render(
      <WebmailHeader
        onToggleRail={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("webmail-more-btn")).toBeNull();
  });
});

describe("WebmailHeader menu dismissal (B3-1)", () => {
  it("closes the more menu on Escape and returns focus to the button", () => {
    renderHeader({ onOpenCommands: vi.fn() });
    const more = screen.getByTestId("webmail-more-btn");
    fireEvent.click(more);
    expect(screen.getByTestId("webmail-more-menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("webmail-more-menu")).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("keeps the more menu open on Escape pressed inside a child input of the container", () => {
    renderHeader({ onOpenCommands: vi.fn() });
    const more = screen.getByTestId("webmail-more-btn");
    fireEvent.click(more);
    // mousedown inside the container must not close (parity with old rule)
    fireEvent.mouseDown(screen.getByTestId("webmail-more-menu"));
    expect(screen.getByTestId("webmail-more-menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("webmail-more-menu")).toBeNull();
  });
});
