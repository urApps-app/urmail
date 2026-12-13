import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ApiRequestError } from "@/lib/api/client";
import * as mailboxApi from "@/features/mailbox/mailbox-api";
import { MailPopoutCompose } from "./mail-popout-compose";
import { MailPopoutRead } from "./mail-popout-read";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

beforeEach(() => {
  vi.spyOn(mailboxApi, "getMessage").mockReset();
  vi.spyOn(mailboxApi, "fetchAttachmentAsOutgoing").mockReset();
  vi.spyOn(mailboxApi, "saveDraft").mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("mail popout pages", () => {
  it("restores a compose draft from the server id and ignores body in the URL", async () => {
    vi.mocked(mailboxApi.getMessage).mockResolvedValue({
      uid: 9,
      uid_validity: 2,
      folder_enc: "Drafts",
      subject: "Server subject",
      text: "server text",
      html: "<p>server text</p>",
      from: [],
      to: [{ email: "a@x.test" }],
      cc: [],
      bcc: [],
      flags: [],
      size: 20,
      attachments: [],
      in_reply_to: "<m@x>",
    });
    render(
      <MemoryRouter
        initialEntries={[
          "/workspace/popout/compose?folder=Drafts&uid=9&body=SECRET&token=abc",
        ]}
      >
        <Routes>
          <Route
            path="/workspace/popout/compose"
            element={<MailPopoutCompose />}
          />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(
        (screen.getByTestId("compose-subject-input") as HTMLInputElement).value,
      ).toBe("Server subject");
    });
    expect(
      screen.getByTestId("webmail-compose-dock").dataset.presentation,
    ).toBe("popout");
    expect(document.body.textContent).not.toContain("SECRET");
    expect(mailboxApi.getMessage).toHaveBeenCalledWith("Drafts", 9, {
      uidValidity: undefined,
      loadImages: "auto",
    });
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
    render(
      <MemoryRouter
        initialEntries={["/workspace/popout/compose?folder=Drafts&uid=9"]}
      >
        <Routes>
          <Route
            path="/workspace/popout/compose"
            element={<MailPopoutCompose />}
          />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByTestId("mail-popout-compose-error")).toBeTruthy();
    expect(screen.queryByTestId("webmail-compose-dock")).toBeNull();
    expect(document.body.textContent).not.toContain("other-mailbox-secret");
  });

  it("shows a read error without another mailbox's subject", async () => {
    vi.mocked(mailboxApi.getMessage).mockRejectedValue(
      new Error("other-mailbox-secret"),
    );
    render(
      <MemoryRouter
        initialEntries={["/workspace/popout/read?folder=INBOX&uid=7"]}
      >
        <Routes>
          <Route path="/workspace/popout/read" element={<MailPopoutRead />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByTestId("reading-load-error")).toBeTruthy();
    expect(document.body.textContent).not.toContain("other-mailbox-secret");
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
    vi.mocked(mailboxApi.saveDraft).mockResolvedValue({
      saved: true,
      uid: 15,
      uid_validity: 4,
      folder: "Drafts",
      name_enc: "Drafts",
    });
    render(
      <MemoryRouter
        initialEntries={["/workspace/popout/read?folder=INBOX&uid=7"]}
      >
        <Routes>
          <Route path="/workspace/popout/read" element={<MailPopoutRead />} />
          <Route
            path="/workspace/popout/compose"
            element={<div data-testid="compose-landed" />}
          />
        </Routes>
      </MemoryRouter>,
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
    render(
      <MemoryRouter
        initialEntries={["/workspace/popout/read?folder=INBOX&uid=7"]}
      >
        <Routes>
          <Route path="/workspace/popout/read" element={<MailPopoutRead />} />
        </Routes>
      </MemoryRouter>,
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
