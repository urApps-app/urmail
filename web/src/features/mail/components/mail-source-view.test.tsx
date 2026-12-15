import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MailSourceView } from "./mail-source-view";
import { sourceFolderKey, type SourceAccount } from "../mail-sources";

const mocks = vi.hoisted(() => ({
  mergeMailFeeds: vi.fn(),
  sourceCall: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { language: "en" },
  }),
}));

vi.mock("../mail-sources", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mail-sources")>();
  return {
    ...actual,
    mergeMailFeeds: (...args: unknown[]) => mocks.mergeMailFeeds(...args),
    sourceCall: (...args: unknown[]) => mocks.sourceCall(...args),
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const account: SourceAccount = {
  source: { plugin_id: "external-mail", id: "imap", name: "External" },
  id: "acc-1",
  email: "ext@example.test",
  displayName: "External Account",
};

describe("MailSourceView Vellum Editorial parity", () => {
  it("renders vellum canvas, elevated message card, collapsible header, sandboxed html frame, and reply pills", async () => {
    mocks.mergeMailFeeds.mockResolvedValue({
      messages: [
        {
          id: "msg-1",
          account,
          folder: "INBOX",
          subject: "External Quarterly Note",
          from: [{ name: "Alex Mercer", email: "alex@partner.test" }],
          to: [{ name: "External User", email: "ext@example.test" }],
          date: "2026-12-10T09:15:00Z",
          read: false,
          starred: true,
          snippet: "Please review the attached quarterly schedule.",
          has_attachments: true,
        },
      ],
      next: undefined,
    });
    mocks.sourceCall.mockResolvedValue({
      message: {
        provider_native_id: "msg-1",
        subject: "External Quarterly Note",
        from: [{ name: "Alex Mercer", email: "alex@partner.test" }],
        to: [{ name: "External User", email: "ext@example.test" }],
        reply_to: [{ name: "Replies", email: "replies@partner.test" }],
        read: false,
        starred: true,
        html_body: "<p>Quarterly HTML content</p>",
        text_body: "Quarterly plain text",
      },
    });

    const onComposeExternal = vi.fn();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <MailSourceView
          accounts={[account]}
          activeFolder={sourceFolderKey(account, "INBOX")}
          mailbox="me@company.test"
          q=""
          onOpenFolders={vi.fn()}
          onComposeExternal={onComposeExternal}
        />
      </QueryClientProvider>,
    );

    const row = await screen.findByTestId("source-message-row-msg-1");
    expect(row).toBeTruthy();
    expect(screen.getByTestId("source-star-msg-1").className).toContain(
      "ws-mail-pin-active",
    );

    fireEvent.click(row);

    const readingPane = screen.getByTestId("mail-source-reading-pane");
    expect(readingPane.className).toContain("ws-mail-canvas");
    expect(screen.getByTestId("mail-source-message-card").className).toContain(
      "ws-mail-card",
    );

    const bucket = await screen.findByTestId("source-mail-body-bucket");
    expect(bucket.className).toContain("bg-white");
    const frame = await screen.findByTestId("source-message-html-frame");
    expect(frame.getAttribute("sandbox")).toBe("");

    const detailsPanel = screen.getByTestId("source-header-details-panel");
    expect(detailsPanel.getAttribute("data-open")).toBe("false");
    fireEvent.click(screen.getByTestId("source-header-details-toggle"));
    expect(detailsPanel.getAttribute("data-open")).toBe("true");
    await waitFor(() => {
      expect(detailsPanel.textContent).toContain("replies@partner.test");
    });

    const replyBtn = screen.getByTestId("source-reply-button");
    expect(replyBtn.className).toContain("ws-mail-reply-pill");
    fireEvent.click(replyBtn);
    expect(onComposeExternal).toHaveBeenCalledWith(
      expect.objectContaining({
        account,
        to: ["replies@partner.test"],
        subject: "Re: External Quarterly Note",
      }),
    );
  });
});
