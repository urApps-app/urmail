/**
 * Residual R2: the workspace shell opens bridge mail requests in an overlay
 * so the calling app iframe is never unmounted.
 */
import {
  act,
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
import { toast } from "@/components/ui/toast";
import { executeWorkspaceFrameAction } from "@/features/workspace/apps/workspace-app-frame";
import { MailOverlayProvider } from "./mail-overlay-provider";
import {
  openMailOverlayMessage,
  resetMailOverlayService,
} from "./overlay-service";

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

function messageFixture(overrides: Record<string, unknown> = {}) {
  return {
    uid: 7,
    uid_validity: 3,
    folder_enc: "INBOX",
    subject: "Quarterly plan",
    text: "hello",
    html: "<p>hello</p>",
    message_id: "<plan@x>",
    from: [{ email: "client@example.test" }],
    to: [{ email: "me@acme.test" }],
    cc: [],
    bcc: [],
    flags: [],
    size: 20,
    attachments: [],
    ...overrides,
  };
}

function OverlayRoutes() {
  return (
    <Routes>
      <Route
        path="/workspace/mail"
        element={
          <MailOverlayProvider>
            <div data-testid="workspace-app-iframe" />
          </MailOverlayProvider>
        }
      />
      <Route
        path="/workspace/popout/read"
        element={<div data-testid="popout-read-route" />}
      />
      <Route
        path="/workspace/popout/compose"
        element={<div data-testid="popout-compose-route" />}
      />
    </Routes>
  );
}

function renderOverlay() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/workspace/mail"]}>
        <OverlayRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openReadOverlay(uid = 7, uidValidity = 3) {
  await act(async () => {
    expect(openMailOverlayMessage({ folder: "INBOX", uid, uidValidity })).toBe(
      true,
    );
  });
  return screen.findByTestId("workspace-mail-overlay");
}

beforeEach(() => {
  resetMailOverlayService();
  mailboxApi.setMailboxSession(
    {
      token: "overlay-session",
      address: "me@acme.test",
      expires_at: "2099-01-01T00:00:00Z",
    },
    false,
  );
  vi.mocked(mailboxApi.getMailboxSettings).mockResolvedValue({
    address: "me@acme.test",
    display_name: "Me",
    signature_text: "",
    signature_html: "",
    preferences: { reply_identity: "default", default_from: "me@acme.test" },
    version: 1,
    updated_at: "2026-12-13T00:00:00Z",
  } as never);
  vi.mocked(mailboxApi.listMailboxIdentities).mockResolvedValue({
    identities: [{ address: "me@acme.test", primary: true }],
  });
  vi.mocked(mailboxApi.listMailboxSnippets).mockResolvedValue({ snippets: [] });
  vi.mocked(mailboxApi.listFolders).mockResolvedValue({ folders: [] });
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
  resetMailOverlayService();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("workspace mail overlay", () => {
  it("serves a bridge openMessage inside the shell without navigating", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue(
      messageFixture() as never,
    );
    renderOverlay();
    const navigate = vi.fn();
    await act(async () => {
      executeWorkspaceFrameAction(
        "openMessage",
        { folder: "INBOX", uid: 7, uid_validity: 3 },
        navigate,
      );
    });

    expect(navigate).not.toHaveBeenCalled();
    expect(await screen.findByTestId("workspace-mail-overlay")).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: "webmail_next.reply" }),
    ).toBeTruthy();
    // The app frame underneath is still mounted: no route was replaced.
    expect(screen.getByTestId("workspace-app-iframe")).toBeTruthy();
    expect(screen.queryByTestId("popout-read-route")).toBeNull();
    expect(mailboxApi.getMessage).toHaveBeenCalledWith("INBOX", 7, {
      uidValidity: 3,
      verify: "source",
      sourceScope: undefined,
      signal: expect.any(AbortSignal),
      loadImages: "auto",
    });
  });

  it("keeps the old in-app navigation when no overlay is registered", () => {
    const navigate = vi.fn();
    executeWorkspaceFrameAction(
      "openMessage",
      { folder: "INBOX", uid: 7 },
      navigate,
    );
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(String(navigate.mock.calls[0][0])).toContain(
      "/workspace/popout/read?folder=INBOX&uid=7",
    );

    navigate.mockClear();
    executeWorkspaceFrameAction(
      "openComposer",
      { to: "a@x.test", subject: "Hi" },
      navigate,
    );
    expect(String(navigate.mock.calls[0][0])).toContain(
      "/workspace/popout/compose?to=a%40x.test&subject=Hi",
    );
  });

  it("ignores an invalid openMessage payload and never navigates", async () => {
    renderOverlay();
    const navigate = vi.fn();
    await act(async () => {
      executeWorkspaceFrameAction(
        "openMessage",
        { folder: "", uid: 7 },
        navigate,
      );
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("workspace-mail-overlay")).toBeNull();
    expect(screen.getByTestId("workspace-app-iframe")).toBeTruthy();
  });

  it("closes on Escape and leaves the app frame mounted", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue(
      messageFixture() as never,
    );
    renderOverlay();
    await openReadOverlay();
    expect(
      await screen.findByRole("button", { name: "webmail_next.reply" }),
    ).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("workspace-mail-overlay")).toBeNull(),
    );
    expect(screen.getByTestId("workspace-app-iframe")).toBeTruthy();
    expect(screen.queryByTestId("popout-read-route")).toBeNull();
  });

  it("opens the reply composer inside the overlay instead of a new window", async () => {
    vi.mocked(mailboxApi.getMessage).mockImplementation((async (
      folder: string,
      uid: number,
    ) =>
      uid === 7
        ? messageFixture()
        : messageFixture({
            uid,
            uid_validity: 4,
            folder_enc: folder,
            subject: "Re: Quarterly plan",
            from: [{ email: "me@acme.test" }],
            to: [{ email: "client@example.test" }],
            in_reply_to: "<plan@x>",
          })) as never);
    renderOverlay();
    await openReadOverlay();
    fireEvent.click(
      await screen.findByRole("button", { name: "webmail_next.reply" }),
    );

    await waitFor(() =>
      expect(mailboxApi.saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          from: "me@acme.test",
          in_reply_to: "<plan@x>",
          subject: "Re: Quarterly plan",
        }),
      ),
    );
    const dock = await screen.findByTestId("webmail-compose-dock");
    expect(dock.dataset.presentation).toBe("page");
    // Still inside the shell overlay, never on the compose route.
    expect(screen.getByTestId("workspace-mail-overlay")).toBeTruthy();
    expect(screen.queryByTestId("popout-compose-route")).toBeNull();
    expect(screen.queryByTestId("mail-read-surface")).toBeNull();
    expect(screen.getByTestId("workspace-app-iframe")).toBeTruthy();
    expect(mailboxApi.getMessage).toHaveBeenCalledWith("Drafts", 15, {
      uidValidity: 4,
      verify: "draft",
      loadImages: "auto",
    });
  });

  it("opens a composer without a body from its startup fields", async () => {
    renderOverlay();
    const navigate = vi.fn();
    await act(async () => {
      executeWorkspaceFrameAction(
        "openComposer",
        { to: "a@x.test", subject: "Hi" },
        navigate,
      );
    });
    const dock = await screen.findByTestId("webmail-compose-dock");
    expect(dock.dataset.presentation).toBe("page");
    expect(
      (screen.getByTestId("compose-subject-input") as HTMLInputElement).value,
    ).toBe("Hi");
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByTestId("workspace-app-iframe")).toBeTruthy();
  });

  it("saves a composer body before opening the overlay composer", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue(
      messageFixture({
        uid: 15,
        uid_validity: 4,
        folder_enc: "Drafts",
        subject: "S",
        text: "Hello body",
        html: "",
        from: [{ email: "me@acme.test" }],
        to: [{ email: "a@x.test" }],
      }) as never,
    );
    renderOverlay();
    const navigate = vi.fn();
    await act(async () => {
      executeWorkspaceFrameAction(
        "openComposer",
        { to: "a@x.test", subject: "S", body: "Hello body" },
        navigate,
      );
    });

    await waitFor(() =>
      expect(mailboxApi.saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ to: ["a@x.test"], text: "Hello body" }),
      ),
    );
    expect(await screen.findByTestId("webmail-compose-dock")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("popout-compose-route")).toBeNull();
  });

  it("keeps the app mounted and reports a failed composer draft save", async () => {
    vi.mocked(mailboxApi.saveDraft).mockRejectedValue(new Error("unavailable"));
    const errorSpy = vi.spyOn(toast, "error");
    renderOverlay();
    const navigate = vi.fn();
    await act(async () => {
      executeWorkspaceFrameAction(
        "openComposer",
        { to: "a@x.test", subject: "S", body: "keep me" },
        navigate,
      );
    });

    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect(screen.queryByTestId("workspace-mail-overlay")).toBeNull();
    expect(screen.getByTestId("workspace-app-iframe")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("closes the overlay composer from its own close button", async () => {
    renderOverlay();
    const navigate = vi.fn();
    await act(async () => {
      executeWorkspaceFrameAction("openComposer", { to: "a@x.test" }, navigate);
    });
    expect(await screen.findByTestId("webmail-compose-dock")).toBeTruthy();

    fireEvent.click(screen.getByTestId("compose-close-button"));
    await waitFor(() =>
      expect(screen.queryByTestId("workspace-mail-overlay")).toBeNull(),
    );
    expect(screen.getByTestId("workspace-app-iframe")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("remounts the reader when a second message replaces the open one", async () => {
    vi.mocked(mailboxApi.getMessage).mockImplementation((async (
      _folder: string,
      uid: number,
    ) =>
      messageFixture({
        uid,
        uid_validity: uid + 10,
        subject: uid === 7 ? "First subject" : "Second subject",
        message_id: uid === 7 ? "<first@x>" : "<second@x>",
      })) as never);
    renderOverlay();
    await openReadOverlay(7, 17);
    expect(await screen.findByText("First subject")).toBeTruthy();

    // Leave per-message state behind: a failed reply shows a notice banner.
    vi.mocked(mailboxApi.saveDraft).mockRejectedValueOnce(new Error("down"));
    fireEvent.click(
      await screen.findByRole("button", { name: "webmail_next.reply" }),
    );
    expect(await screen.findByTestId("mail-popout-reply-error")).toBeTruthy();

    // A second bridge openMessage replaces the view while the dialog stays
    // open: the reader must mount fresh instead of reusing the first instance
    // and carrying its state (the failed-reply banner) over.
    await act(async () => {
      expect(
        openMailOverlayMessage({ folder: "INBOX", uid: 9, uidValidity: 19 }),
      ).toBe(true);
    });
    expect(await screen.findByText("Second subject")).toBeTruthy();
    expect(screen.queryByText("First subject")).toBeNull();
    expect(screen.queryByTestId("mail-popout-reply-error")).toBeNull();
    expect(mailboxApi.getMessage).toHaveBeenLastCalledWith("INBOX", 9, {
      uidValidity: 19,
      verify: "source",
      sourceScope: undefined,
      signal: expect.any(AbortSignal),
      loadImages: "auto",
    });

    // Replying must use the second message, not the first one's state.
    fireEvent.click(
      await screen.findByRole("button", { name: "webmail_next.reply" }),
    );
    await waitFor(() =>
      expect(mailboxApi.saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ in_reply_to: "<second@x>" }),
      ),
    );
    expect(screen.getByTestId("workspace-app-iframe")).toBeTruthy();
  });

  it("reopens the composer with the second request instead of cached fields", async () => {
    renderOverlay();
    const navigate = vi.fn();
    await act(async () => {
      executeWorkspaceFrameAction(
        "openComposer",
        { to: "first@x.test", subject: "First draft" },
        navigate,
      );
    });
    expect(
      ((await screen.findByTestId("compose-subject-input")) as HTMLInputElement)
        .value,
    ).toBe("First draft");

    fireEvent.click(screen.getByTestId("compose-close-button"));
    await waitFor(() =>
      expect(screen.queryByTestId("workspace-mail-overlay")).toBeNull(),
    );

    await act(async () => {
      executeWorkspaceFrameAction(
        "openComposer",
        { to: "second@x.test", subject: "Second draft" },
        navigate,
      );
    });
    expect(
      ((await screen.findByTestId("compose-subject-input")) as HTMLInputElement)
        .value,
    ).toBe("Second draft");
    expect(screen.getByTestId("recipient-pill-second@x.test")).toBeTruthy();
    expect(screen.queryByTestId("recipient-pill-first@x.test")).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("reports when no host is listening for an overlay request", () => {
    expect(openMailOverlayMessage({ folder: "INBOX", uid: 1 })).toBe(false);
  });
});
