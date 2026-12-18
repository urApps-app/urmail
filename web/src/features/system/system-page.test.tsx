import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SystemPage } from "./system-page";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  permissions: ["system:read", "system:manage"] as string[],
  domainScope: "all" as string,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) =>
      opts?.defaultValue ?? key,
    i18n: { language: "zh-CN" },
  }),
}));

vi.mock("@/app/auth-context", () => ({
  useAuth: () => ({
    hasPermission: (p: string) => mocks.permissions.includes(p),
    domainScope: mocks.domainScope,
  }),
}));

vi.mock("@/lib/api/client", () => ({
  request: mocks.request,
}));

vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => (err: unknown) =>
    err instanceof Error ? err.message : "LOAD_FAILED",
}));

vi.mock("@/components/ui/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/features/auth/settings-editor", () => ({
  SettingsEditor: () => <div data-testid="settings-editor" />,
}));

vi.mock("@/features/support/support-diagnostics", () => ({
  SupportDiagnostics: () => <div data-testid="support-diagnostics" />,
}));

function renderSystemPage(initialEntry = "/console/system") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <SystemPage />
    </MemoryRouter>,
  );
}

describe("SystemPage", () => {
  beforeEach(() => {
    mocks.permissions = ["system:read", "system:manage"];
    mocks.domainScope = "all";
    mocks.request.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps the same settings editor mounted through diagnostic tab navigation", async () => {
    mocks.request.mockResolvedValue({ announcements: [] });
    renderSystemPage();
    const first = await screen.findByTestId("settings-editor");
    fireEvent.click(screen.getAllByRole("tab")[1]);
    expect(first.isConnected).toBe(true);
    expect(first.closest("[hidden]")).not.toBeNull();
    fireEvent.click(screen.getAllByRole("tab")[0]);
    expect(screen.getByTestId("settings-editor")).toBe(first);
    expect(first.closest("[hidden]")).toBeNull();
  });
  it("links the DNS vault to the domains page without a second dialog", async () => {
    mocks.permissions = ["system:read", "system:manage", "domains:write"];
    mocks.request.mockResolvedValue({ announcements: [] });
    renderSystemPage();

    await waitFor(() => {
      expect(screen.getByTestId("settings-editor")).toBeTruthy();
    });

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(screen.queryByRole("tab", { name: "DNS 凭据库" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "dns.vault.title" })
        .getAttribute("href"),
    ).toBe("/console/domains?vault=1");

    cleanup();
    mocks.domainScope = "selected";
    renderSystemPage();
    await screen.findByTestId("settings-editor");
    expect(screen.queryByRole("link", { name: "dns.vault.title" })).toBeNull();
  });

  it("renders InlineAlert with retry when loading announcements fails", async () => {
    mocks.request
      .mockRejectedValueOnce(new Error("ANNOUNCEMENTS_DOWN"))
      .mockResolvedValueOnce({ announcements: [] });

    renderSystemPage();

    expect(await screen.findByText("ANNOUNCEMENTS_DOWN")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    await waitFor(() => {
      expect(screen.queryByText("ANNOUNCEMENTS_DOWN")).toBeNull();
      expect(screen.getByText("support.no_announcements")).toBeTruthy();
    });
  });

  it("collapses announcement form by default and allows single-language submit with fallback", async () => {
    mocks.request.mockResolvedValue({ announcements: [] });
    renderSystemPage();

    await waitFor(() => {
      expect(screen.getByText("support.no_announcements")).toBeTruthy();
    });

    // Form is hidden initially
    expect(screen.queryByLabelText("support.announcement.title_zh")).toBeNull();

    // Open form
    fireEvent.click(
      screen.getByRole("button", { name: "support.announcement.create" }),
    );
    const titleZh = screen.getByLabelText("support.announcement.title_zh");
    const bodyZh = screen.getByLabelText("support.announcement.body_zh");

    fireEvent.change(titleZh, { target: { value: "系统维护通知" } });
    fireEvent.change(bodyZh, { target: { value: "今晚 23:00 例行维护" } });

    const submitButtons = screen.getAllByRole("button", {
      name: "support.announcement.create",
    });
    fireEvent.click(submitButtons[submitButtons.length - 1]!);

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(
        "/api/v1/system/announcements",
        expect.objectContaining({
          method: "POST",
          body: expect.objectContaining({
            title: { "zh-CN": "系统维护通知", en: "系统维护通知" },
            body: {
              "zh-CN": "今晚 23:00 例行维护",
              en: "今晚 23:00 例行维护",
            },
          }),
        }),
      );
    });
  });
});
