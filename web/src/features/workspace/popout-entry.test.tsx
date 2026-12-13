import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HomeHeader } from "./home/home-header";
import {
  mailComposeEntryPath,
  mailReadEntryPath,
  openMailComposeEntry,
  openMailComposeEntryFromAction,
  openMailReadEntry,
  type MailEntryClick,
} from "./popout-entry";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

const originalMatchMedia = window.matchMedia;

/** Desktop (>=768px) or a narrow phone viewport. */
function stubViewport(narrow: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: narrow,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function makePopup() {
  return {
    closed: false,
    opener: null as Window | null,
    location: { replace: vi.fn() },
    close: vi.fn(),
  } as unknown as Window;
}

function makeClick(overrides: Partial<MailEntryClick> = {}) {
  return {
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: vi.fn<() => void>(),
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalMatchMedia === undefined) {
    delete (window as { matchMedia?: unknown }).matchMedia;
  } else {
    window.matchMedia = originalMatchMedia;
  }
});

describe("mail entry paths", () => {
  it("keeps in-app hrefs free of the window marker", () => {
    expect(mailReadEntryPath("INBOX", 7)).toBe(
      "/workspace/popout/read?folder=INBOX&uid=7",
    );
    expect(mailComposeEntryPath({ to: "alice@acme.test" })).toBe(
      "/workspace/popout/compose?to=alice%40acme.test",
    );
  });
});

