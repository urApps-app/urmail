import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAIL_POPOUT_COMPOSE_TARGET,
  MAIL_POPOUT_FEATURES,
  MAIL_POPOUT_READ_TARGET,
  absolutePopoutUrl,
  navigateMailPopout,
  openMailPopout,
  openMailPopoutPlaceholder,
  tryOpenMailPopoutFromClick,
} from "./popout-window";

describe("mail popout window helper", () => {
  const originalOpen = window.open;

  afterEach(() => {
    window.open = originalOpen;
  });

  it("opens a sized popup placeholder synchronously", () => {
    const popup = {
      opener: {} as Window | null,
      location: { replace: vi.fn() },
      close: vi.fn(),
    };
    window.open = vi.fn(() => popup as unknown as Window);

    const opened = openMailPopoutPlaceholder();
    expect(opened).toBe(popup);
    expect(window.open).toHaveBeenCalledWith(
      "about:blank",
      MAIL_POPOUT_COMPOSE_TARGET,
      MAIL_POPOUT_FEATURES,
    );
    expect(popup.opener).toBeNull();
  });

  it("navigates the reserved popup with an absolute URL", () => {
    const replace = vi.fn();
    const popup = {
      opener: null,
      location: { replace },
      close: vi.fn(),
    } as unknown as Window;

    navigateMailPopout(
      popup,
      "/workspace/popout/compose?folder=Drafts&uid=3",
    );
    expect(replace).toHaveBeenCalledWith(
      absolutePopoutUrl("/workspace/popout/compose?folder=Drafts&uid=3"),
    );
  });

  it("opens the final path immediately when no async work is needed", () => {
    const popup = {
      opener: {} as Window | null,
      location: { replace: vi.fn() },
      close: vi.fn(),
    };
    window.open = vi.fn(() => popup as unknown as Window);

    openMailPopout("/workspace/popout/compose");
    expect(window.open).toHaveBeenCalledWith(
      absolutePopoutUrl("/workspace/popout/compose"),
      MAIL_POPOUT_COMPOSE_TARGET,
      MAIL_POPOUT_FEATURES,
    );
    expect(popup.opener).toBeNull();
  });

  it("consumes plain left-clicks for read popouts but passes modifier clicks", () => {
    const popup = {
      opener: {} as Window | null,
      location: { replace: vi.fn() },
      close: vi.fn(),
    };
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

    const modified = {
      ...plain,
      metaKey: true,
      preventDefault: vi.fn(),
    };
    expect(
      tryOpenMailPopoutFromClick(
        modified,
        "/workspace/popout/read?folder=INBOX&uid=1",
        MAIL_POPOUT_READ_TARGET,
      ),
    ).toBe("passthrough");
    expect(modified.preventDefault).not.toHaveBeenCalled();
  });
});
