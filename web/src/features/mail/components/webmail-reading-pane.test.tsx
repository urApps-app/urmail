import {
  render,
  act,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { WebmailReadingPane } from "./webmail-reading-pane";
import type { MessageDetail } from "@/features/mailbox/mailbox-api";
import { resetSanitizeWorkerForTests } from "@/features/mailbox/sanitize-html-mail-async";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { exists: () => true, language: "en" },
  }),
}));

afterEach(() => {
  resetSanitizeWorkerForTests(null);
  vi.restoreAllMocks();
  cleanup();
});

const mockMessage: MessageDetail = {
  uid: 101,
  subject: "Quarterly Financial Overview",
  from: [{ name: "Finance Director", email: "finance@company.com" }],
  to: [{ name: "Team", email: "team@company.com" }],
  date: "2026-11-06T14:30:00Z",
  flags: ["\\Seen"],
  size: 4096,
  html: "<p>Here is the quarterly summary <img data-blocked-src='https://tracker.com/pixel.png'/></p>",
  notes: ["remote_images_blocked"],
  authentication: {
    status: "pass",
    domain: "company.com",
    source: "urmail-receive-dkim",
    reason: "dkim_verified",
  },
  attachments: [
    {
      part_id: "2",
      filename: "Report_Q3.pdf",
      content_type: "application/pdf",
      size: 1024 * 500, // 500 KB
    },
  ],
};

