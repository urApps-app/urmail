import { StrictMode, useState } from "react";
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
  sendMessage,
  cancelScheduledSend,
  scheduleSend,
  listScheduledSends,
  mailboxRequest,
  saveDraft,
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
    getSendReceiptByRequestKey: vi.fn().mockResolvedValue(null),
    mailboxRequest: vi.fn().mockResolvedValue({ tasks: [] }),
    cancelScheduledSend: vi.fn(),
    scheduleSend: vi.fn(),
    listScheduledSends: vi.fn(),
    saveDraft: vi
      .fn()
      .mockResolvedValue({ saved: true, uid: 999, uid_validity: 1 }),
    sendMessage: vi.fn().mockResolvedValue({ sent: true }),
  };
});

beforeEach(() => {
  setMailboxSession(
    {
      token: "compose-session",
      address: "reader@example.test",
      expires_at: "2099-01-01T00:00:00Z",
    },
    false,
  );
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.mocked(saveDraft).mockClear();
  vi.mocked(sendMessage).mockClear();
  vi.mocked(saveDraft).mockResolvedValue({
    saved: true,
    uid: 999,
    uid_validity: 1,
    folder: "Drafts",
    name_enc: "b64.RHJhZnRz",
  });
  vi.mocked(sendMessage).mockResolvedValue({ sent: true } as never);
});

