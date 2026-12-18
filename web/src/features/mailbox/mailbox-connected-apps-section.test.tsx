import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
} from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MailboxConnectedAppsSection } from "./mailbox-connected-apps-section";
import { request } from "@/lib/api/client";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string; count?: number }) => {
      if (key.startsWith("plugin.") && opts?.defaultValue !== undefined) {
        return opts.defaultValue;
      }
      if (opts?.count !== undefined) {
        return `${key}:${opts.count}`;
      }
      return key;
    },
  }),
}));

vi.mock("./mailbox-api", () => ({
  getMailboxToken: () => "",
  hasMailboxSession: () => true,
}));

vi.mock("@/lib/api/client", () => ({
  request: vi.fn(),
  getCSRFToken: () => "csrf",
  ApiRequestError: class extends Error {
    status = 500;
    code = "ERROR";
  },
}));

const mockedRequest = vi.mocked(request);

describe("MailboxConnectedAppsSection", () => {
  beforeEach(() => {
    mockedRequest.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders unified plugin cards with active links and orphan fallback", async () => {
    mockedRequest.mockResolvedValue({
      apps: [
        {
          plugin_id: "telegram-bot",
          name: "Telegram Bot",
          version: "2.1.0",
          description: "Official Telegram plugin",
          content_policy: "summary",
          delegated_scopes: ["mail:read", "mail:send"],
          links: [
            {
              id: 11,
              plugin_id: "telegram-bot",
              external_subject: "5131924767",
              delegated_scopes: ["mail:read", "mail:send"],
              created_at: "2026-12-07T00:02:42Z",
            },
          ],
        },
      ],
      links: [
        {
          id: 11,
          plugin_id: "telegram-bot",
          external_subject: "5131924767",
          delegated_scopes: ["mail:read", "mail:send"],
          created_at: "2026-12-07T00:02:42Z",
        },
        {
          id: 99,
          plugin_id: "legacy-bot",
          external_subject: "old-user",
          delegated_scopes: ["mail:read"],
          created_at: "2026-12-01T00:00:00Z",
        },
      ],
    });

    render(<MailboxConnectedAppsSection />);

    await waitFor(() => {
      expect(screen.getByText("Telegram Bot")).toBeTruthy();
    });

    // Unified single card: only one "Telegram Bot" title, with bound count & bind_new_account button
    expect(screen.getAllByText("Telegram Bot").length).toBe(1);
    expect(
      screen.getByText("page.webmail.connected_apps.bound_count:1"),
    ).toBeTruthy();
    expect(
      screen.getByText("page.webmail.connected_apps.bind_new_account"),
    ).toBeTruthy();
    expect(
      screen.getByText("page.webmail.connected_apps.policy_summary"),
    ).toBeTruthy();
    expect(screen.getByText("5131924767")).toBeTruthy();

    // Orphan link fallback card
    expect(
      screen.getByText("page.webmail.connected_apps.other_bound_title"),
    ).toBeTruthy();
    expect(screen.getByText("old-user")).toBeTruthy();

    // Generate bind token calls POST /api/v1/mailbox/connected-apps/telegram-bot/bind-token
    mockedRequest.mockResolvedValueOnce({
      token: "tok123",
      command: "/bind tok123",
      deep_link: "https://t.me/my_bot?start=bind_tok123",
    });
    fireEvent.click(
      screen.getByText("page.webmail.connected_apps.bind_new_account"),
    );
    await waitFor(() => {
      expect(screen.getByText("/bind tok123")).toBeTruthy();
    });
  });

  it("allows granting missing approved scopes on an existing link", async () => {
    const initialPayload = {
      apps: [
        {
          plugin_id: "telegram-bot",
          name: "Telegram Bot",
          version: "4.6.2",
          content_policy: "allow_send",
          delegated_scopes: [
            "mail:read",
            "mail:send",
            "mail:write",
            "auth:challenge:respond",
          ],
          approved_scopes: ["mail:read", "mail:send", "mail:write"],
          links: [
            {
              id: 11,
              plugin_id: "telegram-bot",
              external_subject: "5131924767",
              delegated_scopes: ["mail:read", "mail:send"],
              created_at: "2026-12-07T00:02:42Z",
            },
          ],
        },
      ],
      links: [],
    };

    mockedRequest.mockResolvedValueOnce(initialPayload);
    render(<MailboxConnectedAppsSection />);

    await waitFor(() => {
      expect(
        screen.getByText("page.webmail.connected_apps.new_scopes_available"),
      ).toBeTruthy();
    });

    fireEvent.click(
      screen.getByText("page.webmail.connected_apps.manage_permissions"),
    );

    const writeCheckbox = screen.getByRole("checkbox", {
      name: /workspace\.apps\.scopes\.mail_write/i,
    });
    expect(writeCheckbox.getAttribute("data-state")).toBe("unchecked");
    fireEvent.click(writeCheckbox);
    expect(writeCheckbox.getAttribute("data-state")).toBe("checked");

    const unapprovedCheckbox = screen.getByRole("checkbox", {
      name: /workspace\.apps\.scopes\.auth_challenge_respond/i,
    });
    expect(unapprovedCheckbox.hasAttribute("disabled")).toBe(true);

    mockedRequest.mockResolvedValueOnce({
      id: 11,
      plugin_id: "telegram-bot",
      delegated_scopes: ["mail:read", "mail:send", "mail:write"],
    });
    mockedRequest.mockResolvedValueOnce({
      ...initialPayload,
      apps: [
        {
          ...initialPayload.apps[0],
          links: [
            {
              ...initialPayload.apps[0].links[0],
              delegated_scopes: ["mail:read", "mail:send", "mail:write"],
            },
          ],
        },
      ],
    });

    fireEvent.click(
      screen.getByText("page.webmail.connected_apps.permissions_save"),
    );

    await waitFor(() => {
      expect(mockedRequest).toHaveBeenCalledWith(
        "/api/v1/mailbox/connected-apps/links/11/scopes",
        expect.objectContaining({
          method: "PATCH",
          body: {
            delegated_scopes: ["mail:read", "mail:send", "mail:write"],
          },
        }),
      );
    });
  });

  it("filters to a single plugin in embedded mode and notifies onLinksChanged", async () => {
    const onLinksChanged = vi.fn();
    mockedRequest.mockResolvedValueOnce({
      apps: [
        {
          plugin_id: "telegram-bot",
          name: "Telegram Bot",
          version: "4.6.3",
          content_policy: "allow_send",
          delegated_scopes: ["mail:read", "mail:send"],
          approved_scopes: ["mail:read", "mail:send"],
          links: [
            {
              id: 21,
              plugin_id: "telegram-bot",
              external_subject: "777001",
              delegated_scopes: ["mail:read"],
              created_at: "2026-12-18T10:00:00Z",
            },
          ],
        },
        {
          plugin_id: "other-plugin",
          name: "Other Plugin",
          version: "1.0.0",
          delegated_scopes: ["mail:read"],
          approved_scopes: ["mail:read"],
          links: [],
        },
      ],
      links: [],
    });

    render(
      <MailboxConnectedAppsSection
        pluginId="telegram-bot"
        embedded
        hideHeader
        onLinksChanged={onLinksChanged}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("connected-apps-embedded-telegram-bot"),
      ).toBeTruthy();
    });

    expect(screen.getByText("777001")).toBeTruthy();
    expect(screen.queryByText("Other Plugin")).toBeNull();
    expect(
      screen.getByText("page.webmail.connected_apps.bind_new_account"),
    ).toBeTruthy();
    expect(
      screen.getByText("page.webmail.connected_apps.manage_permissions"),
    ).toBeTruthy();

    mockedRequest.mockResolvedValueOnce({ status: "ok" });
    mockedRequest.mockResolvedValueOnce({
      apps: [
        {
          plugin_id: "telegram-bot",
          name: "Telegram Bot",
          version: "4.6.3",
          content_policy: "allow_send",
          delegated_scopes: ["mail:read", "mail:send"],
          approved_scopes: ["mail:read", "mail:send"],
          links: [],
        },
      ],
      links: [],
    });

    fireEvent.click(screen.getByText("page.webmail.connected_apps.unbind"));
    await waitFor(() => {
      expect(mockedRequest).toHaveBeenCalledWith(
        "/api/v1/mailbox/connected-apps/links/21",
        expect.objectContaining({ method: "DELETE" }),
      );
      expect(onLinksChanged).toHaveBeenCalledTimes(1);
    });
  });
});
