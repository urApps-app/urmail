import {
  render,
  screen,
  fireEvent,
  cleanup,
  act,
  waitFor,
} from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConnectedComposeDock } from "./connected-compose-dock";
import * as mailboxApi from "@/features/mailbox/mailbox-api";
import * as mailSources from "../mail-sources";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

vi.mock("@/features/mailbox/mailbox-api", async () => {
  const actual = await vi.importActual<
    typeof import("@/features/mailbox/mailbox-api")
  >("@/features/mailbox/mailbox-api");
  return {
    ...actual,
    mailboxRequest: vi.fn().mockResolvedValue({ tasks: [] }),
    getMailboxSettings: vi.fn(),
    listMailboxIdentities: vi.fn(),
    listMailboxSnippets: vi.fn(),
    listFolders: vi.fn(),
    mailboxTransfer: vi.fn(),
    saveDraft: vi.fn(),
    sendMessage: vi.fn(),
    scheduleSend: vi.fn(),
  };
});

vi.mock("../mail-sources", async () => {
  const actual =
    await vi.importActual<typeof import("../mail-sources")>("../mail-sources");
  return {
    ...actual,
    loadSourceAccounts: vi.fn(),
    sendSourceMail: vi.fn(),
  };
});

const externalAccount = {
  source: { plugin_id: "external-mail", id: "src-1", name: "External" },
  id: "acc-1",
  email: "ext@remote.test",
  displayName: "External Mailbox",
  unreadCount: 0,
};

function renderConnected(
  props: Partial<React.ComponentProps<typeof ConnectedComposeDock>> = {},
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <ConnectedComposeDock
          isOpen
          onClose={vi.fn()}
          initialTo={["a@x.test"]}
          {...props}
        />
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  mailboxApi.setMailboxSession(
    {
      token: "connections",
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
    preferences: { default_from: "me@acme.test" },
    version: 1,
    updated_at: "2026-12-13T00:00:00Z",
  } as never);
  vi.mocked(mailboxApi.listMailboxIdentities).mockResolvedValue({
    identities: [
      { address: "me@acme.test", primary: true },
      { address: "sales@acme.test", primary: false },
    ],
  });
  vi.mocked(mailboxApi.listMailboxSnippets).mockResolvedValue({ snippets: [] });
  vi.mocked(mailboxApi.listFolders).mockResolvedValue({
    folders: [
      {
        name: "Drafts",
        name_enc: "Drafts",
        delimiter: "/",
        flags: ["\\Drafts"],
      },
    ],
  } as never);
  vi.mocked(mailboxApi.saveDraft).mockResolvedValue({
    saved: true,
    uid: 5,
    uid_validity: 2,
    folder: "Drafts",
    name_enc: "Drafts",
  });
  vi.mocked(mailboxApi.scheduleSend).mockResolvedValue({
    id: 21,
    draft_uid: 5,
    draft_uidvalidity: 2,
    status: "pending",
    send_at: new Date(Date.now() + 3_600_000).toISOString(),
  } as never);
  vi.mocked(mailboxApi.mailboxTransfer).mockResolvedValue({
    results: [{ uid: 5, status: "success" }],
  } as never);
  vi.mocked(mailSources.loadSourceAccounts).mockResolvedValue([]);
  vi.mocked(mailSources.sendSourceMail).mockResolvedValue(undefined as never);
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.clearAllMocks();
});

