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

const BASE = "urmail.webmail.active_draft:reader@example.test";

beforeEach(() => {
  setMailboxSession(
    {
      token: "draft-safety",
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
  window.localStorage.clear();
  window.sessionStorage.clear();
});

function beforeUnloadEvent() {
  return new Event("beforeunload", { cancelable: true });
}

describe("draft safety (F4 / Q4 A)", () => {
  it("offers other unsynced windows only as explicit account-scoped copies", async () => {
    vi.useFakeTimers();
    const key = BASE + ":draft:77:9:main-closed";
    const branch = {
      subject: "Unfinished subject",
      text: "Private edits",
      to: ["member@x.test"],
      uid: 77,
      uid_validity: 9,
      _sync: { version: 3, confirmed: 2, conflict: "DRAFT_CHANGED" },
    };
    localStorage.setItem(key, JSON.stringify(branch));
    localStorage.setItem(
      key.replace("reader@", "other@"),
      JSON.stringify({ ...branch, subject: "Another account" }),
    );
    localStorage.setItem(
      key + "-clean",
      JSON.stringify({
        ...branch,
        subject: "Already saved",
        _sync: { version: 3, confirmed: 3 },
      }),
    );
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        composerId="main-new-window"
      />,
    );
    const options = screen.getByTestId("draft-local-branches");
    expect(options.textContent).toContain("Unfinished subject");
    expect(options.textContent).not.toContain("Another account");
    expect(options.textContent).not.toContain("Already saved");
    expect(saveDraft).not.toHaveBeenCalled();
    fireEvent.click(options.querySelector("button")!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(saveDraft).toHaveBeenCalledTimes(1);
    const body = vi.mocked(saveDraft).mock.calls[0][0];
    expect(body.uid).toBeUndefined();
    expect(body.subject).toBe("Unfinished subject");
    expect(localStorage.getItem(key)).toBe(JSON.stringify(branch));
  });

  it("warns before unload only while edits are unsaved", async () => {
    vi.useFakeTimers();
    render(
      <WebmailComposeDock isOpen onClose={vi.fn()} initialTo={["a@x.test"]} />,
    );

    const clean = beforeUnloadEvent();
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Unsaved subject" },
    });
    const dirty = beforeUnloadEvent();
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    await act(async () => {});
    expect(saveDraft).toHaveBeenCalledTimes(1);

    const saved = beforeUnloadEvent();
    window.dispatchEvent(saved);
    expect(saved.defaultPrevented).toBe(false);
  });

  it("saves 800ms after the last keystroke, not 2s", async () => {
    vi.useFakeTimers();
    render(<WebmailComposeDock isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Debounce" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(saveDraft).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(saveDraft).toHaveBeenCalledTimes(1);
  });

  it("keeps the workbench and popout new drafts in separate slots (F13)", async () => {
    vi.useFakeTimers();
    const main = render(<WebmailComposeDock isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Main draft" },
    });
    expect(window.localStorage.getItem(`${BASE}:new`)).toContain("Main draft");
    main.unmount();

    render(
      <WebmailComposeDock isOpen onClose={vi.fn()} composerId="popout-1" />,
    );
    // A popout composer must not restore (and later overwrite) the workbench draft.
    expect(
      (screen.getByTestId("compose-subject-input") as HTMLInputElement).value,
    ).toBe("");
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Popout draft" },
    });
    expect(window.localStorage.getItem(`${BASE}:new:popout-1`)).toContain(
      "Popout draft",
    );
    expect(window.localStorage.getItem(`${BASE}:new`)).toContain("Main draft");
  });

  it("moves the stash to the uid+validity slot after the first save (F13)", async () => {
    vi.useFakeTimers();
    render(<WebmailComposeDock isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: "Saved draft" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    await act(async () => {});
    expect(window.localStorage.getItem(`${BASE}:draft:42:7`)).toContain(
      "Saved draft",
    );
    expect(window.localStorage.getItem(`${BASE}:new`)).toBeNull();
  });
});
