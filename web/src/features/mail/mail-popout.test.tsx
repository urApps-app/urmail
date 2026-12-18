import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import * as mailboxApi from "@/features/mailbox/mailbox-api";
import { ApiRequestError } from "@/lib/api/client";
import { MailPopoutCompose } from "./mail-popout-compose";
import { MailPopoutRead } from "./mail-popout-read";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

vi.mock("@/features/mailbox/mailbox-api", async () => {
  const actual = await vi.importActual<
    typeof import("@/features/mailbox/mailbox-api")
  >("@/features/mailbox/mailbox-api");
  return {
    ...actual,
    getMessage: vi.fn(),
    fetchAttachmentAsOutgoing: vi.fn(),
    saveDraft: vi.fn(),
    sendMessage: vi.fn(),
    getMailboxSettings: vi.fn(),
    listMailboxIdentities: vi.fn(),
    listMailboxSnippets: vi.fn(),
    listFolders: vi.fn(),
    mailboxTransfer: vi.fn(),
  };
});

function renderAt(entries: string[], path: string, element: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={entries}>
        <Routes>
          <Route path={path} element={element} />
          <Route
            path="/workspace/popout/compose"
            element={<div data-testid="compose-landed" />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function identitySettings() {
  return {
    address: "me@acme.test",
    display_name: "Me",
    signature_text: "",
    signature_html: "",
    preferences: { reply_identity: "recipient", default_from: "me@acme.test" },
    version: 1,
    updated_at: "2026-12-13T00:00:00Z",
  };
}

beforeEach(() => {
  mailboxApi.setMailboxSession(
    {
      token: "popout-session",
      address: "me@acme.test",
      expires_at: "2099-01-01T00:00:00Z",
    },
    false,
  );
  vi.mocked(mailboxApi.listFolders).mockResolvedValue({
    folders: [
      {
        name: "Drafts",
        name_enc: "Drafts",
        delimiter: "/",
        flags: ["\\Drafts"],
      },
      { name: "INBOX", name_enc: "INBOX", delimiter: "/" },
    ],
  });
  vi.mocked(mailboxApi.getMailboxSettings).mockResolvedValue(
    identitySettings() as never,
  );
  vi.mocked(mailboxApi.listMailboxIdentities).mockResolvedValue({
    identities: [
      { address: "me@acme.test", primary: true },
      { address: "sales@acme.test", primary: false },
    ],
  });
  vi.mocked(mailboxApi.listMailboxSnippets).mockResolvedValue({ snippets: [] });
  vi.mocked(mailboxApi.saveDraft).mockResolvedValue({
    saved: true,
    uid: 15,
    uid_validity: 4,
    folder: "Drafts",
    name_enc: "Drafts",
  });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.clearAllMocks();
});

describe("mail popout pages", () => {
  it("restores a compose draft with its From, Bcc and reply reference (F3)", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue({
      uid: 9,
      uid_validity: 2,
      folder_enc: "Drafts",
      subject: "Server subject",
      text: "server text",
      html: "<p>server text</p>",
      from: [{ email: "sales@acme.test" }],
      to: [{ email: "a@x.test" }],
      cc: [],
      bcc: [{ email: "hidden@x.test" }],
      flags: [],
      size: 20,
      attachments: [],
      in_reply_to: "<m@x>",
    });
    renderAt(
      [
        "/workspace/popout/compose?folder=Drafts&uid=9&uid_validity=2&body=SECRET&token=abc",
      ],
      "/workspace/popout/compose",
      <MailPopoutCompose />,
    );
    await waitFor(() => {
      expect(
        (screen.getByTestId("compose-subject-input") as HTMLInputElement).value,
      ).toBe("Server subject");
    });
    expect(
      screen.getByTestId("webmail-compose-dock").dataset.presentation,
    ).toBe("page");
    // Saved From is preserved instead of silently reset to the default.
    expect(
      ((await screen.findByTestId("compose-from-select")) as HTMLSelectElement)
        .value,
    ).toBe("sales@acme.test");
    expect(screen.getByTestId("recipient-pill-hidden@x.test")).toBeTruthy();
    expect(document.body.textContent).not.toContain("SECRET");
    expect(mailboxApi.getMessage).toHaveBeenCalledWith("Drafts", 9, {
      uidValidity: 2,
      verify: "draft",
      signal: expect.any(AbortSignal),
      loadImages: "auto",
    });
    // The reply reference survives the round trip into the next save.
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Server subject edited" },
    });
    await waitFor(
      () =>
        expect(mailboxApi.saveDraft).toHaveBeenCalledWith(
          expect.objectContaining({ in_reply_to: "<m@x>" }),
          expect.any(String),
        ),
      { timeout: 5000 },
    );
  });

  it("marks the window-mode root so the shell stays out (N4/Q3 A)", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue({
      uid: 9,
      uid_validity: 2,
      folder_enc: "Drafts",
      subject: "Window draft",
      text: "body",
      html: "<p>body</p>",
      from: [],
      to: [{ email: "a@x.test" }],
      cc: [],
      bcc: [],
      flags: [],
      size: 20,
      attachments: [],
    });
    const { unmount } = renderAt(
      ["/workspace/popout/compose?folder=Drafts&uid=9&uid_validity=2&window=1"],
      "/workspace/popout/compose",
      <MailPopoutCompose />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("mail-popout-compose")).toBeTruthy(),
    );
    const root = screen.getByTestId("mail-popout-compose");
    expect(root.dataset.windowMode).toBe("true");
    expect(root.className).toContain("h-dvh");
    expect(root.getAttribute("data-um-workspace")).toBe("");
    expect(
      screen.getByTestId("webmail-compose-dock").dataset.presentation,
    ).toBe("popout");
    unmount();

    renderAt(
      ["/workspace/popout/compose?folder=Drafts&uid=9&uid_validity=2"],
      "/workspace/popout/compose",
      <MailPopoutCompose />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("mail-popout-compose")).toBeTruthy(),
    );
    const inApp = screen.getByTestId("mail-popout-compose");
    expect(inApp.dataset.windowMode).toBe("false");
    expect(inApp.className).toContain("h-full");
  });

  it("keeps the compose popout on the error state when the draft is not this mailbox", async () => {
    vi.mocked(mailboxApi.getMessage).mockRejectedValue(
      new ApiRequestError(404, {
        error: {
          code: "MESSAGE_NOT_FOUND",
          message: "error.MESSAGE_NOT_FOUND",
        },
      }),
    );
    renderAt(
      ["/workspace/popout/compose?folder=Drafts&uid=9&uid_validity=2"],
      "/workspace/popout/compose",
      <MailPopoutCompose />,
    );
    expect(await screen.findByTestId("mail-popout-compose-error")).toBeTruthy();
    expect(screen.queryByTestId("webmail-compose-dock")).toBeNull();
    expect(document.body.textContent).not.toContain("other-mailbox-secret");
  });

  it("shows a read error without another mailbox's subject", async () => {
    vi.mocked(mailboxApi.getMessage).mockRejectedValue(
      new Error("other-mailbox-secret"),
    );
    renderAt(
      ["/workspace/popout/read?folder=INBOX&uid=7&uid_validity=3"],
      "/workspace/popout/read",
      <MailPopoutRead />,
    );
    expect(await screen.findByTestId("reading-load-error")).toBeTruthy();
    expect(document.body.textContent).not.toContain("other-mailbox-secret");
  });

  it("saves a reply with the resolved identity before opening the composer (F3)", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue({
      uid: 7,
      uid_validity: 3,
      folder_enc: "INBOX",
      subject: "Plan",
      text: "hello",
      html: "<p>hello</p>",
      message_id: "<plan@x>",
      from: [{ email: "client@example.test" }],
      to: [{ email: "sales@acme.test" }],
      cc: [],
      flags: [],
      size: 20,
      attachments: [],
    });
    renderAt(
      ["/workspace/popout/read?folder=INBOX&uid=7&uid_validity=3"],
      "/workspace/popout/read",
      <MailPopoutRead />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "webmail_next.reply" }),
    );
    expect(await screen.findByTestId("compose-landed")).toBeTruthy();
    expect(mailboxApi.saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "sales@acme.test",
        in_reply_to: "<plan@x>",
        subject: "Re: Plan",
      }),
    );
  });

  it("saves only one draft when reply is double clicked (N5)", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue({
      uid: 7,
      uid_validity: 3,
      folder_enc: "INBOX",
      subject: "Plan",
      text: "hello",
      html: "<p>hello</p>",
      message_id: "<plan@x>",
      from: [{ email: "client@example.test" }],
      to: [{ email: "me@acme.test" }],
      cc: [],
      flags: [],
      size: 20,
      attachments: [],
    });
    renderAt(
      ["/workspace/popout/read?folder=INBOX&uid=7&uid_validity=3"],
      "/workspace/popout/read",
      <MailPopoutRead />,
    );
    const reply = await screen.findByRole("button", {
      name: "webmail_next.reply",
    });
    fireEvent.click(reply);
    fireEvent.click(reply);
    await waitFor(() => expect(mailboxApi.saveDraft).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("compose-landed")).toBeTruthy();
  });

  it("reports a blocked compose window instead of silently dropping the reply (F17/F18)", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue({
      uid: 7,
      uid_validity: 3,
      folder_enc: "INBOX",
      subject: "Plan",
      text: "hello",
      html: "<p>hello</p>",
      message_id: "<plan@x>",
      from: [{ email: "client@example.test" }],
      to: [{ email: "me@acme.test" }],
      cc: [],
      flags: [],
      size: 20,
      attachments: [],
    });
    const originalOpen = window.open;
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn(() => ({ matches: false })) as never;
    window.open = vi.fn(() => null);
    try {
      renderAt(
        ["/workspace/popout/read?folder=INBOX&uid=7&uid_validity=3&window=1"],
        "/workspace/popout/read",
        <MailPopoutRead />,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "webmail_next.reply" }),
      );
      const alert = await screen.findByTestId("mail-popout-reply-error");
      expect(alert.textContent).toContain(
        "webmail_next.popout_blocked_compose",
      );
      expect(mailboxApi.saveDraft).not.toHaveBeenCalled();
      expect(screen.getByTestId("mail-popout-read").dataset.windowMode).toBe(
        "true",
      );
    } finally {
      window.open = originalOpen;
      window.matchMedia = originalMatchMedia;
    }
  });

  it("saves a forward with its attachments before opening compose", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue({
      uid: 7,
      uid_validity: 3,
      folder_enc: "INBOX",
      subject: "Plan",
      text: "see attached",
      html: "<p>see attached</p>",
      from: [{ email: "a@x.test" }],
      to: [{ email: "me@x.test" }],
      cc: [],
      bcc: [],
      flags: [],
      size: 20,
      attachments: [
        {
          part_id: "2",
          filename: "plan.txt",
          content_type: "text/plain",
          size: 4,
        },
      ],
    });
    vi.mocked(mailboxApi.fetchAttachmentAsOutgoing).mockResolvedValue({
      filename: "plan.txt",
      content_type: "text/plain",
      content_base64: "cGxhbg==",
    });
    renderAt(
      ["/workspace/popout/read?folder=INBOX&uid=7&uid_validity=3"],
      "/workspace/popout/read",
      <MailPopoutRead />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "webmail_next.forward" }),
    );
    expect(await screen.findByTestId("compose-landed")).toBeTruthy();
    expect(mailboxApi.saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "Fwd: Plan",
        attachments: [
          {
            filename: "plan.txt",
            content_type: "text/plain",
            content_base64: "cGxhbg==",
          },
        ],
      }),
    );
  });

  it("stays on the message when a forward cannot restore attachments", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue({
      uid: 7,
      uid_validity: 3,
      folder_enc: "INBOX",
      subject: "Plan",
      text: "see attached",
      html: "<p>see attached</p>",
      from: [{ email: "a@x.test" }],
      to: [],
      flags: [],
      size: 20,
      attachments: [
        {
          part_id: "2",
          filename: "plan.txt",
          content_type: "text/plain",
          size: 4,
        },
      ],
    });
    vi.mocked(mailboxApi.fetchAttachmentAsOutgoing).mockRejectedValue(
      new Error("attachment bytes missing"),
    );
    renderAt(
      ["/workspace/popout/read?folder=INBOX&uid=7&uid_validity=3"],
      "/workspace/popout/read",
      <MailPopoutRead />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "webmail_next.forward" }),
    );
    expect(
      (await screen.findByTestId("mail-popout-reply-error")).textContent,
    ).toContain("page.webmail.forward_attachments_failed");
    expect(mailboxApi.saveDraft).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "webmail_next.forward" }),
    ).toBeTruthy();
  });
});

