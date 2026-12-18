import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebmailInlineReply } from "./webmail-inline-reply";

const mocks = vi.hoisted(() => ({
  saveDraft: vi.fn(),
  sendMail: vi.fn(),
  lookup: vi.fn(),
  schedule: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("./webmail-editor-tiptap", () => ({
  WebmailEditorTiptap: ({
    onChange,
  }: {
    onChange?: (html: string, text: string) => void;
  }) => (
    <textarea
      data-testid="mock-editor"
      onChange={(e) => onChange?.(`<p>${e.target.value}</p>`, e.target.value)}
    />
  ),
}));

vi.mock("@/features/mailbox/mailbox-api", async (original) => ({
  ...(await original<typeof import("@/features/mailbox/mailbox-api")>()),
  hasMailboxSession: () => true,
  mailboxRequest: mocks.lookup,
  scheduleSend: mocks.schedule,
  listMailboxIdentities: async () => [],
  listMailboxSnippets: async () => [],
  getMailboxSettings: async () => ({}),
  saveDraft: (...args: unknown[]) => mocks.saveDraft(...args),
  sendMail: (...args: unknown[]) => mocks.sendMail(...args),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("pop-out window flushes the draft and omits the body from the URL", async () => {
  mocks.saveDraft.mockResolvedValue({
    saved: true,
    uid: 8,
    uid_validity: 3,
    name_enc: "Drafts",
    folder: "Drafts",
  });
  const navigated: string[] = [];
  const onDiscard = vi.fn();
  const originalOpen = window.open;
  window.open = vi.fn(() => {
    return {
      closed: false,
      opener: {},
      location: {
        replace: (url: string) => {
          navigated.push(String(url));
        },
      },
      close: vi.fn(),
    } as unknown as Window;
  });
  render(
    <WebmailInlineReply
      initialTo={["alice@example.test"]}
      initialSubject="Re: Hello"
      initialText="Draft body"
      undoDelaySeconds={0}
      onSent={vi.fn()}
      onDiscard={onDiscard}
      onPopOutDock={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByTitle("webmail_next.popout_window"));
  await waitFor(() => expect(navigated).toHaveLength(1));
  expect(window.open).toHaveBeenCalledWith(
    "about:blank",
    expect.stringMatching(/^urmail-compose-/),
    expect.stringContaining("width=1024"),
  );
  expect(navigated[0]).toContain(
    "/workspace/popout/compose?folder=Drafts&uid=8&uid_validity=3",
  );
  expect(navigated[0]).not.toContain("Draft body");
  expect(navigated[0]).not.toContain("token");
  expect(mocks.saveDraft).toHaveBeenCalledWith(
    expect.objectContaining({ text: "Draft body", subject: "Re: Hello" }),
  );
  expect(onDiscard).toHaveBeenCalled();
  window.open = originalOpen;
});

it("pop-out stays in the reply when the draft save fails", async () => {
  mocks.saveDraft.mockRejectedValueOnce(new Error("unavailable"));
  const originalOpen = window.open;
  const popup = {
    closed: false,
    opener: {} as Window | null,
    location: { replace: vi.fn() },
    close: vi.fn(),
  };
  window.open = vi.fn(() => popup as unknown as Window);
  render(
    <WebmailInlineReply
      initialTo={["alice@example.test"]}
      initialSubject="Re: Hello"
      initialText="Draft body"
      undoDelaySeconds={0}
      onSent={vi.fn()}
      onDiscard={vi.fn()}
      onPopOutDock={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByTitle("webmail_next.popout_window"));
  expect(
    await screen.findByText("webmail_next.draft_save_failed"),
  ).toBeTruthy();
  expect(window.open).toHaveBeenCalledWith(
    "about:blank",
    expect.stringMatching(/^urmail-compose-/),
    expect.stringContaining("width=1024"),
  );
  expect(popup.close).toHaveBeenCalled();
  expect(popup.location.replace).not.toHaveBeenCalled();
  expect(screen.getByText("Re: Hello")).toBeTruthy();
  window.open = originalOpen;
});

it("serializes autosave and persistDraft so send reuses the saved draft uid", async () => {
  vi.useFakeTimers();
  let resolveFirstSave!: (val: {
    saved: boolean;
    uid: number;
    uid_validity: number;
    name_enc: string;
  }) => void;
  mocks.saveDraft
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstSave = resolve;
        }),
    )
    .mockResolvedValueOnce({
      saved: true,
      uid: 42,
      uid_validity: 99,
      name_enc: "Drafts",
    });

  render(
    <WebmailInlineReply
      initialTo={["bob@example.test"]}
      initialSubject="Re: Sync"
      undoDelaySeconds={0}
      onSent={vi.fn()}
      onDiscard={vi.fn()}
      onPopOutDock={vi.fn()}
    />,
  );

  fireEvent.change(screen.getByTestId("mock-editor"), {
    target: { value: "Updated body" },
  });

  await act(async () => {
    vi.advanceTimersByTime(2000);
  });
  expect(mocks.saveDraft).toHaveBeenCalledTimes(1);

  // Trigger send while autosave is still in flight; persistDraft must wait.
  fireEvent.click(screen.getByTestId("inline-reply-send-button"));
  expect(mocks.saveDraft).toHaveBeenCalledTimes(1);

  await act(async () => {
    resolveFirstSave({
      saved: true,
      uid: 42,
      uid_validity: 99,
      name_enc: "Drafts",
    });
  });

  expect(mocks.saveDraft).toHaveBeenCalledTimes(2);
  expect(mocks.saveDraft.mock.calls[1][0]).toMatchObject({
    uid: 42,
    uid_validity: 99,
  });
});

it("keeps inline mail pending when a read-only check finds a paused receipt", async () => {
  const sent = vi.fn();
  mocks.saveDraft.mockResolvedValue({
    saved: true,
    uid: 8,
    uid_validity: 3,
    name_enc: "Drafts",
    folder: "Drafts",
  });
  mocks.schedule.mockRejectedValueOnce(new Error("lost"));
  mocks.lookup.mockImplementation(async (path: string) =>
    path.includes("lookup=key")
      ? {
          items: [
            { id: 22, draft_uid: 8, draft_uidvalidity: 3, status: "review" },
          ],
        }
      : { tasks: [] },
  );
  render(
    <WebmailInlineReply
      initialTo={["to@example.test"]}
      initialSubject="Re: hello"
      initialText="Keep this"
      undoDelaySeconds={0}
      onSent={sent}
      onDiscard={vi.fn()}
      onPopOutDock={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByTestId("inline-reply-send-button"));
  await screen.findByText("webmail_next.verify_send");
  fireEvent.click(screen.getByTestId("inline-reply-send-button"));
  await screen.findByText("webmail_next.schedule_review_body");
  expect(sent).not.toHaveBeenCalled();
  expect(mocks.schedule).toHaveBeenCalledTimes(1);
});
