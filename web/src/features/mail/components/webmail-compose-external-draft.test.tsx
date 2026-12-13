import {
  render,
  screen,
  fireEvent,
  cleanup,
  act,
  waitFor,
} from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WebmailComposeDock } from "./webmail-compose-dock";
import { sourceAccountKey, type SourceAccount } from "../mail-sources";
import {
  saveDraft,
  sendMessage,
  setMailboxSession,
} from "@/features/mailbox/mailbox-api";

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
    saveDraft: vi.fn(),
    sendMessage: vi.fn().mockResolvedValue({ sent: true }),
  };
});

const EXT_ACCOUNT: SourceAccount = {
  source: { plugin_id: "external-mail", id: "mail", name: "External mail" },
  id: "acc-1",
  email: "ext@other.test",
};
const EXT_KEY = sourceAccountKey(EXT_ACCOUNT);
const BASE = "urmail.webmail.active_draft:reader@example.test";

beforeEach(() => {
  setMailboxSession(
    {
      token: "external-draft",
      address: "reader@example.test",
      expires_at: "2099-01-01T00:00:00Z",
    },
    false,
  );
  vi.mocked(saveDraft).mockResolvedValue({
    saved: true,
    uid: 42,
    uid_validity: 7,
    folder: "Drafts",
    name_enc: "b64.RHJhZnRz",
  });
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(saveDraft).mockClear();
  vi.mocked(sendMessage).mockClear();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("external account drafts (R3 short-term strategy)", () => {
  it("keeps an external-account draft in the local stash and shows the local-only hint", async () => {
    vi.useFakeTimers();
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialFrom={EXT_KEY}
        defaultExternalAccountKey={EXT_KEY}
        initialTo={["dest@example.test"]}
        externalAccounts={[EXT_ACCOUNT]}
        onSendExternal={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "External draft" },
    });
    // Well past the 800ms debounce: a server save must never be attempted.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(saveDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId("draft-local-only-notice")).toBeTruthy();
    expect(screen.queryByTestId("draft-save-error-notice")).toBeNull();
    // The only copy still lands in the local stash.
    expect(window.localStorage.getItem(`${BASE}:new`)).toContain(
      "External draft",
    );
  });

  it("sends through onSendExternal and never through the mailbox send path", async () => {
    const onSendExternal = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <WebmailComposeDock
        isOpen
        onClose={onClose}
        initialFrom={EXT_KEY}
        defaultExternalAccountKey={EXT_KEY}
        initialTo={["dest@example.test"]}
        initialSubject="External subject"
        initialText="External body"
        externalAccounts={[EXT_ACCOUNT]}
        onSendExternal={onSendExternal}
      />,
    );
    fireEvent.click(screen.getByTestId("compose-send-button"));
    await waitFor(() => expect(onSendExternal).toHaveBeenCalledTimes(1));
    expect(onSendExternal).toHaveBeenCalledWith(
      EXT_ACCOUNT,
      expect.objectContaining({
        to: ["dest@example.test"],
        subject: "External subject",
        text: "External body",
      }),
    );
    expect(sendMessage).not.toHaveBeenCalled();
    expect(saveDraft).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("maps a restored draft From address back to the external composer key", async () => {
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialFrom={EXT_ACCOUNT.email}
        initialTo={["dest@example.test"]}
        initialSubject="Restored external draft"
        externalAccounts={[EXT_ACCOUNT]}
        onSendExternal={vi.fn()}
      />,
    );
    await waitFor(() =>
      expect(
        (screen.getByTestId("compose-from-select") as HTMLSelectElement).value,
      ).toBe(EXT_KEY),
    );
    // The normalized draft is local-only from the very first save attempt.
    expect(screen.getByTestId("draft-local-only-notice")).toBeTruthy();
  });

  it("keeps server drafts for a regular mailbox identity", async () => {
    vi.useFakeTimers();
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialFrom="me@example.test"
        initialTo={["dest@example.test"]}
        externalAccounts={[EXT_ACCOUNT]}
        onSendExternal={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Server draft" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    await act(async () => {});
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(vi.mocked(saveDraft).mock.calls[0]![0]).toMatchObject({
      from: "me@example.test",
      subject: "Server draft",
    });
    expect(screen.queryByTestId("draft-local-only-notice")).toBeNull();
  });

  it("discards an external draft locally without trashing a server draft", async () => {
    const onTrashDraft = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    render(
      <WebmailComposeDock
        isOpen
        onClose={onClose}
        initialFrom={EXT_KEY}
        defaultExternalAccountKey={EXT_KEY}
        initialTo={["dest@example.test"]}
        initialSubject="Discard me"
        initialText="body"
        initialUid={42}
        initialUidValidity={7}
        externalAccounts={[EXT_ACCOUNT]}
        onTrashDraft={onTrashDraft}
        onSendExternal={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTitle("page.webmail.compose_discard"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onTrashDraft).not.toHaveBeenCalled();
  });
});