describe("WebmailReadingPane", () => {
  it("starts the read timer only after HTML renders and restarts it after visibility returns", () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    try {
      const marked = vi.fn();
      render(
        <WebmailReadingPane
          message={{ ...mockMessage, flags: [] }}
          folderEnc="INBOX"
          readMarkDelay="5s"
          onVisibleRead={marked}
        />,
      );
      act(() => vi.advanceTimersByTime(6000));
      expect(marked).not.toHaveBeenCalled();
      fireEvent.load(screen.getByTestId("mail-html-frame"));
      act(() => vi.advanceTimersByTime(4900));
      hidden.mockReturnValue(true);
      fireEvent(document, new Event("visibilitychange"));
      act(() => vi.advanceTimersByTime(6000));
      expect(marked).not.toHaveBeenCalled();
      hidden.mockReturnValue(false);
      fireEvent(document, new Event("visibilitychange"));
      act(() => vi.advanceTimersByTime(5000));
      expect(marked).toHaveBeenCalledTimes(1);
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it("displays remote image blocked banner and reloads on click", () => {
    const onLoadRemoteImages = vi.fn();
    render(
      <WebmailReadingPane
        message={mockMessage}
        folderEnc="INBOX"
        onLoadRemoteImages={onLoadRemoteImages}
      />,
    );

    expect(screen.getByTestId("remote-images-banner")).toBeTruthy();
    const showBtn = screen.getByTestId("show-images-button");
    fireEvent.click(showBtn);
    expect(onLoadRemoteImages).toHaveBeenCalledWith(101);
  });

  it("marks instant read as soon as iframe DOM is interactive without waiting for image load", async () => {
    vi.useFakeTimers();
    const onVisibleRead = vi.fn();
    render(
      <WebmailReadingPane
        message={{ ...mockMessage, uid: 102, flags: [] }}
        folderEnc="INBOX"
        readMarkDelay="instant"
        onVisibleRead={onVisibleRead}
      />,
    );
    const frame = screen.getByTestId("mail-html-frame") as HTMLIFrameElement;
    const child = document.createElement("p");
    child.textContent = "body ready while images still loading";
    frame.contentDocument?.body.appendChild(child);

    await vi.advanceTimersByTimeAsync(100);
    expect(onVisibleRead).toHaveBeenCalledTimes(1);
    expect(onVisibleRead).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 102 }),
    );
    vi.useRealTimers();
  });

  it("renders a trusted receive-time DKIM result and its details", () => {
    render(<WebmailReadingPane message={mockMessage} folderEnc="INBOX" />);

    const badgeBtn = screen.getByTestId("security-badge-button");
    expect(badgeBtn).toBeTruthy();

    fireEvent.click(badgeBtn);
    expect(screen.getByTestId("security-details-popover")).toBeTruthy();
    expect(screen.getByText(/company\.com$/, { selector: "div" })).toBeTruthy();
  });

  it("opens neutral details without treating a low phishing score or sender header as authentication", () => {
    const { rerender } = render(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          authentication: {
            status: "pass",
            source: "sender-header",
            reason: "dkim_verified",
          },
          risk_level: "low",
        }}
        folderEnc="INBOX"
      />,
    );
    const details = screen.getByRole("button", {
      name: "page.webmail.auth_details",
    });
    expect(details.className).not.toMatch(/destructive|emerald/);
    expect(
      screen.queryByText("page.webmail.auth_reason_receive_proof_missing"),
    ).toBeNull();
    fireEvent.click(details);
    expect(
      screen.getByText("page.webmail.auth_reason_receive_proof_missing"),
    ).toBeTruthy();
    expect(screen.queryByText("page.webmail.auth_dkim_pass")).toBeNull();
    rerender(
      <WebmailReadingPane
        message={{ ...mockMessage, uid: 200, authentication: undefined }}
        folderEnc="INBOX"
      />,
    );
    expect(
      screen
        .getByRole("button", { name: "page.webmail.auth_details" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("shows receiver verification failures and invalid evidence in the reading pane", () => {
    const { rerender } = render(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          authentication: {
            source: "urmail-receive-dkim",
            status: "fail",
            reason: "dkim_verification_failed",
          },
        }}
        folderEnc="INBOX"
      />,
    );
    expect(
      screen.getByRole("button", { name: "page.webmail.auth_dkim_fail" })
        .className,
    ).toContain("text-destructive");
    rerender(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          authentication: {
            status: "unknown",
            reason: "receive_proof_content_changed",
          },
        }}
        folderEnc="INBOX"
      />,
    );
    expect(
      screen.getByRole("button", {
        name: "page.webmail.auth_reason_receive_proof_content_changed",
      }).className,
    ).toContain("text-destructive");
  });

  it("renders a localised attachments heading and a spec-sized plain-text body", () => {
    render(
      <WebmailReadingPane
        message={{ ...mockMessage, html: undefined, text: "Plain body text" }}
        folderEnc="INBOX"
      />,
    );

    // Heading is localised, never hardcoded English.
    expect(screen.getByText("webmail_next.attachments_count")).toBeTruthy();
    // Plain-text body uses Vellum Editorial stationery rhythm: 15px / 1.78 / 68ch, selectable.
    const pre = screen.getByTestId("mail-body-container").querySelector("pre");
    expect(pre?.className).toContain("text-[15px]");
    expect(pre?.className).toContain("leading-[1.78]");
    expect(pre?.className).toContain("max-w-[68ch]");
    expect(screen.getByTestId("mail-body-container").className).toContain(
      "select-text",
    );
  });

  it("renders attachment cards and handles download trigger", async () => {
    const mailboxApi = await import("@/features/mailbox/mailbox-api");
    const dlSpy = vi
      .spyOn(mailboxApi, "downloadAttachment")
      .mockResolvedValue(undefined);
    render(<WebmailReadingPane message={mockMessage} folderEnc="INBOX" />);

    expect(screen.getByTestId("attachment-card-2")).toBeTruthy();
    expect(screen.getByText("Report_Q3.pdf")).toBeTruthy();
    const downloadBtn = screen.getByTestId("download-attachment-2");
    fireEvent.click(downloadBtn);
    await waitFor(() => {
      expect(dlSpy).toHaveBeenCalledWith(
        "INBOX",
        101,
        "2",
        "Report_Q3.pdf",
        undefined,
      );
    });
  });

  it("handles instant add sender to contacts with toast and cache invalidation", async () => {
    const peopleApi = await import("@/features/mailbox/mailbox-people-api");
    const { QueryClient, QueryClientProvider } =
      await import("@tanstack/react-query");
    vi.spyOn(peopleApi, "peopleContacts").mockResolvedValue({
      contacts: [],
      next_cursor: 0,
    });
    vi.spyOn(peopleApi, "savePeopleContact").mockResolvedValue({
      id: 99,
      addressbook_id: 1,
      version: 1,
      display_name: "Finance Director",
      given_name: "",
      family_name: "",
      emails: [{ address: "finance@company.com", label: "work" }],
      phones: [],
      note: "",
    });
    const client = new QueryClient();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    const onOpenContacts = vi.fn();

    render(
      <QueryClientProvider client={client}>
        <WebmailReadingPane
          message={mockMessage}
          folderEnc="INBOX"
          onOpenContacts={onOpenContacts}
        />
      </QueryClientProvider>,
    );

    const addContactBtn = screen.getByTestId("btn-add-contact");
    expect(addContactBtn).toBeTruthy();

    fireEvent.click(addContactBtn);

    await waitFor(() => {
      expect(peopleApi.savePeopleContact).toHaveBeenCalledWith({
        display_name: "Finance Director",
        given_name: "",
        family_name: "",
        emails: [{ address: "finance@company.com", label: "work" }],
        phones: [],
        note: "",
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["people-contacts"],
      });
      expect(screen.getByTestId("btn-contact-saved-pill")).toBeTruthy();
      expect(screen.getByTestId("contact-saved-toast")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("contact-saved-toast-link"));
    expect(onOpenContacts).toHaveBeenCalledWith("finance@company.com");
  });

  it("shows clickable saved-contact pill when sender already exists in contacts", async () => {
    const peopleApi = await import("@/features/mailbox/mailbox-people-api");
    vi.spyOn(peopleApi, "peopleContacts").mockResolvedValue({
      contacts: [
        {
          id: 55,
          addressbook_id: 1,
          version: 1,
          display_name: "Finance Director",
          given_name: "",
          family_name: "",
          emails: [{ address: "FINANCE@COMPANY.COM", label: "work" }],
          phones: [],
          note: "",
        },
      ],
      next_cursor: 0,
    });
    const onOpenContacts = vi.fn();

    render(
      <WebmailReadingPane
        message={mockMessage}
        folderEnc="INBOX"
        onOpenContacts={onOpenContacts}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("btn-contact-saved-pill")).toBeTruthy();
    });
    expect(screen.queryByTestId("btn-add-contact")).toBeNull();

    fireEvent.click(screen.getByTestId("btn-contact-saved-pill"));
    expect(onOpenContacts).toHaveBeenCalledWith("finance@company.com");
  });

  it("shows an error alert when saving sender to contacts fails", async () => {
    const peopleApi = await import("@/features/mailbox/mailbox-people-api");
    vi.spyOn(peopleApi, "peopleContacts").mockResolvedValue({
      contacts: [],
      next_cursor: 0,
    });
    vi.spyOn(peopleApi, "savePeopleContact").mockRejectedValue(
      new Error("Network error"),
    );

    render(<WebmailReadingPane message={mockMessage} folderEnc="INBOX" />);

    fireEvent.click(screen.getByTestId("btn-add-contact"));

    await waitFor(() => {
      expect(screen.getByTestId("contact-save-error")).toBeTruthy();
    });
    expect(screen.getByTestId("btn-add-contact")).toBeTruthy();
  });

  it("renders the ICS RSVP slot without a double outer border in both single-message and thread-stack views", async () => {
    const { QueryClient, QueryClientProvider } =
      await import("@tanstack/react-query");
    const { MemoryRouter } = await import("react-router-dom");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          source_digest: "abc",
          verification: "verified",
          verification_reason: "",
          method: "REQUEST",
          uid: "evt-1",
          sequence: 0,
          organizer: "org@company.com",
          from: "org@company.com",
          recipient: "me@company.com",
          recurrence_id: "",
          event: {
            summary: "Roadmap Sync",
            description: "",
            location: "Room A",
            starts_at: "2026-12-05T10:00:00Z",
            ends_at: "2026-12-05T11:00:00Z",
            timezone: "UTC",
            all_day: false,
            rrule: "",
          },
          linked_event: null,
          actions: ["accept"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    try {
      const icsMessage: MessageDetail = {
        ...mockMessage,
        uid: 301,
        uid_validity: 7,
        attachments: [
          {
            part_id: "3",
            filename: "invite.ics",
            content_type: "text/calendar",
            size: 512,
          },
        ],
      };

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      const { rerender } = render(
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <WebmailReadingPane message={icsMessage} folderEnc="INBOX" />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      const wrapper = screen.getByTestId("reading-ics-rsvp-card");
      expect(wrapper.className).not.toContain("border");
      expect(wrapper.className).toContain("empty:hidden");

      await waitFor(() => {
        expect(screen.getByText("Roadmap Sync")).toBeTruthy();
      });

      rerender(
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <WebmailReadingPane
              message={icsMessage}
              folderEnc="INBOX"
              threadMembers={[
                {
                  uid: 300,
                  subject: "Earlier",
                  from: [{ name: "Other", email: "other@company.com" }],
                  date: "2026-12-04T09:00:00Z",
                  flags: [],
                  size: 100,
                  folder: "INBOX",
                  folder_enc: "INBOX",
                },
                {
                  uid: 301,
                  subject: "Roadmap Sync",
                  from: [{ name: "Org", email: "org@company.com" }],
                  date: "2026-12-04T10:00:00Z",
                  flags: [],
                  size: 200,
                  folder: "INBOX",
                  folder_enc: "INBOX",
                },
              ]}
              threadExpandedKey="INBOX:301"
            />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      expect(screen.getByTestId("reading-ics-rsvp-card")).toBeTruthy();
      expect(screen.getByText("Roadmap Sync")).toBeTruthy();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("handles malformed/corrupted message objects safely without crashing", () => {
    // Malformed message with missing flags, notes, from, date, subject
    const malformedMessage = {
      uid: 999,
      size: 0,
    } as unknown as MessageDetail;

    render(<WebmailReadingPane message={malformedMessage} folderEnc="INBOX" />);

    expect(screen.getByTestId("webmail-reading-pane")).toBeTruthy();
    expect(screen.getByText("webmail_next.no_subject")).toBeTruthy();
  });

  it("shows the manual load bar for server note remote_images_blocked when the image was removed", () => {
    const serverMessage: MessageDetail = {
      ...mockMessage,
      html: "<p>Here is the quarterly summary</p>",
      notes: ["remote_images_blocked"],
    };

    render(<WebmailReadingPane message={serverMessage} folderEnc="INBOX" />);

    expect(screen.getByTestId("remote-images-banner")).toBeTruthy();
    expect(screen.getByTestId("show-images-button")).toBeTruthy();
    const frame = screen.getByTestId("mail-html-frame");
    const srcDoc = frame.getAttribute("srcDoc") ?? "";
    expect(srcDoc).not.toContain("tracker.com");
    expect(srcDoc).not.toContain("data-blocked-src");
    expect(srcDoc).toContain("quarterly summary");
  });

  it("does not show remote images banner when isGlobalRemoteImagesAllowed is true", () => {
    render(
      <WebmailReadingPane
        message={mockMessage}
        folderEnc="INBOX"
        isGlobalRemoteImagesAllowed={true}
      />,
    );

    expect(screen.queryByTestId("remote-images-banner")).toBeNull();
    const frame = screen.getByTestId("mail-html-frame");
    // iframe srcDoc should allow remote image
    expect(frame.getAttribute("srcDoc")).toContain(
      "https://tracker.com/pixel.png",
    );
  });

  it("preserves manual consent even when isGlobalRemoteImagesAllowed is false (turning off global does not revoke manual)", () => {
    const { rerender } = render(
      <WebmailReadingPane
        message={mockMessage}
        folderEnc="INBOX"
        isGlobalRemoteImagesAllowed={true}
        isManualRemoteImagesAllowed={true}
      />,
    );

    expect(screen.queryByTestId("remote-images-banner")).toBeNull();

    // Rerender with global turned off, but manual remains true
    rerender(
      <WebmailReadingPane
        message={mockMessage}
        folderEnc="INBOX"
        isGlobalRemoteImagesAllowed={false}
        isManualRemoteImagesAllowed={true}
      />,
    );

    // Banner remains hidden, image remains allowed
    expect(screen.queryByTestId("remote-images-banner")).toBeNull();
    const frame = screen.getByTestId("mail-html-frame");
    expect(frame.getAttribute("srcDoc")).toContain(
      "https://tracker.com/pixel.png",
    );
  });

  it("resets local manual grant when message changes", () => {
    const { rerender } = render(
      <WebmailReadingPane
        message={mockMessage}
        folderEnc="INBOX"
        isGlobalRemoteImagesAllowed={false}
        isManualRemoteImagesAllowed={false}
      />,
    );

    expect(screen.getByTestId("remote-images-banner")).toBeTruthy();

    // Click show images to grant local manual permission
    fireEvent.click(screen.getByTestId("show-images-button"));
    expect(screen.queryByTestId("remote-images-banner")).toBeNull();

    // Switch to another message
    const anotherMessage: MessageDetail = {
      ...mockMessage,
      uid: 102,
      subject: "Second message",
    };
    rerender(
      <WebmailReadingPane
        message={anotherMessage}
        folderEnc="INBOX"
        isGlobalRemoteImagesAllowed={false}
        isManualRemoteImagesAllowed={false}
      />,
    );

    // Banner must reappear for the new message
    expect(screen.getByTestId("remote-images-banner")).toBeTruthy();
  });

  it("does not put raw html into srcdoc before the worker replies", async () => {
    const worker = {
      onmessage: null as
        ((event: MessageEvent<{ id: number; html: string }>) => void) | null,
      onerror: null as ((event: Event) => void) | null,
      postMessage(data: { id: number }) {
        setTimeout(() => {
          worker.onmessage?.({
            data: { id: data.id, html: "<p>worker-safe</p>" },
          } as MessageEvent<{ id: number; html: string }>);
        }, 0);
      },
    };
    resetSanitizeWorkerForTests(() => worker as never);
    render(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          html: "<p>raw body</p><script>alert(1)</script>",
        }}
        folderEnc="INBOX"
      />,
    );

    expect(screen.getByTestId("mail-html-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("mail-html-frame")).toBeNull();
    expect(document.body.innerHTML).not.toContain("alert(1)");

    const frame = await screen.findByTestId("mail-html-frame");
    expect(frame.getAttribute("srcDoc")).toBe("<p>worker-safe</p>");
  });
});

it("renders the reading view full width without the centered paper card", () => {
  render(<WebmailReadingPane message={mockMessage} folderEnc="INBOX" />);

  const pane = screen.getByTestId("webmail-reading-pane");
  // No centering: the pane must not rely on mx-auto/max-w-* on the detail
  // column (Gmail/Outlook style full-width reading).
  const centered = pane.querySelector(".mx-auto.max-w-4xl, .max-w-4xl.mx-auto");
  expect(centered).toBeNull();

  const body = screen.getByTestId("mail-body-container");
  // The body container is not boxed into a white card with its own padding;
  // it spans the pane width.
  expect(body.className).not.toContain("bg-white");
  expect(body.className).not.toContain("rounded-xl");
  expect(body.className).not.toContain("shadow-sm");
  const frame = screen.getByTestId("mail-html-frame");
  expect(frame.className).toContain("w-full");
});

describe("SanitizedHtmlFrame auto height", () => {
  it("starts at the minimum height and keeps the measurer-safe sandbox", () => {
    render(<WebmailReadingPane message={mockMessage} folderEnc="INBOX" />);
    const frame = screen.getByTestId("mail-html-frame") as HTMLIFrameElement;
    // allow-same-origin alone (never with allow-scripts) so the parent can
    // measure the srcdoc body; the injected CSP keeps it script-inert.
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(frame.style.height).toBe("420px");
    expect(frame.style.minHeight).toBe("420px");
  });

  it("grows past the minimum when the measured content is taller", () => {
    const { rerender } = render(
      <WebmailReadingPane message={mockMessage} folderEnc="INBOX" />,
    );
    const frame = screen.getByTestId("mail-html-frame") as HTMLIFrameElement;
    Object.defineProperty(frame, "contentDocument", {
      configurable: true,
      value: {
        body: { scrollHeight: 2200, offsetHeight: 2200 },
        documentElement: { scrollHeight: 2200 },
        images: [],
      },
    });
    frame.dispatchEvent(new Event("load"));
    rerender(<WebmailReadingPane message={mockMessage} folderEnc="INBOX" />);
    expect(frame.style.height).toBe("2200px");
  });

  it("clamps pathological measurements to the 10000px ceiling", () => {
    const { rerender } = render(
      <WebmailReadingPane message={mockMessage} folderEnc="INBOX" />,
    );
    const frame = screen.getByTestId("mail-html-frame") as HTMLIFrameElement;
    Object.defineProperty(frame, "contentDocument", {
      configurable: true,
      value: {
        body: { scrollHeight: 999999, offsetHeight: 999999 },
        documentElement: { scrollHeight: 999999 },
        images: [],
      },
    });
    frame.dispatchEvent(new Event("load"));
    rerender(<WebmailReadingPane message={mockMessage} folderEnc="INBOX" />);
    expect(frame.style.height).toBe("10000px");
  });

  it("resets to the minimum height when switching to another message", () => {
    const { rerender } = render(
      <WebmailReadingPane message={mockMessage} folderEnc="INBOX" />,
    );
    const frame = screen.getByTestId("mail-html-frame") as HTMLIFrameElement;
    Object.defineProperty(frame, "contentDocument", {
      configurable: true,
      value: {
        body: { scrollHeight: 3000, offsetHeight: 3000 },
        documentElement: { scrollHeight: 3000 },
        images: [],
      },
    });
    frame.dispatchEvent(new Event("load"));
    rerender(<WebmailReadingPane message={mockMessage} folderEnc="INBOX" />);
    expect(frame.style.height).toBe("3000px");

    rerender(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          uid: 202,
          subject: "Short note",
          html: "<p>tiny</p>",
        }}
        folderEnc="INBOX"
      />,
    );
    // New srcdoc must not inherit the previous mail's height.
    expect(frame.style.height).toBe("420px");
  });

  it("keeps the frame height when the measurement surface is inaccessible", () => {
    render(<WebmailReadingPane message={mockMessage} folderEnc="INBOX" />);
    const frame = screen.getByTestId("mail-html-frame") as HTMLIFrameElement;
    Object.defineProperty(frame, "contentDocument", {
      configurable: true,
      value: null,
    });
    frame.dispatchEvent(new Event("load"));
    // Falls back to the minimum; no crash, no zero-height clip.
    expect(frame.style.height).toBe("420px");
  });
});

describe("§11-6 mail body bucket (DEF-3)", () => {
  it("wraps the html iframe in a white bucket", () => {
    const serverMessage: MessageDetail = {
      ...mockMessage,
      html: '<p style="background:#121212;color:#fff">dark mail</p>',
    };
    render(<WebmailReadingPane message={serverMessage} folderEnc="INBOX" />);
    const bucket = screen.getByTestId("mail-body-bucket");
    expect(bucket).toBeTruthy();
    expect(bucket.className).toContain("bg-white");
    expect(
      bucket.querySelector('[data-testid="mail-html-frame"]'),
    ).toBeTruthy();
    const frame = bucket.querySelector('[data-testid="mail-html-frame"]');
    expect(frame?.getAttribute("srcDoc") ?? "").toContain("dark mail");
  });

  it("keeps the plain-text path bare (no bucket)", () => {
    const textMessage: MessageDetail = {
      ...mockMessage,
      html: "",
      text: "plain body",
    };
    render(<WebmailReadingPane message={textMessage} folderEnc="INBOX" />);
    expect(screen.queryByTestId("mail-body-bucket")).toBeNull();
    expect(screen.getByTestId("webmail-reading-pane").textContent).toContain(
      "plain body",
    );
  });

  it("normalizes Move, Labels, and Snooze icon buttons to ws-mail-toolbar-btn and uses local time for snooze min", () => {
    render(
      <WebmailReadingPane
        message={mockMessage}
        folderEnc="INBOX"
        folders={[
          { name: "INBOX", name_enc: "INBOX", delimiter: "/" },
          { name: "Archive", name_enc: "Archive", delimiter: "/" },
        ]}
        onMoveToFolder={vi.fn()}
        labels={[
          { id: 1, name: "Work", keyword: "$work", color_idx: 0, sort: 0 },
        ]}
        onToggleLabel={vi.fn()}
        onSnooze={vi.fn()}
      />,
    );

    for (const id of [
      "reading-move-button",
      "reading-labels-button",
      "reading-snooze-button",
    ]) {
      const btn = screen.getByTestId(id);
      expect(btn.className).toContain("ws-mail-toolbar-btn");
    }

    fireEvent.click(screen.getByTestId("reading-snooze-button"));
    const input = screen.getByTestId(
      "reading-snooze-custom-input",
    ) as HTMLInputElement;
    const expected = new Date(Date.now() + 60_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const localMin = `${expected.getFullYear()}-${pad(expected.getMonth() + 1)}-${pad(expected.getDate())}T${pad(expected.getHours())}:${pad(expected.getMinutes())}`;
    expect(input.min.slice(0, 13)).toBe(localMin.slice(0, 13));
  });
});

describe("stack callback wiring (same-uid cross-box, #122)", () => {
  const INBOX_148 = {
    uid: 148,
    subject: "cross-box sample",
    from: [{ name: "Ann", email: "ann@x" }],
    date: "2026-11-06T10:00:00Z",
    flags: [],
    size: 1,
    folder: "INBOX",
    folder_enc: "b64.SU5CT1g",
  };
  const SENT_148 = {
    uid: 148,
    subject: "Re: cross-box sample",
    from: [{ name: "Me", email: "me@x" }],
    date: "2026-11-06T11:00:00Z",
    flags: [],
    size: 1,
    folder: "Sent",
    folder_enc: "b64.U2VudA",
  };

  it("offers receiver details for the expanded thread message alone", () => {
    render(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          uid: 148,
          authentication: {
            status: "unknown",
            reason: "receive_proof_missing",
          },
        }}
        folderEnc="b64.U2VudA"
        threadMembers={[INBOX_148, SENT_148]}
        threadExpandedKey="b64.U2VudA:148"
      />,
    );
    const details = screen.getByRole("button", {
      name: "page.webmail.auth_details",
    });
    expect(
      screen.queryByText("page.webmail.auth_reason_receive_proof_missing"),
    ).toBeNull();
    fireEvent.click(details);
    expect(
      screen.getByText("page.webmail.auth_reason_receive_proof_missing"),
    ).toBeTruthy();
  });

  it("propagates folderEnc from the stack callbacks to the pane props", () => {
    const onExpand = vi.fn();
    const onToggleStar = vi.fn();
    const onDelete = vi.fn();
    render(
      <WebmailReadingPane
        message={mockMessage}
        folderEnc="b64.SU5CT1g"
        threadMembers={[INBOX_148, SENT_148] as never}
        threadExpandedKey="b64.U2VudA:148"
        onExpandThreadUid={onExpand}
        onToggleStar={onToggleStar}
        onDelete={onDelete}
        threadSentFolderName="Sent"
      />,
    );
    const headers = screen.getAllByTestId(/^thread-card-header-\d+$/);
    expect(headers).toHaveLength(2);
    // Clicking each card forwards that card's own folderEnc.
    fireEvent.click(headers[0]);
    expect(onExpand).toHaveBeenCalledWith(148, "b64.SU5CT1g");
    fireEvent.click(headers[1]);
    expect(onExpand).toHaveBeenLastCalledWith(148, "b64.U2VudA");
    // Star/Delete on the expanded (Sent) card carry the Sent folder too.
    fireEvent.click(screen.getByTestId("thread-card-star-148"));
    expect(onToggleStar).toHaveBeenCalledWith(148, "b64.U2VudA");
    fireEvent.click(screen.getByTestId("thread-card-delete-148"));
    expect(onDelete).toHaveBeenCalledWith(148, "b64.U2VudA");
  });

  it("renders a desktop close button that invokes onBack", () => {
    const onBack = vi.fn();
    render(
      <WebmailReadingPane
        message={mockMessage}
        folderEnc="INBOX"
        onBack={onBack}
      />,
    );
    fireEvent.click(screen.getByTestId("reading-close-button"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("hides duplicate received/arrival lines when they match date, but shows differing ones", () => {
    const sameTs = "2026-12-03T10:48:00Z";
    const { rerender } = render(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          date: sameTs,
          received_date: sameTs,
          internal_date: sameTs,
        }}
        folderEnc="INBOX"
      />,
    );
    expect(screen.queryByText(/webmail_next\.date_received_at/)).toBeNull();
    expect(screen.queryByText(/webmail_next\.date_arrival_at/)).toBeNull();

    rerender(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          date: sameTs,
          received_date: "2026-12-03T11:15:00Z",
          internal_date: "2026-12-03T11:20:00Z",
        }}
        folderEnc="INBOX"
      />,
    );
    expect(screen.getByText(/webmail_next\.date_received_at/)).toBeTruthy();
    expect(screen.getByText(/webmail_next\.date_arrival_at/)).toBeTruthy();
  });

  it("renders DKIM details as a floating popover that dismisses on Escape", () => {
    render(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          authentication: {
            source: "urmail-receive-dkim",
            status: "pass",
            domain: "github.com",
            reason: "dkim_aligned",
          },
        }}
        folderEnc="INBOX"
      />,
    );
    fireEvent.click(screen.getByTestId("security-badge-button"));
    const popover = screen.getByTestId("security-details-popover");
    expect(popover.className).toContain("fixed");
    expect(popover.parentElement).toBe(document.body);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("security-details-popover")).toBeNull();
  });

  it("renders a single non-wrapping toolbar with secondary actions consolidated in the More menu", async () => {
    const onCreateRule = vi.fn();
    const onReportSpam = vi.fn();
    const onTogglePaper = vi.fn();
    render(
      <WebmailReadingPane
        message={mockMessage}
        folderEnc="INBOX"
        onReply={vi.fn()}
        onReplyAll={vi.fn()}
        onForward={vi.fn()}
        onArchive={vi.fn()}
        onMarkUnread={vi.fn()}
        onDelete={vi.fn()}
        onToggleStar={vi.fn()}
        onBack={vi.fn()}
        onCreateRuleFromMessage={onCreateRule}
        onReportSpam={onReportSpam}
        onToggleMailPaperLight={onTogglePaper}
      />,
    );

    const toolbar = screen.getByTestId("reading-toolbar");
    expect(toolbar.className).toContain("flex-nowrap");
    expect(screen.getByTestId("reading-reply-button")).toBeTruthy();
    expect(screen.getByTestId("reading-archive-button")).toBeTruthy();
    expect(screen.getByTestId("reading-mark-unread-button")).toBeTruthy();
    expect(screen.getByTestId("reading-close-button")).toBeTruthy();

    // Secondary actions live inside the More dropdown, not cluttering the bar.
    expect(screen.queryByTestId("reading-create-rule-button")).toBeNull();
    expect(screen.queryByTestId("reading-print-button")).toBeNull();
    expect(screen.queryByTestId("toggle-mail-paper-light")).toBeNull();

    const moreTrigger = screen.getByTestId("reading-more-actions-button");
    fireEvent.keyDown(moreTrigger, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByTestId("reading-create-rule-button")).toBeTruthy();
      expect(screen.getByTestId("reading-create-event-button")).toBeTruthy();
      // Light mode: paper-light toggle is a no-op and must stay hidden
      expect(screen.queryByTestId("toggle-mail-paper-light")).toBeNull();
      expect(screen.getByTestId("reading-print-button")).toBeTruthy();
      expect(screen.getByTestId("reading-spam-button")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("reading-create-rule-button"));
    expect(onCreateRule).toHaveBeenCalledWith(mockMessage);
  });

  it("shows paper-light toggle in dark mode, hides internal folders in Move to, and avoids empty-state flash while loading", async () => {
    // Loading guard: never flash empty reading state before skeleton delay
    const { rerender } = render(
      <WebmailReadingPane message={null} folderEnc="INBOX" isLoading={true} />,
    );
    expect(screen.getByTestId("reading-loading")).toBeTruthy();
    expect(screen.queryByText("webmail_next.empty_reading_title")).toBeNull();

    // Dark mode shows paper-light toggle; Move to hides Snoozed & Trash.Deleted-* and current folder
    document.documentElement.classList.add("dark");
    try {
      const onMoveToFolder = vi.fn();
      rerender(
        <WebmailReadingPane
          message={{ ...mockMessage, html: "<p>Dark body</p>" }}
          folderEnc="INBOX"
          folders={[
            { name: "INBOX", name_enc: "INBOX", delimiter: "/" },
            {
              name: "Archive",
              name_enc: "Archive",
              delimiter: "/",
              flags: ["\\Archive"],
            },
            {
              name: "Trash",
              name_enc: "Trash",
              delimiter: "/",
              flags: ["\\Trash"],
            },
            {
              name: "Trash.Deleted-2026",
              name_enc: "Trash.Deleted-2026",
              delimiter: ".",
            },
            { name: "Snoozed", name_enc: "Snoozed", delimiter: "/" },
          ]}
          onMoveToFolder={onMoveToFolder}
          onToggleMailPaperLight={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByTestId("reading-move-button"));
      const moveMenu = screen.getByTestId("reading-move-menu");
      expect(moveMenu.textContent).not.toContain("Snoozed");
      expect(moveMenu.textContent).not.toContain("Deleted-2026");
      expect(moveMenu.textContent).not.toContain("INBOX");
      expect(moveMenu.textContent).toContain("webmail_next.archive");

      const moreTrigger = screen.getByTestId("reading-more-actions-button");
      fireEvent.keyDown(moreTrigger, { key: "Enter" });
      await waitFor(() => {
        expect(screen.getByTestId("toggle-mail-paper-light")).toBeTruthy();
      });
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });

  it("renders Vellum Editorial canvas, elevated card, collapsible header details, and docked reply pills", () => {
    const onReply = vi.fn();
    const onReplyAll = vi.fn();
    const onForward = vi.fn();
    const onToggleStar = vi.fn();

    const { rerender } = render(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          flags: ["\\Seen", "\\Flagged"],
          reply_to: [{ name: "Support", email: "support@company.com" }],
        }}
        folderEnc="INBOX"
        folders={[{ name: "Inbox", name_enc: "INBOX", delimiter: "/" }]}
        onReply={onReply}
        onReplyAll={onReplyAll}
        onForward={onForward}
        onToggleStar={onToggleStar}
      />,
    );

    const pane = screen.getByTestId("webmail-reading-pane");
    expect(pane.className).toContain("ws-mail-canvas");
    expect(screen.getByTestId("reading-message-card").className).toContain(
      "ws-mail-card",
    );
    expect(screen.getByTestId("reading-folder-pill").className).toContain(
      "ws-mail-folder-pill",
    );
    const pinBtn = screen.getByTestId("reading-pin-button");
    expect(pinBtn.className).toContain("ws-mail-pin-active");
    expect(pinBtn.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(pinBtn);
    expect(onToggleStar).toHaveBeenCalledWith(101, "INBOX");

    // Normal message header details start collapsed and expand on toggle.
    const detailsPanel = screen.getByTestId("reading-header-details-panel");
    expect(detailsPanel.getAttribute("data-open")).toBe("false");
    fireEvent.click(screen.getByTestId("reading-header-details-toggle"));
    expect(detailsPanel.getAttribute("data-open")).toBe("true");
    expect(
      screen.getByTestId("reading-reply-to-recipients").textContent,
    ).toContain("support@company.com");

    // Single recipient hides Reply All; Reply & Forward pills work.
    expect(screen.queryByTestId("reading-reply-all-button")).toBeNull();
    fireEvent.click(screen.getByTestId("reading-reply-button"));
    expect(onReply).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("reading-forward-button"));
    expect(onForward).toHaveBeenCalledTimes(1);

    // Multi-recipient message exposes Reply All pill; medium risk auto-expands details.
    rerender(
      <WebmailReadingPane
        message={{
          ...mockMessage,
          uid: 109,
          to: [
            { name: "Team", email: "team@company.com" },
            { name: "Ops", email: "ops@company.com" },
          ],
          risk_level: "medium",
        }}
        folderEnc="INBOX"
        onReply={onReply}
        onReplyAll={onReplyAll}
        onForward={onForward}
      />,
    );
    expect(
      screen
        .getByTestId("reading-header-details-panel")
        .getAttribute("data-open"),
    ).toBe("true");
    const replyAllBtn = screen.getByTestId("reading-reply-all-button");
    expect(replyAllBtn.className).toContain("ws-mail-reply-pill");
    fireEvent.click(replyAllBtn);
    expect(onReplyAll).toHaveBeenCalledTimes(1);
  });

  it("hides toolbar AI button when no reading AI tasks exist and opens embedded AI panel when available", async () => {
    const mailboxApi = await import("@/features/mailbox/mailbox-api");
    const sessionSpy = vi
      .spyOn(mailboxApi, "hasMailboxSession")
      .mockReturnValue(true);
    const reqSpy = vi
      .spyOn(mailboxApi, "mailboxRequest")
      .mockImplementation(async (path: string) => {
        if (path.endsWith("/tasks")) return { tasks: [] };
        if (path.endsWith("/summaries")) return { summaries: [] };
        return {};
      });

    try {
      const { unmount } = render(
        <WebmailReadingPane
          message={{ ...mockMessage, uid_validity: 42 }}
          folderEnc="INBOX"
        />,
      );

      // No AI reading tasks -> toolbar Sparkle toggle stays completely absent.
      await waitFor(() => expect(reqSpy).toHaveBeenCalled());
      expect(screen.queryByTestId("reading-ai-toggle")).toBeNull();

      // More menu still houses View Headers & Download EML.
      const moreTrigger = screen.getByTestId("reading-more-actions-button");
      fireEvent.keyDown(moreTrigger, { key: "Enter" });
      await waitFor(() => {
        expect(screen.getByTestId("reading-view-headers-button")).toBeTruthy();
        expect(screen.getByTestId("reading-download-eml-button")).toBeTruthy();
      });

      unmount();

      // When reading AI tasks are available, toggle opens embedded panel smoothly.
      reqSpy.mockImplementation(async (path: string) => {
        if (path.endsWith("/tasks")) {
          return {
            tasks: [
              {
                task: "summary@1",
                app: "urmail-ai",
                delegated: true,
                cloud_consent: true,
              },
            ],
          };
        }
        if (path.endsWith("/summaries")) return { summaries: [] };
        return {};
      });

      render(
        <WebmailReadingPane
          message={{ ...mockMessage, uid: 405, uid_validity: 42 }}
          folderEnc="INBOX"
        />,
      );

      const aiToggle = await screen.findByTestId("reading-ai-toggle");
      const aiDisclosure = screen.getByTestId("reading-ai-panel-disclosure");
      expect(aiDisclosure.getAttribute("data-open")).toBe("false");

      fireEvent.click(aiToggle);
      expect(aiDisclosure.getAttribute("data-open")).toBe("true");
      expect(
        await screen.findByTestId("mailbox-ai-embedded-panel"),
      ).toBeTruthy();

      // Closing keeps the panel mounted inside the closing disclosure so results persist.
      fireEvent.click(aiToggle);
      expect(aiDisclosure.getAttribute("data-open")).toBe("false");
      expect(screen.getByTestId("mailbox-ai-embedded-panel")).toBeTruthy();
    } finally {
      reqSpy.mockRestore();
      sessionSpy.mockRestore();
    }
  });
});