describe("openMailReadEntry", () => {
  it("opens a sized read window on desktop and keeps the anchor from navigating", () => {
    stubViewport(false);
    const popup = makePopup();
    const openSpy = vi.spyOn(window, "open").mockReturnValue(popup);
    const navigate = vi.fn();
    const event = makeClick();

    expect(openMailReadEntry(event, "INBOX", 7, navigate)).toBe("opened");
    expect(openSpy).toHaveBeenCalledTimes(1);
    const [url, target, features] = openSpy.mock.calls[0] ?? [];
    expect(String(url)).toContain("/workspace/popout/read?folder=INBOX&uid=7");
    expect(String(url)).toContain("window=1");
    expect(target).toBe("urmail-mail-popout-read");
    expect(String(features)).toContain("width=1024");
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("navigates in-app on a narrow viewport instead of opening a window", () => {
    stubViewport(true);
    const openSpy = vi.spyOn(window, "open");
    const navigate = vi.fn();
    const event = makeClick();

    expect(openMailReadEntry(event, "INBOX", 7, navigate)).toBe("inapp");
    expect(openSpy).not.toHaveBeenCalled();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(
      "/workspace/popout/read?folder=INBOX&uid=7",
    );
  });

  it("falls back to the same tab when the window was blocked (F5)", () => {
    stubViewport(false);
    vi.spyOn(window, "open").mockReturnValue(null);
    const navigate = vi.fn();
    const event = makeClick();

    expect(openMailReadEntry(event, "INBOX", 7, navigate)).toBe("blocked");
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(
      "/workspace/popout/read?folder=INBOX&uid=7",
    );
  });

  it("passes modifier and middle clicks through to the browser", () => {
    stubViewport(false);
    const openSpy = vi.spyOn(window, "open");
    const navigate = vi.fn();
    const event = makeClick({ ctrlKey: true });

    expect(openMailReadEntry(event, "INBOX", 7, navigate)).toBe("passthrough");
    expect(openSpy).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("treats an environment without matchMedia as desktop", () => {
    stubViewport(false);
    delete (window as { matchMedia?: unknown }).matchMedia;
    const popup = makePopup();
    const openSpy = vi.spyOn(window, "open").mockReturnValue(popup);

    expect(openMailReadEntry(makeClick(), "INBOX", 7, vi.fn())).toBe("opened");
    expect(openSpy).toHaveBeenCalledTimes(1);
  });
});

describe("openMailComposeEntry", () => {
  it("opens a unique compose window per click (N1)", () => {
    stubViewport(false);
    const popup = makePopup();
    const openSpy = vi.spyOn(window, "open").mockReturnValue(popup);
    const navigate = vi.fn();

    expect(
      openMailComposeEntry(makeClick(), { to: "alice@acme.test" }, navigate),
    ).toBe("opened");
    expect(
      openMailComposeEntry(makeClick(), { to: "bob@acme.test" }, navigate),
    ).toBe("opened");

    const targets = openSpy.mock.calls.map((call) => String(call[1]));
    expect(targets).toHaveLength(2);
    expect(targets[0]).not.toBe(targets[1]);
    targets.forEach((target) =>
      expect(target.startsWith("urmail-compose-")).toBe(true),
    );
    expect(String(openSpy.mock.calls[0]?.[0])).toContain("window=1");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("navigates to the in-app composer on a narrow viewport", () => {
    stubViewport(true);
    const openSpy = vi.spyOn(window, "open");
    const navigate = vi.fn();
    const event = makeClick();

    expect(
      openMailComposeEntry(event, { to: "alice@acme.test" }, navigate),
    ).toBe("inapp");
    expect(openSpy).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(
      "/workspace/popout/compose?to=alice%40acme.test",
    );
  });

  it("navigates to the in-app composer when the window was blocked", () => {
    stubViewport(false);
    vi.spyOn(window, "open").mockReturnValue(null);
    const navigate = vi.fn();

    expect(
      openMailComposeEntry(makeClick(), { to: "alice@acme.test" }, navigate),
    ).toBe("blocked");
    expect(navigate).toHaveBeenCalledWith(
      "/workspace/popout/compose?to=alice%40acme.test",
    );
  });
});

describe("openMailComposeEntryFromAction", () => {
  it("opens a window on desktop", () => {
    stubViewport(false);
    const openSpy = vi.spyOn(window, "open").mockReturnValue(makePopup());
    const navigate = vi.fn();

    expect(
      openMailComposeEntryFromAction({ to: "alice@acme.test" }, navigate),
    ).toBe("opened");
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("navigates in-app on narrow screens and when blocked", () => {
    stubViewport(true);
    const narrowNavigate = vi.fn();
    expect(
      openMailComposeEntryFromAction({ to: "a@acme.test" }, narrowNavigate),
    ).toBe("inapp");
    expect(narrowNavigate).toHaveBeenCalledWith(
      "/workspace/popout/compose?to=a%40acme.test",
    );

    stubViewport(false);
    vi.spyOn(window, "open").mockReturnValue(null);
    const blockedNavigate = vi.fn();
    expect(
      openMailComposeEntryFromAction({ to: "a@acme.test" }, blockedNavigate),
    ).toBe("blocked");
    expect(blockedNavigate).toHaveBeenCalledWith(
      "/workspace/popout/compose?to=a%40acme.test",
    );
  });
});

describe("HomeHeader mail entries", () => {
  function renderHeader() {
    return render(
      <MemoryRouter initialEntries={["/workspace"]}>
        <Routes>
          <Route
            path="/workspace"
            element={
              <HomeHeader
                eyebrow="Today"
                greeting="Hello"
                canNewTask
                canNewNote
                editing={false}
                onToggleEdit={() => {}}
              />
            }
          />
          <Route
            path="/workspace/popout/compose"
            element={<div>compose-route</div>}
          />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("opens a compose window on desktop and stays on the page", () => {
    stubViewport(false);
    vi.spyOn(window, "open").mockReturnValue(makePopup());
    renderHeader();

    fireEvent.click(screen.getByTestId("quick-action-compose"));

    expect(window.open).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(window.open).mock.calls[0]?.[0])).toContain(
      "window=1",
    );
    expect(screen.queryByText("compose-route")).toBeNull();
  });

  it("renders the in-app composer on a narrow viewport", () => {
    stubViewport(true);
    const openSpy = vi.spyOn(window, "open");
    renderHeader();

    fireEvent.click(screen.getByTestId("quick-action-compose"));

    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.getByText("compose-route")).toBeTruthy();
  });

  it("renders the in-app composer when the compose window is blocked", () => {
    stubViewport(false);
    vi.spyOn(window, "open").mockReturnValue(null);
    renderHeader();

    fireEvent.click(screen.getByTestId("quick-action-compose"));

    expect(screen.getByText("compose-route")).toBeTruthy();
  });

  it("closes the New menu on Escape and returns focus to its trigger (F10)", () => {
    stubViewport(false);
    renderHeader();

    const trigger = screen.getByTestId("quick-action-new");
    const menu = screen.getByRole("menu", { hidden: true });
    expect(menu.hasAttribute("hidden")).toBe(true);

    fireEvent.click(trigger);
    expect(menu.hasAttribute("hidden")).toBe(false);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(menu.hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    expect(menu.hasAttribute("hidden")).toBe(false);
    fireEvent.mouseDown(document.body);
    expect(menu.hasAttribute("hidden")).toBe(true);
  });
});