describe("ConnectedComposeDock (F21 / Q5 A)", () => {
  it("renders the identities resolved by the connection layer", async () => {
    renderConnected();
    await waitFor(() =>
      expect(screen.getByTestId("compose-from-select")).toBeTruthy(),
    );
    expect(
      (screen.getByTestId("compose-from-select") as HTMLSelectElement).value,
    ).toBe("me@acme.test");
  });

  it("keeps the server-managed undo window from the stored delay", async () => {
    window.localStorage.setItem("urmail.webmail.undo_send_delay", "10");
    renderConnected();
    fireEvent.click(screen.getByTestId("compose-send-button"));
    await waitFor(() => expect(mailboxApi.scheduleSend).toHaveBeenCalled());
    const body = vi.mocked(mailboxApi.scheduleSend).mock.calls[0][0];
    expect(body.undo_seconds).toBe(10);
  });

  it("trashes the saved draft through the resolved Drafts folder", async () => {
    const onClose = vi.fn();
    renderConnected({
      onClose,
      initialUid: 5,
      initialUidValidity: 2,
      initialSubject: "Discard me",
    });
    fireEvent.click(screen.getByTitle("page.webmail.compose_discard"));
    await waitFor(() =>
      expect(mailboxApi.mailboxTransfer).toHaveBeenCalledWith(
        "Drafts",
        "trash",
        { draft_edit: true, uids: [5], uid_validity: 2 },
      ),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("falls back to the SPECIAL-USE \\Drafts folder when the caller has none", async () => {
    renderConnected({
      initialUid: 5,
      initialUidValidity: 2,
      initialSubject: "Discard me",
    });
    fireEvent.click(screen.getByTitle("page.webmail.compose_discard"));
    await waitFor(() => expect(mailboxApi.listFolders).toHaveBeenCalled());
    expect(mailboxApi.mailboxTransfer).toHaveBeenCalledWith("Drafts", "trash", {
      draft_edit: true,
      uids: [5],
      uid_validity: 2,
    });
  });

  it("invalidates the mail queries after a change", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    renderConnected(
      { initialUid: 5, initialUidValidity: 2, initialSubject: "x" },
      client,
    );
    fireEvent.click(screen.getByTitle("page.webmail.compose_discard"));
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ["webmail", "messages"],
      }),
    );
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["workspace", "folders"],
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["thread-members"] });
  });

  it("offers external source accounts and sends through the source provider", async () => {
    vi.mocked(mailSources.loadSourceAccounts).mockResolvedValue([
      externalAccount,
    ]);
    renderConnected();
    const select = (await screen.findByTestId(
      "compose-from-select",
    )) as HTMLSelectElement;
    await waitFor(() =>
      expect(
        Array.from(select.options).some((option) =>
          option.value.includes("external-mail"),
        ),
      ).toBe(true),
    );
    const externalKey = mailSources.sourceAccountKey(externalAccount);
    await act(async () => {
      fireEvent.change(select, { target: { value: externalKey } });
    });
    fireEvent.click(screen.getByTestId("compose-send-button"));
    await waitFor(() => expect(mailSources.sendSourceMail).toHaveBeenCalled());
    const [account, payload] = vi.mocked(mailSources.sendSourceMail).mock
      .calls[0];
    expect(account.email).toBe("ext@remote.test");
    expect(payload.to).toEqual(["a@x.test"]);
  });

  it("passes the AI source through to the composer", async () => {
    vi.mocked(mailboxApi.mailboxRequest).mockImplementation(async (path) => {
      if (String(path).endsWith("/tasks"))
        return {
          tasks: [
            {
              task: "draft@1",
              app: "provider",
              delegated: true,
              cloud_consent: true,
            },
          ],
        } as never;
      if (String(path).endsWith("/tasks/draft@1"))
        return {
          status: "completed",
          result: { subject: "Suggested", body: "Suggested body" },
        } as never;
      throw new Error("unexpected path");
    });
    try {
      renderConnected({
        initialSubject: "Original",
        initialText: "notes",
        aiSource: { folder_enc: "b64.SU5CT1g", uid: 7, uid_validity: 9 },
      });
      const aiToggle = await screen.findByTestId("compose-ai-toggle");
      fireEvent.click(aiToggle);
      fireEvent.click(await screen.findByText("workspace.ai.run"));
      await screen.findByText("Suggested body");
      expect(mailboxApi.mailboxRequest).toHaveBeenCalledWith(
        expect.stringContaining("/tasks/draft@1"),
        expect.objectContaining({
          body: expect.objectContaining({
            message: { folder: "INBOX", uid: 7, uid_validity: 9 },
          }),
        }),
      );
    } finally {
      vi.mocked(mailboxApi.mailboxRequest).mockResolvedValue({ tasks: [] });
    }
  });
});