it("requires reselection for legacy draft links without a generation", async () => {
  renderAt(
    ["/workspace/popout/compose?folder=Drafts&uid=9"],
    "/workspace/popout/compose",
    <MailPopoutCompose />,
  );
  await screen.findByTestId("mail-popout-compose-error");
  expect(mailboxApi.getMessage).not.toHaveBeenCalled();
  expect(mailboxApi.saveDraft).not.toHaveBeenCalled();
});

it("never requests a current occupant of an unversioned read link", async () => {
  renderAt(
    ["/workspace/popout/read?folder=INBOX&uid=7"],
    "/workspace/popout/read",
    <MailPopoutRead />,
  );
  await screen.findByText("webmail_next.source_reselect");
  expect(mailboxApi.getMessage).not.toHaveBeenCalled();
});

it("requires an explicit copy before loading a non-draft source", async () => {
  vi.mocked(mailboxApi.getMessage).mockResolvedValue({
    uid: 9,
    uid_validity: 2,
    folder_enc: "INBOX",
    from: [],
    to: [],
    cc: [],
    flags: [],
    size: 1,
    subject: "Copy this",
    text: "Original",
    attachments: [],
  });
  renderAt(
    ["/workspace/popout/compose?folder=INBOX&uid=9&uid_validity=2"],
    "/workspace/popout/compose",
    <MailPopoutCompose />,
  );
  expect(await screen.findByTestId("mail-popout-compose-error")).toBeTruthy();
  expect(mailboxApi.getMessage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("webmail_next.draft_copy_source"));
  fireEvent.change(await screen.findByTestId("compose-subject-input"), {
    target: { value: "Copied" },
  });
  await waitFor(() => expect(mailboxApi.saveDraft).toHaveBeenCalled(), {
    timeout: 2500,
  });
  const body = vi.mocked(mailboxApi.saveDraft).mock.calls[0][0];
  expect(body.uid).toBeUndefined();
  expect(body.uid_validity).toBeUndefined();
});
