import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAIL_POPOUT_COMPOSE_TARGET_PREFIX,
  MAIL_POPOUT_FEATURES,
  MAIL_POPOUT_READ_TARGET,
  absolutePopoutUrl,
  closeMailPopout,
  navigateMailPopout,
  newMailPopoutComposeTarget,
  openMailPopout,
  openMailPopoutPlaceholder,
  shouldOpenPopout,
  tryOpenMailPopoutFromClick,
} from "./popout-window";

function fakePopup(options: { closed?: boolean } = {}) {
  return {
    opener: {} as Window | null,
    closed: options.closed ?? false,
    location: { replace: vi.fn() },
    document: { open: vi.fn(), write: vi.fn(), close: vi.fn() },
    close: vi.fn(),
  };
}

describe("mail popout window helper", () => {
  const originalOpen = window.open;

  afterEach(() => {
    window.open = originalOpen;
    vi.restoreAllMocks();
  });

  it("gives every compose window a unique target (Q1 A / N1)", () => {
    const first = newMailPopoutComposeTarget();
    const second = newMailPopoutComposeTarget();
    expect(first.startsWith(MAIL_POPOUT_COMPOSE_TARGET_PREFIX)).toBe(true);
    expect(second.startsWith(MAIL_POPOUT_COMPOSE_TARGET_PREFIX)).toBe(true);
    expect(first).not.toBe(second);
  });

  it("opens a sized popup placeholder with a loading page (F17)", () => {
    const popup = fakePopup();
    window.open = vi.fn(() => popup as unknown as Window);

    const target = newMailPopoutComposeTarget();
    const opened = openMailPopoutPlaceholder(target, "Opening…");
    expect(opened).toBe(popup);
    expect(window.open).toHaveBeenCalledWith(
      "about:blank",
      target,
      MAIL_POPOUT_FEATURES,
    );
    expect(popup.opener).toBeNull();
    // A blank popup must never show an empty white document.
    expect(popup.document.open).toHaveBeenCalled();
    expect(String(popup.document.write.mock.calls[0]?.[0])).toContain(
      "Opening…",
    );
    expect(popup.document.close).toHaveBeenCalled();
  });

  it("navigates the reserved popup with an absolute URL in window mode", () => {
    const popup = fakePopup();

    expect(
      navigateMailPopout(
        popup as unknown as Window,
        "/workspace/popout/compose?folder=Drafts&uid=3",
      ),
    ).toBe(true);
    expect(popup.location.replace).toHaveBeenCalledWith(
      absolutePopoutUrl(
        "/workspace/popout/compose?folder=Drafts&uid=3&window=1",
      ),
    );
  });

  it("reports a closed window instead of navigating it (F17)", () => {
    const popup = fakePopup({ closed: true });
    expect(
      navigateMailPopout(
        popup as unknown as Window,
        "/workspace/popout/compose",
      ),
    ).toBe(false);
    expect(popup.location.replace).not.toHaveBeenCalled();
  });

  it("returns false when the popup navigation throws", () => {
    const popup = fakePopup();
    popup.location.replace.mockImplementation(() => {
      throw new Error("cross-origin");
    });
    expect(
      navigateMailPopout(
        popup as unknown as Window,
        "/workspace/popout/compose",
      ),
    ).toBe(false);
  });

  it("opens the final path immediately in window mode when no async work is needed", () => {
    const popup = fakePopup();
    window.open = vi.fn(() => popup as unknown as Window);

    const target = newMailPopoutComposeTarget();
    openMailPopout("/workspace/popout/compose", target);
    expect(window.open).toHaveBeenCalledWith(
      absolutePopoutUrl("/workspace/popout/compose?window=1"),
      target,
      MAIL_POPOUT_FEATURES,
    );
    expect(popup.opener).toBeNull();
  });

  it("opens before preventDefault so a blocked popup can fall back (F5)", () => {
    const popup = fakePopup();
    window.open = vi.fn(() => popup as unknown as Window);

    const plain = {
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: vi.fn(),
    };
    expect(
      tryOpenMailPopoutFromClick(
        plain,
        "/workspace/popout/read?folder=INBOX&uid=1",
        MAIL_POPOUT_READ_TARGET,
      ),
    ).toBe("opened");
    expect(plain.preventDefault).toHaveBeenCalled();

    window.open = vi.fn(() => null);
    const blocked = { ...plain, preventDefault: vi.fn() };
    expect(
      tryOpenMailPopoutFromClick(
        blocked,
        "/workspace/popout/read?folder=INBOX&uid=1",
        MAIL_POPOUT_READ_TARGET,
      ),
    ).toBe("blocked");
    // The anchor stays usable, so the caller can navigate the same tab.
    expect(blocked.preventDefault).not.toHaveBeenCalled();

    window.open = vi.fn(() => popup as unknown as Window);
    const modified = { ...plain, metaKey: true, preventDefault: vi.fn() };
    expect(
      tryOpenMailPopoutFromClick(
        modified,
        "/workspace/popout/read?folder=INBOX&uid=1",
        MAIL_POPOUT_READ_TARGET,
      ),
    ).toBe("passthrough");
    expect(modified.preventDefault).not.toHaveBeenCalled();
  });

  it("closes the window in window mode without navigating (Q3 A)", () => {
    const navigate = vi.fn();
    const originalClose = window.close;
    const closedDescriptor = Object.getOwnPropertyDescriptor(window, "closed");
    try {
      window.close = vi.fn();
      Object.defineProperty(window, "closed", {
        configurable: true,
        get: () => true,
      });
      closeMailPopout(navigate, { windowMode: true });
      expect(window.close).toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      window.close = originalClose;
      if (closedDescriptor) {
        Object.defineProperty(window, "closed", closedDescriptor);
      } else {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        delete (window as any).closed;
      }
    }
  });

  it("returns to the source page when the window cannot close (Q3 A)", () => {
    const navigate = vi.fn();
    const originalClose = window.close;
    const closedDescriptor = Object.getOwnPropertyDescriptor(window, "closed");
    try {
      window.close = vi.fn();
      Object.defineProperty(window, "closed", {
        configurable: true,
        get: () => false,
      });
      closeMailPopout(navigate, { windowMode: true });
      // jsdom starts with a single history entry → replace, not history.back().
      expect(navigate).toHaveBeenCalledWith("/workspace/mail", {
        replace: true,
      });
    } finally {
      window.close = originalClose;
      if (closedDescriptor) {
        Object.defineProperty(window, "closed", closedDescriptor);
      } else {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        delete (window as any).closed;
      }
    }
  });

  it("pops history in an in-app popout when there is somewhere to go", () => {
    const navigate = vi.fn();
    const historyDescriptor = Object.getOwnPropertyDescriptor(
      window,
      "history",
    );
    try {
      Object.defineProperty(window, "history", {
        configurable: true,
        get: () => ({ length: 3 }),
      });
      closeMailPopout(navigate);
      expect(navigate).toHaveBeenCalledWith(-1);
    } finally {
      if (historyDescriptor) {
        Object.defineProperty(window, "history", historyDescriptor);
      } else {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        delete (window as any).history;
      }
    }
  });

  it("only opens windows on desktop viewports (Q2 A)", () => {
    const originalMatchMedia = window.matchMedia;
    try {
      window.matchMedia = vi.fn(() => ({ matches: false })) as never;
      expect(shouldOpenPopout()).toBe(true);
      window.matchMedia = vi.fn(() => ({ matches: true })) as never;
      expect(shouldOpenPopout()).toBe(false);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
