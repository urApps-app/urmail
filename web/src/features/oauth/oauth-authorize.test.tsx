import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ConsoleOAuthAuthorizePage } from "./console-oauth-authorize-page";
import { WebmailOAuthAuthorizePage } from "./webmail-oauth-authorize-page";
import {
  clearMailboxSession,
  setMailboxSession,
} from "@/features/mailbox/mailbox-api";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? k,
    i18n: { exists: () => false },
  }),
}));

vi.mock("@/app/auth-context", () => ({
  useAuth: () => ({
    user: {
      id: 1,
      email: "admin@example.test",
      display_name: "Admin",
      locale: "zh-CN",
    },
    domainScope: "selected",
    allowedDomainIds: [10, 20],
  }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearMailboxSession();
});

describe("ConsoleOAuthAuthorizePage", () => {
  it("renders app name, trust level, RBAC scopes and domain_scope, and submits approval", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: "code-123",
          expires_at: "2099-01-01T00:00:00Z",
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter
        initialEntries={[
          "/console/oauth/authorize?client_id=cli_1&client_name=Acme+Console&trusted=false&scope=domains:read+mailboxes:write&code_challenge=abc",
        ]}
      >
        <Routes>
          <Route
            path="/console/oauth/authorize"
            element={<ConsoleOAuthAuthorizePage />}
          />
        </Routes>
      </MemoryRouter>,
    );

    // The app name is no longer taken from the attacker-controllable
    // client_name query parameter (F-80eca97abf): the consent screen
    // identifies the client by its client_id instead.
    expect(screen.getByTestId("oauth-app-name").textContent).toBe("cli_1");
    expect(screen.getByText("未审核")).toBeTruthy();
    expect(screen.getByText("domains:read")).toBeTruthy();
    expect(screen.getByText("mailboxes:write")).toBeTruthy();
    expect(screen.getByTestId("oauth-domain-scope").textContent).toContain(
      "指定域名",
    );

    fireEvent.click(screen.getByRole("button", { name: "批准授权" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/open/v1/oauth/authorize");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect(JSON.parse(init.body as string)).toMatchObject({
      client_id: "cli_1",
      scopes: ["domains:read", "mailboxes:write"],
      code_challenge: "abc",
    });
  });
});

describe("WebmailOAuthAuthorizePage", () => {
  it("renders on canonical /oauth/consent route and redirects unauthenticated user preserving /oauth/consent next", async () => {
    render(
      <MemoryRouter
        initialEntries={[
          "/oauth/consent?client_id=urmail-official-app&scope=mail:read",
        ]}
      >
        <Routes>
          <Route path="/oauth/consent" element={<WebmailOAuthAuthorizePage />} />
          <Route
            path="/login"
            element={<div data-testid="canonical-login-redirect" />}
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("canonical-login-redirect")).toBeTruthy();
  });

  it("redirects to /login when no mailbox session exists", async () => {
    render(
      <MemoryRouter
        initialEntries={[
          "/webmail/oauth/authorize?client_id=cli_2&scope=mail:read+mail:send",
        ]}
      >
        <Routes>
          <Route
            path="/webmail/oauth/authorize"
            element={<WebmailOAuthAuthorizePage />}
          />
          <Route
            path="/login"
            element={<div data-testid="webmail-login-redirect" />}
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("webmail-login-redirect")).toBeTruthy();
  });

  it("leaves high-risk mail:send and mail:delete unchecked by default until explicitly confirmed", async () => {
    setMailboxSession({
      token: "mb-tok",
      address: "alice@example.test",
      expires_at: "2099-01-01T00:00:00Z",
    });

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: "mb-code",
          expires_at: "2099-01-01T00:00:00Z",
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter
        initialEntries={[
          "/webmail/oauth/authorize?client_id=cli_2&client_name=Mail+Sync&trusted=true&scope=mail:read+mail:send+mail:delete",
        ]}
      >
        <Routes>
          <Route
            path="/webmail/oauth/authorize"
            element={<WebmailOAuthAuthorizePage />}
          />
        </Routes>
      </MemoryRouter>,
    );

    // trusted=true from the query no longer renders the verified badge
    // (F-c06ecbe6bc): trust always renders fail-closed as unverified.
    expect(screen.getByText("未审核")).toBeTruthy();
    const readBox = screen.getByRole("checkbox", { name: "mail:read" });
    const sendBox = screen.getByRole("checkbox", { name: "mail:send" });
    const deleteBox = screen.getByRole("checkbox", { name: "mail:delete" });

    expect(readBox.getAttribute("data-state")).toBe("checked");
    expect(sendBox.getAttribute("data-state")).toBe("unchecked");
    expect(deleteBox.getAttribute("data-state")).toBe("unchecked");

    // Submit without checking high-risk scopes: only mail:read is sent.
    fireEvent.click(screen.getByRole("button", { name: "批准授权" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const firstBody = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(firstBody.subject_type).toBe("mailbox");
    expect(firstBody.scopes).toEqual(["mail:read"]);

    // Explicitly check mail:send and submit again.
    fireEvent.click(sendBox);
    expect(sendBox.getAttribute("data-state")).toBe("checked");
    fireEvent.click(screen.getByRole("button", { name: "批准授权" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const secondBody = JSON.parse(
      (fetchMock.mock.calls[1][1] as RequestInit).body as string,
    );
    expect(secondBody.scopes).toEqual(["mail:read", "mail:send"]);
  });

  it("leaves calendar:delete, contacts:delete, tasks:delete, and notes:delete unchecked by default and shows descriptions", async () => {
    setMailboxSession({
      token: "mb-tok",
      address: "alice@example.test",
      expires_at: "2099-01-01T00:00:00Z",
    });

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: "mb-code",
          expires_at: "2099-01-01T00:00:00Z",
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter
        initialEntries={[
          "/webmail/oauth/authorize?client_id=cli_2&client_name=Workspace+MCP&trusted=true&scope=calendar:read+calendar:delete+contacts:delete+directory:read+tasks:delete+notes:delete+offline_access",
        ]}
      >
        <Routes>
          <Route
            path="/webmail/oauth/authorize"
            element={<WebmailOAuthAuthorizePage />}
          />
        </Routes>
      </MemoryRouter>,
    );

    for (const safe of ["calendar:read", "directory:read", "offline_access"]) {
      expect(
        screen.getByRole("checkbox", { name: safe }).getAttribute("data-state"),
      ).toBe("checked");
    }
    for (const highRisk of [
      "calendar:delete",
      "contacts:delete",
      "tasks:delete",
      "notes:delete",
    ]) {
      expect(
        screen
          .getByRole("checkbox", { name: highRisk })
          .getAttribute("data-state"),
      ).toBe("unchecked");
    }
    expect(screen.getByText("搜索并查看组织通讯录成员")).toBeTruthy();
    expect(screen.getByText("删除日程事件")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "批准授权" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(body.scopes).toEqual([
      "calendar:read",
      "directory:read",
      "offline_access",
    ]);
  });
  describe("apps:destructive (MCP destructive app tools)", () => {
    function renderConsent(scope: string) {
      setMailboxSession({
        token: "mb-tok",
        address: "alice@example.test",
        expires_at: "2099-01-01T00:00:00Z",
      });
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            code: "mb-code",
            expires_at: "2099-01-01T00:00:00Z",
          }),
          { status: 200 },
        ),
      );
      vi.stubGlobal("fetch", fetchMock);
      render(
        <MemoryRouter
          initialEntries={[
            `/webmail/oauth/authorize?client_id=cli_3&client_name=AI+Agent&scope=${scope}`,
          ]}
        >
          <Routes>
            <Route
              path="/webmail/oauth/authorize"
              element={<WebmailOAuthAuthorizePage />}
            />
          </Routes>
        </MemoryRouter>,
      );
      return fetchMock;
    }
    const approve = () => screen.getByRole("button", { name: "批准授权" });
    const bodyOf = (fetchMock: ReturnType<typeof vi.fn>, call: number) =>
      JSON.parse((fetchMock.mock.calls[call][1] as RequestInit).body as string);

    it("is flagged high-risk, described, and unchecked by default", async () => {
      const fetchMock = renderConsent("apps:read+apps:destructive");
      const destructive = screen.getByRole("checkbox", {
        name: "apps:destructive",
      });
      expect(destructive.getAttribute("data-state")).toBe("unchecked");
      expect(
        screen
          .getByRole("checkbox", { name: "apps:read" })
          .getAttribute("data-state"),
      ).toBe("checked");
      expect(screen.getAllByText("高危权限")).toHaveLength(1);
      expect(screen.getByText(/可请求应用执行破坏性工具调用/)).toBeTruthy();
      // Not selected: no warning, and it is never sent.
      expect(screen.queryByTestId("oauth-destructive-warning")).toBeNull();
      fireEvent.click(approve());
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(bodyOf(fetchMock, 0).scopes).toEqual(["apps:read"]);
    });

    it("needs an extra acknowledgement before it can be granted", async () => {
      const fetchMock = renderConsent("apps:destructive");
      fireEvent.click(
        screen.getByRole("checkbox", { name: "apps:destructive" }),
      );
      const warning = screen.getByTestId("oauth-destructive-warning");
      expect(warning.textContent).toContain("高风险权限");
      expect(warning.textContent).toContain("无法撤销");
      // Approve stays disabled until the member acknowledges the risk.
      expect((approve() as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(approve());
      expect(fetchMock).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId("oauth-destructive-ack"));
      expect((approve() as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(approve());
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(bodyOf(fetchMock, 0).scopes).toEqual(["apps:destructive"]);
    });

    it("drops the acknowledgement when the scope is toggled off and on again", async () => {
      renderConsent("apps:read+apps:destructive");
      const box = screen.getByRole("checkbox", { name: "apps:destructive" });
      fireEvent.click(box);
      fireEvent.click(screen.getByTestId("oauth-destructive-ack"));
      expect((approve() as HTMLButtonElement).disabled).toBe(false);
      // Un-selecting removes the warning and re-enables approval without it.
      fireEvent.click(box);
      expect(screen.queryByTestId("oauth-destructive-warning")).toBeNull();
      expect((approve() as HTMLButtonElement).disabled).toBe(false);
      // Selecting it again requires a fresh acknowledgement.
      fireEvent.click(box);
      expect((approve() as HTMLButtonElement).disabled).toBe(true);
      expect(
        screen.getByTestId("oauth-destructive-ack").getAttribute("data-state"),
      ).toBe("unchecked");
    });
  });
});

describe("OAuth consent hardening (regression)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** jsdom's location.assign is non-configurable; swap the property. */
  function spyLocationAssign() {
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", {
      value: { ...original, assign },
      writable: true,
      configurable: true,
    });
    return {
      assign,
      restore() {
        Object.defineProperty(window, "location", {
          value: original,
          writable: true,
          configurable: true,
        });
      },
    };
  }

  it("console: query-supplied trusted/domain_scope/client_name cannot spoof the consent UI", () => {
    render(
      <MemoryRouter
        initialEntries={[
          "/console/oauth/authorize?client_id=cli_evil&client_name=Trusted+Bank&trusted=true&domain_scope=all&scope=domains:read",
        ]}
      >
        <Routes>
          <Route
            path="/console/oauth/authorize"
            element={<ConsoleOAuthAuthorizePage />}
          />
        </Routes>
      </MemoryRouter>,
    );

    // Identity falls back to the client_id, never the injected name.
    expect(screen.getByTestId("oauth-app-name").textContent).toBe("cli_evil");
    expect(screen.queryByText("Trusted Bank")).toBeNull();
    // Trust badge is always unverified.
    expect(screen.getByText("未审核")).toBeTruthy();
    expect(screen.queryByText("已审核")).toBeNull();
    // Domain scope comes from the session (selected: 2 domains), not ?domain_scope=all.
    expect(screen.getByTestId("oauth-domain-scope").textContent).toContain(
      "指定域名",
    );
    expect(screen.getByTestId("oauth-domain-scope").textContent).not.toContain(
      "全部域名",
    );
  });

  it("console: deny no longer navigates to the unvalidated redirect_uri", () => {
    const { assign: assignSpy, restore } = spyLocationAssign();
    render(
      <MemoryRouter
        initialEntries={[
          "/console/oauth/authorize?client_id=cli_evil&redirect_uri=https%3A%2F%2Fattacker.example%2Fphish&state=s1",
        ]}
      >
        <Routes>
          <Route
            path="/console/oauth/authorize"
            element={<ConsoleOAuthAuthorizePage />}
          />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(screen.getByText("已拒绝该授权请求。")).toBeTruthy();
    expect(assignSpy).not.toHaveBeenCalled();
    restore();
  });

  it("webmail: deny no longer navigates to the unvalidated redirect_uri", () => {
    setMailboxSession({
      token: "mb-tok",
      address: "alice@example.test",
      expires_at: "2099-01-01T00:00:00Z",
    });
    const { assign: assignSpy, restore } = spyLocationAssign();
    render(
      <MemoryRouter
        initialEntries={[
          "/webmail/oauth/authorize?client_id=cli_evil&redirect_uri=https%3A%2F%2Fattacker.example%2Fphish&state=s1&scope=mail:read",
        ]}
      >
        <Routes>
          <Route
            path="/webmail/oauth/authorize"
            element={<WebmailOAuthAuthorizePage />}
          />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(screen.getByText("已拒绝该授权请求。")).toBeTruthy();
    expect(assignSpy).not.toHaveBeenCalled();
    restore();
  });

  it("webmail: query-supplied client_name cannot spoof the app name", () => {
    setMailboxSession({
      token: "mb-tok",
      address: "alice@example.test",
      expires_at: "2099-01-01T00:00:00Z",
    });
    render(
      <MemoryRouter
        initialEntries={[
          "/webmail/oauth/authorize?client_id=cli_evil&client_name=Your+Mail+Team&scope=mail:read",
        ]}
      >
        <Routes>
          <Route
            path="/webmail/oauth/authorize"
            element={<WebmailOAuthAuthorizePage />}
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("oauth-app-name").textContent).toBe("cli_evil");
    expect(screen.queryByText("Your Mail Team")).toBeNull();
    expect(screen.getByText("未审核")).toBeTruthy();
  });
});
