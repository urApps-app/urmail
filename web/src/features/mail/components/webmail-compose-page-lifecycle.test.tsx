import {
  render,
  screen,
  fireEvent,
  cleanup,
  act,
} from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WebmailComposeDock } from "./webmail-compose-dock";
import { saveDraft, setMailboxSession } from "@/features/mailbox/mailbox-api";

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

const MAILBOX_TOKEN = "draft-lifecycle";

type FetchCall = [string, Record<string, unknown>];

function stubFetch() {
  const fetcher = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({}),
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

/**
 * The standalone dock still loads identities/settings/snippets through the real
 * request client, so only the draft PUTs are interesting here.
 */
function draftFlushCalls(fetcher: ReturnType<typeof stubFetch>): FetchCall[] {
  return fetcher.mock.calls.filter(
    (call) => call[0] === "/api/v1/mailbox/drafts",
  ) as FetchCall[];
}

function pageHide() {
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
}

function visibilityChanged(state: "hidden" | "visible") {
  const spy = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue(state);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  spy.mockRestore();
}

beforeEach(() => {
  setMailboxSession(
    {
      token: MAILBOX_TOKEN,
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
  vi.unstubAllGlobals();
  vi.mocked(saveDraft).mockClear();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("draft page lifecycle (R1 / Q4 zero-loss)", () => {
  it("flushes through the normal save path when the page becomes hidden", async () => {
    vi.useFakeTimers();
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialTo={["dest@example.test"]}
      />,
    );
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Hidden save" },
    });
    // Still inside the 800ms debounce window: only the lifecycle event saves.
    visibilityChanged("hidden");
    await act(async () => {});
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(vi.mocked(saveDraft).mock.calls[0]![0]).toMatchObject({
      subject: "Hidden save",
      to: ["dest@example.test"],
    });
  });

  it("does not save while the page is still visible", async () => {
    vi.useFakeTimers();
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialTo={["dest@example.test"]}
      />,
    );
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Visible" },
    });
    visibilityChanged("visible");
    await act(async () => {});
    expect(saveDraft).not.toHaveBeenCalled();
  });

  it("retries from a dirty draft on a later hidden event after a failed save", async () => {
    vi.useFakeTimers();
    vi.mocked(saveDraft).mockRejectedValueOnce(new Error("offline"));
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialTo={["dest@example.test"]}
      />,
    );
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Retry me" },
    });
    visibilityChanged("hidden");
    await act(async () => {});
    expect(saveDraft).toHaveBeenCalledTimes(1);
    // Nothing is pending in a timer any more, but the edits are still dirty.
    visibilityChanged("hidden");
    await act(async () => {});
    expect(saveDraft).toHaveBeenCalledTimes(2);
  });

  it("delivers the last keystrokes with one keepalive PUT on pagehide", async () => {
    vi.useFakeTimers();
    const fetcher = stubFetch();
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialTo={["dest@example.test"]}
      />,
    );
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Last 800ms" },
    });
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Last 800ms, final" },
    });
    pageHide();
    // A second pagehide (some browsers fire it per listener flush) must not
    // append a duplicate draft.
    pageHide();

    const flushes = draftFlushCalls(fetcher);
    expect(flushes).toHaveLength(1);
    const [url, init] = flushes[0]!;
    expect(url).toBe("/api/v1/mailbox/drafts");
    expect(init).toMatchObject({
      method: "PUT",
      keepalive: true,
      credentials: "include",
    });
    const headers = init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.Accept).toBe("application/json");
    expect(headers.Authorization).toBe(`Bearer ${MAILBOX_TOKEN}`);
    expect(headers["Idempotency-Key"]).toBeTruthy();
    expect(JSON.parse(String(init.body))).toMatchObject({
      subject: "Last 800ms, final",
      to: ["dest@example.test"],
    });
    // The keepalive path is the last chance; the debounced save never ran.
    expect(saveDraft).not.toHaveBeenCalled();
  });

  it("updates the existing draft identity instead of creating a second one", async () => {
    vi.useFakeTimers();
    const fetcher = stubFetch();
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialTo={["dest@example.test"]}
        initialSubject="Existing draft"
        initialText="body"
        initialUid={42}
        initialUidValidity={7}
      />,
    );
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Existing draft edited" },
    });
    pageHide();
    const flushes = draftFlushCalls(fetcher);
    expect(flushes).toHaveLength(1);
    const [, init] = flushes[0]!;
    expect(JSON.parse(String(init.body))).toMatchObject({
      uid: 42,
      uid_validity: 7,
      subject: "Existing draft edited",
    });
  });

  it("skips the keepalive PUT when attachments push the payload over the cap", async () => {
    vi.useFakeTimers();
    const fetcher = stubFetch();
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialTo={["dest@example.test"]}
        initialText="with attachment"
        initialAttachments={[
          {
            filename: "big.bin",
            content_type: "application/octet-stream",
            content_base64: "A".repeat(70_000),
          },
        ]}
      />,
    );
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Big attachment" },
    });
    pageHide();
    // Oversized payloads cannot ride a keepalive request; the beforeunload
    // prompt and the local stash stay the safety net.
    expect(draftFlushCalls(fetcher)).toHaveLength(0);
    expect(saveDraft).not.toHaveBeenCalled();
  });

  it("re-arms the pagehide guard after a pageshow (bfcache restore)", async () => {
    vi.useFakeTimers();
    const fetcher = stubFetch();
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialTo={["dest@example.test"]}
      />,
    );
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "First" },
    });
    pageHide();
    expect(draftFlushCalls(fetcher)).toHaveLength(1);

    await act(async () => {
      window.dispatchEvent(new Event("pageshow"));
    });
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Second" },
    });
    pageHide();
    const flushes = draftFlushCalls(fetcher);
    expect(flushes).toHaveLength(2);
    const [, init] = flushes[1]!;
    expect(JSON.parse(String(init.body))).toMatchObject({ subject: "Second" });
    expect(vi.mocked(saveDraft).mock.calls.at(-1)?.[1]).toBe(
      (flushes[0]![1].headers as Record<string, string>)["Idempotency-Key"],
    );
  });
});
