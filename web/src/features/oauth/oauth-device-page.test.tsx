import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import {
  clearMailboxSession,
  setMailboxSession,
} from "@/features/mailbox/mailbox-api";
import { OAuthDevicePage } from "./oauth-device-page";

const mockAuthState: {
  isAuthenticated: boolean;
  isLoading: boolean;
  user: { email: string } | null;
  mailbox: { address: string } | null;
} = {
  isAuthenticated: false,
  isLoading: false,
  user: null,
  mailbox: null,
};

vi.mock("@/app/auth-context", () => ({
  useAuth: () => mockAuthState,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) =>
      opts?.defaultValue ?? key,
    i18n: { language: "en" },
  }),
}));

function LoginEcho() {
  const loc = useLocation();
  return <div data-testid="login-echo">{`${loc.pathname}${loc.search}`}</div>;
}

describe("OAuthDevicePage", () => {
  beforeEach(() => {
    clearMailboxSession({ silent: true });
    mockAuthState.isAuthenticated = false;
    mockAuthState.isLoading = false;
    mockAuthState.user = null;
    mockAuthState.mailbox = null;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("redirects unauthenticated user to /login preserving /oauth/device?user_code=...", () => {
    render(
      <MemoryRouter initialEntries={["/oauth/device?user_code=ABCD-EFGH"]}>
        <Routes>
          <Route path="/oauth/device" element={<OAuthDevicePage />} />
          <Route path="/login" element={<LoginEcho />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("login-echo").textContent).toBe(
      `/login?next=${encodeURIComponent("/oauth/device?user_code=ABCD-EFGH")}`,
    );
  });

  it("looks up prefilled user_code and approves device authorization", async () => {
    setMailboxSession({
      token: "mb-session-tok",
      address: "alice@example.test",
      expires_at: "2099-01-01T00:00:00Z",
    });

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/open/v1/oauth/device/lookup")) {
        return new Response(
          JSON.stringify({
            user_code: "ABCD-EFGH",
            client_id: "urmail-official-app",
            client_name: "urMail Official App",
            sub_type: "mailbox",
            scopes: ["mail:read", "offline_access"],
            status: "pending",
            expires_at: "2099-01-01T00:00:00Z",
          }),
          { status: 200 },
        );
      }
      if (
        url === "/api/open/v1/oauth/device/approve" &&
        init?.method === "POST"
      ) {
        return new Response(
          JSON.stringify({ status: "approved", user_code: "ABCD-EFGH" }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter initialEntries={["/oauth/device?user_code=abcd-efgh"]}>
        <Routes>
          <Route path="/oauth/device" element={<OAuthDevicePage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("device-lookup-summary")).toBeTruthy();
    });
    expect(screen.getByText("urMail Official App")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "批准授权" }));

    await waitFor(() => {
      expect(screen.getByTestId("device-approved-banner")).toBeTruthy();
    });

    const approveCall = fetchMock.mock.calls.find(
      ([u]) => u === "/api/open/v1/oauth/device/approve",
    );
    expect(approveCall).toBeTruthy();
    expect(JSON.parse(approveCall![1]!.body as string)).toEqual({
      user_code: "ABCD-EFGH",
      approved: true,
      deny: false,
    });
  });

  it("submits deny decision when user clicks deny", async () => {
    setMailboxSession({
      token: "mb-session-tok",
      address: "alice@example.test",
      expires_at: "2099-01-01T00:00:00Z",
    });

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ status: "denied", user_code: "WXYZ-1234" }),
          {
            status: 200,
          },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter initialEntries={["/oauth/device"]}>
        <Routes>
          <Route path="/oauth/device" element={<OAuthDevicePage />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText("设备验证码"), {
      target: { value: "wxyz-1234" },
    });
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));

    await waitFor(() => {
      expect(screen.getByTestId("device-denied-banner")).toBeTruthy();
    });
  });

  it("sends a single-encoded JSON object body when approving with a console admin session", async () => {
    mockAuthState.isAuthenticated = true;
    mockAuthState.user = { email: "admin@example.test" };

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/open/v1/oauth/device/lookup")) {
        return new Response(
          JSON.stringify({
            user_code: "ADM1-2345",
            client_id: "admin-cli",
            client_name: "Admin CLI",
            sub_type: "admin",
            scopes: ["domains:read"],
            status: "pending",
            expires_at: "2099-01-01T00:00:00Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (
        url === "/api/open/v1/oauth/device/approve" &&
        init?.method === "POST"
      ) {
        return new Response(
          JSON.stringify({ status: "approved", user_code: "ADM1-2345" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter initialEntries={["/oauth/device?user_code=ADM1-2345"]}>
        <Routes>
          <Route path="/oauth/device" element={<OAuthDevicePage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("device-lookup-summary")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "批准授权" }));

    await waitFor(() => {
      expect(screen.getByTestId("device-approved-banner")).toBeTruthy();
    });

    const approveCall = fetchMock.mock.calls.find(
      ([u]) => u === "/api/open/v1/oauth/device/approve",
    );
    expect(approveCall).toBeTruthy();
    const parsedBody: unknown = JSON.parse(approveCall![1]!.body as string);
    // Regression guard: body must be a JSON object, never a double-stringified JSON string.
    expect(typeof parsedBody).toBe("object");
    expect(parsedBody).toEqual({
      user_code: "ADM1-2345",
      approved: true,
      deny: false,
    });
  });
});
