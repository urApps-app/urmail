import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountSecuritySection } from "./account-security-section";

const mocks = vi.hoisted(() => ({
  getMailboxMFAStatus: vi.fn(),
  listMailboxAppPasswords: vi.fn(),
  createMailboxAppPassword: vi.fn(),
  revokeMailboxAppPassword: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) =>
      typeof fallback === "string" ? fallback : key,
    i18n: { language: "en" },
  }),
}));

vi.mock("react-router-dom", () => ({
  useInRouterContext: () => false,
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));

vi.mock("@/features/mailbox/mailbox-api", () => ({
  changeMailboxPassword: vi.fn(),
  clearMailboxSession: vi.fn(),
  getMailboxMFAStatus: mocks.getMailboxMFAStatus,
  enrollMailboxMFA: vi.fn(),
  verifyEnrollMailboxMFA: vi.fn(),
  disableMailboxMFA: vi.fn(),
  listMailboxAppPasswords: mocks.listMailboxAppPasswords,
  createMailboxAppPassword: mocks.createMailboxAppPassword,
  revokeMailboxAppPassword: mocks.revokeMailboxAppPassword,
}));

describe("AccountSecuritySection app passwords", () => {
  beforeEach(() => {
    mocks.getMailboxMFAStatus.mockResolvedValue({
      mfa_enabled: false,
      recovery_codes_remaining: 0,
    });
    mocks.listMailboxAppPasswords.mockResolvedValue({ app_passwords: [] });
    mocks.createMailboxAppPassword.mockResolvedValue({
      app_password: {
        id: 1,
        name: "Mac Mail",
        prefix: "urap_1234",
        scopes: "mail",
        created_at: "2026-12-16T00:00:00Z",
      },
      secret: "urap_1234_secret_value",
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("requires current_password and passes it to createMailboxAppPassword", async () => {
    render(<AccountSecuritySection hideHeader />);

    const nameInput = screen.getByTestId(
      "input-app-password-name",
    ) as HTMLInputElement;
    const pwdInput = screen.getByTestId(
      "input-app-password-current-password",
    ) as HTMLInputElement;
    const submitBtn = screen.getByTestId(
      "btn-create-app-password",
    ) as HTMLButtonElement;

    expect(submitBtn.disabled).toBe(true);

    fireEvent.change(nameInput, { target: { value: "Mac Mail" } });
    // Still disabled until current password is entered.
    expect(submitBtn.disabled).toBe(true);

    fireEvent.change(pwdInput, { target: { value: "my-current-pass" } });
    expect(submitBtn.disabled).toBe(false);

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mocks.createMailboxAppPassword).toHaveBeenCalledWith({
        name: "Mac Mail",
        current_password: "my-current-pass",
      });
    });

    await waitFor(() => {
      expect(screen.getByText("urap_1234_secret_value")).toBeTruthy();
    });
    expect(nameInput.value).toBe("");
    expect(pwdInput.value).toBe("");
  });
});