describe("WebmailComposeDock", () => {
  it("sends the verified reply reference to the AI task and applies the suggestion only on adoption", async () => {
    const request = vi.mocked(mailboxRequest);
    request.mockImplementation(async (path) => {
      if (path.endsWith("/tasks"))
        return {
          tasks: [
            {
              task: "draft@1",
              app: "provider",
              delegated: true,
              cloud_consent: true,
            },
          ],
        };
      if (path.endsWith("/tasks/draft@1"))
        return {
          status: "completed",
          result: { subject: "Suggested subject", body: "Hello <member>" },
        };
      throw new Error("unexpected path");
    });
    try {
      render(
        <WebmailComposeDock
          isOpen
          onClose={vi.fn()}
          initialSubject="Original subject"
          initialText="My notes"
          aiSource={{ folder_enc: "b64.SU5CT1g", uid: 7, uid_validity: 9 }}
        />,
      );
      const aiToggle = await screen.findByTestId("compose-ai-toggle");
      fireEvent.click(aiToggle);
      fireEvent.click(await screen.findByText("workspace.ai.run"));
      await screen.findByText("Hello <member>");
      expect(request).toHaveBeenCalledWith(
        expect.stringContaining("/tasks/draft@1"),
        expect.objectContaining({
          body: expect.objectContaining({
            draft: "My notes",
            message: { folder: "INBOX", uid: 7, uid_validity: 9 },
          }),
        }),
      );
      expect(
        (screen.getByTestId("compose-subject-input") as HTMLInputElement).value,
      ).toBe("Original subject");
      fireEvent.click(screen.getByText("workspace.ai.adopt"));
      await waitFor(() =>
        expect(
          (screen.getByTestId("compose-subject-input") as HTMLInputElement)
            .value,
        ).toBe("Suggested subject"),
      );
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      request.mockReset().mockResolvedValue({ tasks: [] });
    }
  });

  it("converts entered email into recipient chip on Enter", () => {
    render(<WebmailComposeDock isOpen={true} onClose={vi.fn()} />);

    const toInput = screen.getByTestId("compose-to-input");
    fireEvent.change(toInput, { target: { value: "test@example.com" } });
    fireEvent.keyDown(toInput, { key: "Enter", code: "Enter" });

    expect(screen.getByTestId("recipient-pill-test@example.com")).toBeTruthy();
  });

  it("blocks attachments exceeding 5MB single file limit", () => {
    render(<WebmailComposeDock isOpen={true} onClose={vi.fn()} />);

    const fileInput = screen.getByTestId("compose-file-input");
    const oversizedFile = new File(["dummy".repeat(1024 * 1024)], "huge.pdf", {
      type: "application/pdf",
    });
    Object.defineProperty(oversizedFile, "size", { value: 6 * 1024 * 1024 });

    fireEvent.change(fileInput, { target: { files: [oversizedFile] } });

    expect(screen.getByTestId("attachment-error-notice")).toBeTruthy();
    const sendBtn = screen.getByTestId("compose-send-button");
    expect(sendBtn.hasAttribute("disabled")).toBe(true);
  });

  it("shows undo toast after sending", () => {
    render(
      <WebmailComposeDock
        isOpen={true}
        onClose={vi.fn()}
        initialTo={["client@example.com"]}
        initialSubject="Contract Attached"
      />,
    );

    const sendBtn = screen.getByTestId("compose-send-button");
    fireEvent.click(sendBtn);

    expect(screen.getByTestId("undo-send-toast")).toBeTruthy();
    expect(screen.getByTestId("undo-send-button")).toBeTruthy();
  });

  it("sends in_reply_to when the dock is opened for a reply/forward", async () => {
    vi.useFakeTimers();
    try {
      render(
        <WebmailComposeDock
          isOpen={true}
          onClose={vi.fn()}
          initialTo={["alice@example.com"]}
          initialSubject="Re: Hello"
          inReplyTo="<original@example.test>"
        />,
      );

      fireEvent.change(screen.getByTestId("compose-to-input"), {
        target: { value: "alice@example.com" },
      });
      fireEvent.click(screen.getByTestId("compose-send-button"));

      // The 10-second undo buffer gates the real send call.
      await vi.advanceTimersByTimeAsync(10_000);

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const body = vi.mocked(sendMessage).mock.calls[0][0];
      expect(body.in_reply_to).toBe("<original@example.test>");
    } finally {
      vi.useRealTimers();
    }
  });

  it("omits in_reply_to when no prop is passed (fresh compose; forward also opens without it)", async () => {
    vi.useFakeTimers();
    try {
      render(
        <WebmailComposeDock
          isOpen={true}
          onClose={vi.fn()}
          initialTo={["bob@example.com"]}
        />,
      );

      fireEvent.click(screen.getByTestId("compose-send-button"));

      await vi.advanceTimersByTimeAsync(10_000);

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const body = vi.mocked(sendMessage).mock.calls[0][0];
      expect(body.in_reply_to).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  // Reopening the mailbox's local draft preserves the original Message-ID
  // when the draft was created as a reply.
  const persistDraftAndReopen = (props: {
    initialTo: string[];
    initialSubject: string;
    initialHtml?: string;
    initialText?: string;
    inReplyTo?: string;
  }) => {
    const first = render(
      <WebmailComposeDock isOpen={true} onClose={vi.fn()} {...props} />,
    );
    // Any edit writes the draft payload that a reload would keep. The value
    // must differ from the initial one, or React skips the change event.
    fireEvent.change(screen.getByTestId("compose-subject-input"), {
      target: { value: `${props.initialSubject} ` },
    });
    first.unmount();
    // Reopen compose the way the workbench does after a reload: no props, so
    // useDebouncedDraft restores the stored draft.
    render(<WebmailComposeDock isOpen={true} onClose={vi.fn()} />);
  };

  it("keeps in_reply_to when a saved reply draft is resumed and sent", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(sendMessage).mockClear();
      persistDraftAndReopen({
        initialTo: ["alice@example.com"],
        initialSubject: "Re: Hello",
        initialHtml: "<p>thank you</p>",
        inReplyTo: "<original@example.test>",
      });

      fireEvent.click(screen.getByTestId("compose-send-button"));
      await vi.advanceTimersByTimeAsync(10_000);

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const body = vi.mocked(sendMessage).mock.calls[0][0];
      expect(body.in_reply_to).toBe("<original@example.test>");
    } finally {
      vi.useRealTimers();
    }
  });

  it("omits in_reply_to when a saved forward draft is resumed and sent", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(sendMessage).mockClear();
      persistDraftAndReopen({
        initialTo: ["carol@example.com"],
        initialSubject: "Fwd: Hello",
        initialHtml: "<p>forwarded body</p>",
      });

      fireEvent.click(screen.getByTestId("compose-send-button"));
      await vi.advanceTimersByTimeAsync(10_000);

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const body = vi.mocked(sendMessage).mock.calls[0][0];
      expect(body.in_reply_to).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("omits in_reply_to when a fresh draft is resumed and sent", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(sendMessage).mockClear();
      persistDraftAndReopen({
        initialTo: ["bob@example.com"],
        initialSubject: "Status update",
        initialText: "plain body",
      });

      fireEvent.click(screen.getByTestId("compose-send-button"));
      await vi.advanceTimersByTimeAsync(10_000);

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const body = vi.mocked(sendMessage).mock.calls[0][0];
      expect(body.in_reply_to).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders quoted content with blockquote when initialHtml is provided (DEF-5)", () => {
    const quotedHtml = `<p><br></p><div class="urmail-quoted-message"><p>On Nov 8, 2026, Alice wrote:</p><blockquote style="border-left: 2px solid #ccc; padding-left: 8px; margin-left: 8px;"><p>Hello original email</p></blockquote></div>`;
    render(
      <WebmailComposeDock
        isOpen={true}
        onClose={vi.fn()}
        initialTo={["alice@example.com"]}
        initialSubject="Re: Hello"
        initialHtml={quotedHtml}
      />,
    );

    const blockquotes = document.querySelectorAll("blockquote");
    expect(blockquotes.length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("Hello original email");
  });
});

describe("draft autosave failure visibility", () => {
  it("shows a visible failure notice and never the saved label when autosave fails", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(saveDraft).mockClear();
      vi.mocked(saveDraft).mockRejectedValueOnce(new Error("503"));
      render(<WebmailComposeDock isOpen={true} onClose={vi.fn()} />);

      fireEvent.change(screen.getByTestId("compose-subject-input"), {
        target: { value: "Visibility check" },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });

      expect(screen.getByTestId("draft-save-error-notice")).toBeTruthy();
      expect(
        screen.getByTestId("draft-save-error-notice").textContent,
      ).toContain("webmail_next.draft_save_failed");
      // The retry entry rides on the failure notice (REVIEW-UX-002).
      expect(screen.getByTestId("draft-save-retry")).toBeTruthy();
      // The 503-class failure must not be presented as a server save.
      expect(screen.queryByTestId("draft-status-indicator")).toBeNull();
      // No retry storm: exactly one autosave attempt for one debounced edit.
      expect(saveDraft).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the failure notice and shows the saved label after a later successful save", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(saveDraft).mockClear();
      vi.mocked(saveDraft)
        .mockRejectedValueOnce(new Error("503"))
        .mockResolvedValueOnce({
          saved: true,
          uid: 7,
          uid_validity: 1,
          folder: "Drafts",
          name_enc: "s5a-visibility",
        });
      render(<WebmailComposeDock isOpen={true} onClose={vi.fn()} />);

      fireEvent.change(screen.getByTestId("compose-subject-input"), {
        target: { value: "First attempt" },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(screen.getByTestId("draft-save-error-notice")).toBeTruthy();

      fireEvent.change(screen.getByTestId("compose-subject-input"), {
        target: { value: "First attempt, edited" },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });

      expect(screen.queryByTestId("draft-save-error-notice")).toBeNull();
      expect(
        screen.getByTestId("draft-status-indicator").textContent,
      ).toContain("webmail_next.draft_saved");
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks a restored draft without a server uid as local only, then auto-saves it once", async () => {
    localStorage.setItem(
      "urmail.webmail.active_draft:reader@example.test",
      JSON.stringify({
        to: ["partner@example.test"],
        subject: "Restored draft",
        text: "body text",
      }),
    );
    render(<WebmailComposeDock isOpen={true} onClose={vi.fn()} />);
    // The restore flush pushes the stashed draft to the server immediately
    // (REVIEW-UX-002), so the local-only state resolves to saved.
    await waitFor(() =>
      expect(
        screen.getByTestId("draft-status-indicator").textContent,
      ).toContain("webmail_next.draft_saved"),
    );
    expect(saveDraft).toHaveBeenCalledTimes(1);
    const body = vi.mocked(saveDraft).mock.calls[0][0];
    expect(body.subject).toBe("Restored draft");
    expect(body.to).toEqual(["partner@example.test"]);
  });

  it("shows a retry entry when the draft save fails and re-saves on click", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(saveDraft).mockRejectedValueOnce(
        Object.assign(new Error("503"), { status: 503 }),
      );
      render(<WebmailComposeDock isOpen={true} onClose={vi.fn()} />);
      fireEvent.change(screen.getByTestId("compose-subject-input"), {
        target: { value: "Persist me" },
      });
      // The 2s debounce gates the server save.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100);
      });
      expect(saveDraft).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByTestId("draft-save-error-notice")).toBeTruthy();
      const retry = screen.getByTestId("draft-save-retry");
      fireEvent.click(retry);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(saveDraft).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId("draft-save-error-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows failure instead of success when send rejects (503), keeps the draft and retries", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(sendMessage).mockRejectedValueOnce(
        Object.assign(new Error("503"), { status: 503 }),
      );
      const onClose = vi.fn();
      render(
        <WebmailComposeDock
          isOpen={true}
          onClose={onClose}
          initialTo={["a@b.test"]}
          initialSubject="Hello"
        />,
      );
      fireEvent.click(screen.getByTestId("compose-send-button"));
      // Undo window must NOT claim success before the API resolves.
      expect(screen.queryByTestId("send-sent-toast")).toBeNull();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // Failure: no sent toast, dock stays open, explicit retry entry.
      expect(screen.queryByTestId("send-sent-toast")).toBeNull();
      expect(screen.getByTestId("send-unconfirmed-toast")).toBeTruthy();
      expect(screen.getByTestId("send-retry-button")).toBeTruthy();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByTestId("compose-send-button")).toBeTruthy();
      // Retry send succeeds → success toast + close.
      fireEvent.click(screen.getByTestId("send-retry-button"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(vi.mocked(sendMessage).mock.calls[1]).toEqual(
        vi.mocked(sendMessage).mock.calls[0],
      );
      expect(screen.getByTestId("send-sent-toast")).toBeTruthy();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("compose focus management (REVIEW-UIUX-016)", () => {
  afterEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  function ConditionalDock() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button data-testid="actual-launcher" onClick={() => setOpen(true)}>
          Write
        </button>
        <button data-testid="other-control">Other</button>
        {open && (
          <WebmailComposeDock
            isOpen
            undoDelaySeconds={0}
            onClose={() => setOpen(false)}
            onMinimizeToTray={() => setOpen(false)}
          />
        )}
      </>
    );
  }

  async function launchConditional() {
    render(
      <StrictMode>
        <ConditionalDock />
      </StrictMode>,
    );
    const trigger = screen.getByTestId("actual-launcher");
    trigger.focus();
    fireEvent.click(trigger);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByTestId("compose-to-input"),
      ),
    );
    return trigger;
  }

  it.each(["escape", "close"])(
    "returns focus on %s when the workbench unmounts the dock",
    async (method) => {
      const trigger = await launchConditional();
      const subject = screen.getByTestId("compose-subject-input");
      fireEvent.change(subject, { target: { value: "Draft" } });
      if (method === "escape") fireEvent.keyDown(subject, { key: "Escape" });
      else fireEvent.click(screen.getByTestId("compose-close-button"));
      await waitFor(() =>
        expect(screen.queryByTestId("webmail-compose-dock")).toBeNull(),
      );
      await waitFor(() =>
        expect(document.activeElement === trigger).toBe(true),
      );
      expect(saveDraft).toHaveBeenCalledTimes(1);
      expect(sendMessage).not.toHaveBeenCalled();
    },
  );

  it.each(["route", "other", "dialog", "minimize", "send"])(
    "does not reclaim focus on %s",
    async (mode) => {
      const trigger = await launchConditional();
      const other = screen.getByTestId("other-control");
      const previous = window.location.href;
      const restore = vi.spyOn(trigger, "focus");
      try {
        if (mode === "send") {
          const input = screen.getByTestId("compose-to-input");
          fireEvent.change(input, { target: { value: "friend@example.test" } });
          fireEvent.keyDown(input, { key: "Enter" });
          fireEvent.click(screen.getByTestId("compose-send-button"));
          await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
        } else if (mode === "minimize") {
          fireEvent.click(
            screen.getByRole("button", { name: "webmail_next.minimize" }),
          );
        } else {
          let finish!: () => void;
          vi.mocked(saveDraft).mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                finish = () =>
                  resolve({
                    saved: true,
                    uid: 991,
                    uid_validity: 1,
                    folder: "Drafts",
                    name_enc: "Drafts",
                  });
              }),
          );
          fireEvent.change(screen.getByTestId("compose-subject-input"), {
            target: { value: "Draft" },
          });
          fireEvent.click(screen.getByTestId("compose-close-button"));
          await waitFor(() => expect(finish).toBeDefined());
          if (mode === "route")
            window.history.replaceState(null, "", "?other-route");
          if (mode === "other") other.focus();
          if (mode === "dialog") other.setAttribute("aria-modal", "true");
          await act(async () => {
            finish();
          });
        }
        await waitFor(() =>
          expect(screen.queryByTestId("webmail-compose-dock")).toBeNull(),
        );
        await act(async () => {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
        });
        expect(restore).not.toHaveBeenCalled();
        if (mode === "other") expect(document.activeElement).toBe(other);
      } finally {
        restore.mockRestore();
        window.history.replaceState(null, "", previous);
      }
    },
  );

  it("moves focus into the To field when the dock opens", async () => {
    const { waitFor } = await import("@testing-library/react");
    render(<WebmailComposeDock isOpen={true} onClose={vi.fn()} />);
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("data-testid")).toBe(
        "compose-to-input",
      );
    });
  });

  it("keeps an accessible name on the recipient input after a chip exists", () => {
    render(<WebmailComposeDock isOpen={true} onClose={vi.fn()} />);
    const toInput = screen.getByTestId("compose-to-input");
    fireEvent.change(toInput, { target: { value: "a@b.test" } });
    fireEvent.keyDown(toInput, { key: "Enter", code: "Enter" });
    expect(screen.getByTestId("recipient-pill-a@b.test")).toBeTruthy();
    const input = screen.getByTestId("compose-to-input") as HTMLInputElement;
    expect(input.getAttribute("aria-label")).toBe("page.webmail.compose_to");
  });

  it("returns focus to the opener when the dock closes after send", async () => {
    vi.useFakeTimers();
    try {
      const container = render(
        <>
          <button type="button" data-testid="opener">
            Compose
          </button>
          <WebmailComposeDock isOpen={false} onClose={() => {}} />
        </>,
      );
      // The opener holds focus before the user opens the dock (production:
      // the Compose button). Opening records it for the close-time restore.
      const opener = screen.getByTestId("opener");
      opener.focus();
      expect(document.activeElement).toBe(opener);
      const openTree = (
        <>
          <button type="button" data-testid="opener">
            Compose
          </button>
          <WebmailComposeDock
            isOpen={true}
            onClose={() => {}}
            initialTo={["c@d.test"]}
          />
        </>
      );
      const closedTree = (
        <>
          <button type="button" data-testid="opener">
            Compose
          </button>
          <WebmailComposeDock isOpen={false} onClose={() => {}} />
        </>
      );
      container.rerender(openTree);
      // Dock opening moves focus into the form (REVIEW-UIUX-016 ①).
      await vi.advanceTimersByTimeAsync(50);
      expect(document.activeElement?.getAttribute("data-testid")).toBe(
        "compose-to-input",
      );
      // Closing (e.g. after send) returns focus to the opener anchor
      // (REVIEW-UIUX-016 ③) instead of stranding it on a hidden button.
      container.rerender(closedTree);
      await vi.advanceTimersByTimeAsync(0);
      expect(document.activeElement?.getAttribute("data-testid")).toBe(
        "opener",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("draft saved-at clock shape (REVIEW-UIUX-014 QA pr164)", () => {
  afterEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  it("renders the saved-at hint in h23 shape, never locale-default 12h", async () => {
    vi.useFakeTimers();
    try {
      // Fix the fake system clock so the expected h23 string is exact.
      vi.setSystemTime(new Date(2026, 10, 27, 15, 4, 5));
      render(<WebmailComposeDock isOpen={true} onClose={vi.fn()} />);
      fireEvent.change(screen.getByTestId("compose-subject-input"), {
        target: { value: "Clock shape" },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const indicator = screen.getByTestId("draft-status-indicator")
        .textContent as string;
      // h23 shape "HH:MM:SS" — the saved-at hint must not fall back to the
      // locale default (en-US would render "3:04:05 PM" here).
      expect(indicator).toMatch(
        /^webmail_next\.draft_saved \d{2}:\d{2}:\d{2}$/,
      );
      expect(indicator).not.toMatch(/AM|PM/);
      // Hour 15 pins h23 (the 12h locale default would show 3 with PM).
      expect(indicator).toMatch(/15:04:\d{2}/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("notifies onMailChanged after draft save succeeds", async () => {
    vi.useFakeTimers();
    try {
      const onMailChanged = vi.fn();
      render(
        <WebmailComposeDock
          isOpen={true}
          onClose={vi.fn()}
          onMailChanged={onMailChanged}
        />,
      );
      fireEvent.change(screen.getByTestId("compose-subject-input"), {
        target: { value: "Notify list" },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100);
      });
      expect(onMailChanged).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists external source accounts in the sender selector and sends via onSendExternal", async () => {
    const extAccount: SourceAccount = {
      source: { plugin_id: "sample-plugin", id: "mail", name: "Sample" },
      id: "ext-1",
      email: "ext@other.test",
    };
    const extKey = sourceAccountKey(extAccount);
    const onSendExternal = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <WebmailComposeDock
        isOpen={true}
        onClose={onClose}
        initialFrom={extKey}
        initialTo={["dest@example.test"]}
        initialSubject="External subject"
        initialText="External body"
        externalAccounts={[extAccount]}
        defaultExternalAccountKey={extKey}
        onSendExternal={onSendExternal}
      />,
    );

    const select = screen.getByTestId(
      "compose-from-select",
    ) as HTMLSelectElement;
    expect(select.value).toBe(extKey);
    expect(
      Array.from(select.options).some((opt) => opt.text === "ext@other.test"),
    ).toBe(true);
    // Schedule send toggle is hidden for external accounts
    expect(screen.queryByTestId("compose-schedule-toggle")).toBeNull();

    fireEvent.click(screen.getByTestId("compose-send-button"));

    await waitFor(() => expect(onSendExternal).toHaveBeenCalledTimes(1));
    expect(onSendExternal).toHaveBeenCalledWith(
      extAccount,
      expect.objectContaining({
        to: ["dest@example.test"],
        subject: "External subject",
        text: "External body",
      }),
    );
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("uses responsive mobile classes and stops Escape propagation to parent window listeners", async () => {
    const onClose = vi.fn();
    const parentKeyDown = vi.fn();
    window.addEventListener("keydown", parentKeyDown);
    try {
      render(
        <WebmailComposeDock
          isOpen={true}
          onClose={onClose}
          initialTo={["dest@example.test"]}
        />,
      );

      const dock = screen.getByTestId("webmail-compose-dock");
      expect(dock.className).toContain("inset-x-2");
      expect(dock.className).toContain("sm:w-[580px]");
      expect(dock.className).toContain("max-w-full");

      fireEvent.click(screen.getByTestId("compose-schedule-toggle"));
      const dateInput = document.querySelector<HTMLInputElement>(
        'input[type="datetime-local"]',
      );
      expect(dateInput).not.toBeNull();
      const expected = new Date(Date.now() + 60_000);
      const pad = (n: number) => String(n).padStart(2, "0");
      const localMin = `${expected.getFullYear()}-${pad(expected.getMonth() + 1)}-${pad(expected.getDate())}T${pad(expected.getHours())}:${pad(expected.getMinutes())}`;
      expect(dateInput?.min.slice(0, 13)).toBe(localMin.slice(0, 13));

      // First Escape dismisses schedule menu without closing dock (and marks defaultPrevented for workbench shortcuts)
      fireEvent.keyDown(window, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      expect(parentKeyDown).toHaveBeenCalledTimes(1);
      expect(parentKeyDown.mock.calls[0][0].defaultPrevented).toBe(true);
      parentKeyDown.mockClear();

      // Second Escape closes dock and stops propagation to parent listener
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(parentKeyDown).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", parentKeyDown);
    }
  });

  it("flushes the draft before popout and leaves the editor when save fails", async () => {
    // flushLatest saves twice; keep the draft identity stable across both.
    const savedDraft = {
      saved: true,
      uid: 15,
      uid_validity: 4,
      folder: "Drafts",
      name_enc: "Drafts",
    };
    vi.mocked(saveDraft).mockResolvedValue(savedDraft);
    const onClose = vi.fn();
    const navigated: string[] = [];
    const originalOpen = window.open;
    const makePopup = () => {
      const popup = {
        closed: false,
        opener: {} as Window | null,
        location: {
          replace: (url: string) => {
            navigated.push(String(url));
          },
        },
        close: vi.fn(function close(this: { closed: boolean }) {
          this.closed = true;
        }),
      };
      return popup;
    };
    window.open = vi.fn(() => makePopup() as unknown as Window);
    try {
      const view = render(
        <WebmailComposeDock
          isOpen
          onClose={onClose}
          initialTo={["a@x.test"]}
          initialSubject="Keep me"
          initialText="secret body"
        />,
      );
      fireEvent.click(screen.getByTestId("compose-popout-button"));
      await waitFor(() => expect(navigated).toHaveLength(1));
      // Q1 A / N1: compose windows get a unique target, never a shared name.
      expect(window.open).toHaveBeenCalledWith(
        "about:blank",
        expect.stringMatching(/^urmail-compose-/),
        expect.stringContaining("width=1024"),
      );
      // Q3 A: a real window marks itself so the shell can stay out.
      expect(navigated[0]).toContain(
        "/workspace/popout/compose?folder=Drafts&uid=15&uid_validity=4&window=1",
      );
      expect(navigated[0]).not.toContain("secret");
      expect(navigated[0]).not.toContain("token");
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(saveDraft).toHaveBeenCalledTimes(1);

      view.unmount();
      onClose.mockClear();
      navigated.length = 0;
      vi.mocked(saveDraft).mockReset();
      vi.mocked(saveDraft).mockRejectedValue(new Error("503"));
      const failingPopup = makePopup();
      window.open = vi.fn(() => failingPopup as unknown as Window);
      render(
        <WebmailComposeDock
          isOpen
          onClose={onClose}
          initialTo={["a@x.test"]}
          initialSubject="Keep me"
          initialText="secret body"
        />,
      );
      fireEvent.click(screen.getByTestId("compose-popout-button"));
      await waitFor(() => expect(failingPopup.close).toHaveBeenCalled());
      expect(navigated).toHaveLength(0);
      expect(onClose).not.toHaveBeenCalled();
      expect(
        (screen.getByTestId("compose-subject-input") as HTMLInputElement).value,
      ).toBe("Keep me");
    } finally {
      window.open = originalOpen;
    }
  });

  it("shows draft_unsaved instead of external-local-only notice for primary-account unsaved drafts (#51 #14)", () => {
    render(
      <WebmailComposeDock
        isOpen
        onClose={vi.fn()}
        initialSubject="Primary draft"
      />,
    );
    const status = screen.getByTestId("draft-status-indicator");
    expect(status.textContent).toBe("webmail_next.draft_unsaved");
    expect(status.textContent).not.toContain("draft_external_local_only");
  });
});

it("restores every copied address and normalizes display names before sending", async () => {
  const onSendExternal = vi.fn().mockResolvedValue(undefined);
  const account: SourceAccount = {
    source: { plugin_id: "example", id: "mail", name: "Mail" },
    id: "account",
    email: "sender@external.test",
  };
  const addr = sourceAccountKey(account);
  localStorage.setItem(
    "urmail.webmail.active_draft:reader@example.test:new",
    JSON.stringify({
      subject: "Draft",
      from: addr,
      to: ["Alice <alice@example.test>", "bob@example.test"],
      cc: ['"Doe, Jane" <jane@example.test>'],
      bcc: ["hidden@example.test"],
      text: "Body",
    }),
  );
  render(
    <WebmailComposeDock
      isOpen
      onClose={vi.fn()}
      externalAccounts={[account]}
      onSendExternal={onSendExternal}
    />,
  );
  expect(screen.getByTestId("compose-cc-input")).toBeTruthy();
  expect(screen.getByTestId("compose-bcc-input")).toBeTruthy();
  expect(
    screen.getByTestId("compose-popout-button").hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByTestId("compose-send-button"));
  await waitFor(() =>
    expect(onSendExternal).toHaveBeenCalledWith(
      account,
      expect.objectContaining({
        to: ["alice@example.test", "bob@example.test"],
        cc: ["jane@example.test"],
        bcc: ["hidden@example.test"],
      }),
    ),
  );
  expect(saveDraft).not.toHaveBeenCalled();
});

it("permits closing after a lost undo race without resending", async () => {
  const onClose = vi.fn();
  const item = {
    id: 5,
    status: "pending",
    send_at: new Date(Date.now() + 5000).toISOString(),
    draft_folder: "Drafts",
    draft_uid: 999,
    draft_uidvalidity: 1,
    attempts: 0,
    created_at: "",
    updated_at: "",
  };
  vi.mocked(scheduleSend).mockResolvedValueOnce(item);
  vi.mocked(cancelScheduledSend).mockRejectedValueOnce(
    new Error("submission started"),
  );
  vi.mocked(listScheduledSends).mockResolvedValueOnce({
    items: [{ ...item, status: "uncertain" }],
  });
  render(
    <WebmailComposeDock
      isOpen
      onClose={onClose}
      initialTo={["to@example.test"]}
      initialSubject="test"
      serverManagedUndo
      undoDelaySeconds={5}
    />,
  );
  fireEvent.click(screen.getByTestId("compose-send-button"));
  fireEvent.click(await screen.findByTestId("undo-send-button"));
  await screen.findByText("webmail_next.scheduled_status_uncertain");
  expect(screen.queryByTestId("undo-send-button")).toBeNull();
  fireEvent.click(screen.getByText("action.close"));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(sendMessage).not.toHaveBeenCalled();
});

it.each(["cancelled", "failed", "uncertain", "review", "held"])(
  "checks a recovered timed %s receipt without closing, discarding or submitting the draft",
  async (status) => {
    const id = "recovered-timer";
    const slot = "urmail.intent." + JSON.stringify(["reader@example.test", id]);
    const key = crypto.randomUUID();
    sessionStorage.setItem(
      slot,
      JSON.stringify({
        key,
        body: {
          draft_uid: 8,
          draft_uidvalidity: 3,
          send_at: "2030-01-01T00:00:00Z",
        },
      }),
    );
    const request = vi
      .mocked(mailboxRequest)
      .mockImplementation(async (path) =>
        path.includes("lookup=key")
          ? { items: [{ id: 22, draft_uid: 8, draft_uidvalidity: 3, status }] }
          : { tasks: [] },
      );
    const close = vi.fn();
    vi.mocked(scheduleSend).mockClear();
    render(
      <WebmailComposeDock
        isOpen
        composerId={id}
        onClose={close}
        initialSubject="Retain this subject"
      />,
    );
    fireEvent.click(await screen.findByTestId("send-retry-button"));
    const stopped = status === "cancelled" || status === "failed";
    await screen.findByText(
      stopped
        ? "webmail_next.schedule_stopped"
        : status === "review"
          ? "webmail_next.schedule_review_body"
          : "webmail_next.schedule_check_unknown",
    );
    expect(close).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith(
      expect.stringContaining("lookup=key"),
      expect.objectContaining({ idempotencyKey: key }),
    );
    expect(screen.getByDisplayValue("Retain this subject")).toBeTruthy();
    expect(scheduleSend).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(slot) === null).toBe(stopped);
    request.mockReset().mockResolvedValue({ tasks: [] });
  },
);

it("checks the original immediate schedule even when the connection no longer offers server-managed undo", async () => {
  const id = "existing-intent";
  const key = crypto.randomUUID();
  sessionStorage.setItem(
    "urmail.intent." + JSON.stringify(["reader@example.test", id]),
    JSON.stringify({
      key,
      body: { draft_uid: 8, draft_uidvalidity: 3, immediate: true },
    }),
  );
  const request = vi.mocked(mailboxRequest).mockImplementation(async (path) =>
    path.includes("lookup=key")
      ? {
          items: [
            { id: 22, draft_uid: 8, draft_uidvalidity: 3, status: "review" },
          ],
        }
      : { tasks: [] },
  );
  const close = vi.fn();
  render(
    <WebmailComposeDock
      isOpen
      composerId={id}
      onClose={close}
      initialTo={["alice@example.test"]}
      serverManagedUndo={false}
    />,
  );
  fireEvent.click(await screen.findByTestId("send-retry-button"));
  await screen.findByText("webmail_next.schedule_review_body");
  expect(close).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  request.mockReset().mockResolvedValue({ tasks: [] });
});

it("does not undo an accepted schedule using a replacement login", async () => {
  vi.mocked(cancelScheduledSend).mockClear();
  vi.mocked(scheduleSend).mockResolvedValueOnce({
    id: 29,
    status: "pending",
    attempts: 0,
    created_at: "",
    updated_at: "",
    draft_folder: "Drafts",
    draft_uid: 999,
    draft_uidvalidity: 1,
    send_at: new Date(Date.now() + 30000).toISOString(),
  });
  const close = vi.fn();
  render(
    <WebmailComposeDock
      isOpen
      initialTo={["to@example.test"]}
      initialSubject="Keep this message"
      onClose={close}
      serverManagedUndo
      undoDelaySeconds={30}
    />,
  );
  fireEvent.click(screen.getByTestId("compose-send-button"));
  const undo = await screen.findByTestId("undo-send-button");
  setMailboxSession(
    {
      token: "other",
      address: "other@example.test",
      expires_at: "2099-01-01T00:00:00Z",
    },
    false,
  );
  fireEvent.click(undo);
  await screen.findByText("webmail_next.send_login");
  expect(cancelScheduledSend).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("Keep this message")).toBeTruthy();
});
