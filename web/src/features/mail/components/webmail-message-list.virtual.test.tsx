import {
  act,
  render,
  screen,
  fireEvent,
  cleanup,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebmailMessageList } from "./webmail-message-list";
import type { MessageSummary } from "@/features/mailbox/mailbox-api";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: { to?: number; total?: number }) =>
      vars ? `${key}:${vars.to}/${vars.total}` : key,
  }),
}));

afterEach(() => {
  cleanup();
});

function messages(count: number): MessageSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    uid: index + 1,
    subject: `Subject ${index + 1}`,
    from: [{ name: "Ann", email: "ann@example.test" }],
    date: "2026-11-06T10:00:00Z",
    flags: ["\\Seen"],
    size: 100,
  }));
}

describe("WebmailMessageList virtual window", () => {
  it("keeps a 1000-message list under 100 row nodes and labels the loaded range", () => {
    render(
      <WebmailMessageList
        folderName="Inbox"
        messages={messages(1000)}
        activeUid={null}
        onSelectMessage={vi.fn()}
        density="compact"
        sort="date"
        order="desc"
        onSortChange={vi.fn()}
        totalCount={1000}
        viewportHeight={480}
      />,
    );
    const rows = document.querySelectorAll("[data-testid^='mail-row-']");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(100);
    expect(screen.getByTestId("loaded-range").textContent).toContain(
      "webmail_next.loaded_range:1000/1000",
    );
  });

  it("asks for the next page when the scroller is within 240px of the end", () => {
    const onNearEnd = vi.fn();
    render(
      <WebmailMessageList
        folderName="Inbox"
        messages={messages(80)}
        activeUid={null}
        onSelectMessage={vi.fn()}
        density="compact"
        sort="date"
        order="desc"
        onSortChange={vi.fn()}
        viewportHeight={480}
        onNearEnd={onNearEnd}
      />,
    );
    const scroller = screen.getByTestId("message-rows-container");
    Object.defineProperty(scroller, "clientHeight", {
      configurable: true,
      value: 480,
    });
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      value: 3200,
    });
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      value: 2500,
    });
    fireEvent.scroll(scroller);
    expect(onNearEnd).toHaveBeenCalled();
  });

  it("renders one skeleton row while the next page loads", () => {
    render(
      <WebmailMessageList
        folderName="Inbox"
        messages={messages(2)}
        activeUid={null}
        onSelectMessage={vi.fn()}
        density="compact"
        sort="date"
        order="desc"
        onSortChange={vi.fn()}
        isLoadingMore
      />,
    );
    expect(screen.getByTestId("list-page-skeleton")).toBeTruthy();
  });
});

describe("Inbox reading and arrival transitions", () => {
  const props = {
    folderName: "Inbox",
    isInbox: true,
    activeFolderEnc: "INBOX",
    uidValidity: 7,
    activeUid: null,
    density: "comfortable",
    sort: "date",
    order: "desc",
    onSelectMessage: vi.fn(),
    onSortChange: vi.fn(),
    viewportHeight: 2000,
  } as const;
  function inbox(n: number, top = 1000) {
    return messages(50).map((m, i) => ({
      ...m,
      uid: top - i,
      flags: i < n ? [] : ["\\Seen"],
    }));
  }
  function start(id: string) {
    const el = screen
      .getByTestId(id)
      .closest<HTMLElement>('[style*="translateY"]');
    return Number(el?.style.transform.match(/[\d.]+/)?.[0]);
  }
  it.each([
    ["comfortable", 94],
    ["compact", 58],
    ["list_only", 34],
  ] as const)(
    "keeps the current message in place then regroups (%s)",
    (density, h) => {
      const base = { ...props, density };
      const { rerender } = render(
        <WebmailMessageList {...base} activeUid={989} messages={inbox(12)} />,
      );
      rerender(
        <WebmailMessageList {...base} activeUid={989} messages={inbox(11)} />,
      );
      expect(start("mail-row-989")).toBe(34 + h * 11);
      expect(start("triage-section-read")).toBe(34 + h * 12);
      expect(screen.getByTestId("triage-section-unread").textContent).toContain(
        "11",
      );
      rerender(<WebmailMessageList {...base} messages={inbox(11)} />);
      expect(start("triage-section-read")).toBe(34 + h * 11);
      expect(start("mail-row-989")).toBe(68 + h * 11);
      expect(start("mail-row-988")).toBe(68 + h * 12);
    },
  );
  it("keeps the anchor and exposes one notice across repeated full-page replacements", async () => {
    const arrivals = {
      paged: false,
      hold: vi.fn(),
      check: vi.fn(),
      refresh: vi.fn().mockResolvedValue(true),
    };
    const { rerender } = render(
      <WebmailMessageList
        {...props}
        arrivals={arrivals}
        messages={inbox(11)}
      />,
    );
    const scroller = screen.getByTestId("message-rows-container");
    fireEvent.scroll(scroller, { target: { scrollTop: 491 } });
    for (const n of [1, 2, 2]) {
      rerender(
        <WebmailMessageList
          {...props}
          arrivals={arrivals}
          messages={inbox(11 + n, 1000 + n)}
        />,
      );
      expect(scroller.scrollTop).toBe(491 + 94 * n);
    }
    expect(start("mail-row-990")).toBe(1162);
    expect(start("triage-section-read")).toBe(1256);
    expect(start("mail-row-989")).toBe(1290);
    const button = screen.getByTestId("new-mail-notice");
    await act(async () => fireEvent.click(button));
    expect(scroller.scrollTop).toBe(0);
    expect(screen.queryByTestId("new-mail-notice")).toBeNull();
  });
  it("keeps the explicit return to top when refreshed rows commit after the notice click", async () => {
    vi.useFakeTimers();
    try {
      const arrivals = {
        next: 1001,
        paged: false,
        hold: vi.fn(),
        check: vi.fn().mockResolvedValue({ count: 2, uid_next: 1003 }),
        refresh: vi.fn().mockResolvedValue(true),
      };
      const list = (next: number) => (
        <WebmailMessageList
          {...props}
          activeUid={1000}
          arrivals={{ ...arrivals, next }}
          messages={inbox(next - 1001, next - 1)}
        />
      );
      const { rerender } = render(list(1001));
      const scroller = screen.getByTestId("message-rows-container");
      await act(async () => vi.advanceTimersByTimeAsync(30010));
      await act(async () =>
        fireEvent.click(screen.getByTestId("new-mail-notice")),
      );
      rerender(list(1003));
      expect(scroller.scrollTop).toBe(0);
      expect(props.onSelectMessage).not.toHaveBeenCalled();
      // An unsolicited replacement must still preserve the visible row.
      rerender(list(1004));
      expect(scroller.scrollTop).toBe(94);
    } finally {
      vi.useRealTimers();
    }
  });
  it("counts new messages in the same conversation without changing the active UID", async () => {
    vi.useFakeTimers();
    try {
      const arrivals = {
        next: 1001,
        paged: true,
        hold: vi.fn(),
        check: vi.fn().mockResolvedValue({ count: 2, uid_next: 1004 }),
        refresh: vi.fn().mockResolvedValue(false),
      };
      render(
        <WebmailMessageList
          {...props}
          activeUid={1000}
          arrivals={arrivals}
          messages={inbox(11)}
        />,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30010);
      });
      expect(arrivals.check).toHaveBeenCalledWith(1001, expect.anything());
      await act(async () =>
        fireEvent.click(screen.getByTestId("new-mail-notice")),
      );
      expect(screen.getByTestId("new-mail-notice")).toBeTruthy();
      expect(props.onSelectMessage).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
