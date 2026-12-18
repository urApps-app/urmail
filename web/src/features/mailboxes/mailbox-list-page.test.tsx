import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/components/ui/toast";
import { validNewPassword } from "@/lib/password-policy";
import { MailboxListPage } from "./mailbox-list-page";

const FIRST_DOMAIN = { id: 7, fqdn: "first.example" };
const LOCKED_DOMAIN = { id: 42, fqdn: "locked.example" };
const PASSWORD = "long-enough-pw";
// 12 码元且含孤立代理项：能过输入框 minLength，但 validNewPassword 拒绝。
const INVALID_PASSWORD = "abcdefghijk\uD800";

const consoleDomain = vi.hoisted(() => ({
  selectedDomainId: 7 as number | null,
  domains: [
    { id: 7, fqdn: "first.example" },
    { id: 42, fqdn: "locked.example" },
  ] as { id: number; fqdn: string }[],
  domainsLoading: false,
}));

const apiState = vi.hoisted(() => ({
  domains: [
    { id: 7, fqdn: "first.example" },
    { id: 42, fqdn: "locked.example" },
  ] as { id: number; fqdn: string }[],
  failMailboxes: false,
}));

const authState = vi.hoisted(() => ({
  permissions: ["mailboxes:read", "mailboxes:write"] as string[],
}));

const mockRequest = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) =>
      opts?.defaultValue ?? key,
    i18n: { language: "zh-CN" },
  }),
}));

vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => ({
    hasPermission: (permission: string) =>
      authState.permissions.includes(permission),
  }),
}));

vi.mock("@/app/console-context", () => ({
  useOptionalConsoleDomain: () => ({
    selectedDomainId: consoleDomain.selectedDomainId,
    domains: consoleDomain.domains,
    domainsLoading: consoleDomain.domainsLoading,
    selectedDomain:
      consoleDomain.domains.find(
        (domain) => domain.id === consoleDomain.selectedDomainId,
      ) ?? null,
    setSelectedDomainId: (id: number | null) => {
      consoleDomain.selectedDomainId = id;
    },
  }),
}));

vi.mock("@/lib/api/client", () => ({
  request: mockRequest,
}));

vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => (err: unknown) =>
    err instanceof Error ? err.message : "REQUEST_FAILED",
}));

vi.mock("@/components/ui/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function listRequests(): URLSearchParams[] {
  return mockRequest.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.startsWith("/api/v1/mailboxes?"))
    .map((url) => new URL(url, "http://test.local").searchParams);
}

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <MailboxListPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {
    ...view,
    rerenderPage() {
      view.rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <MailboxListPage />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    },
  };
}

async function openCreateDialog() {
  await waitFor(() => {
    const button = screen.getByRole("button", {
      name: "page.mailboxes.create",
    });
    expect(button.hasAttribute("disabled")).toBe(false);
  });
  fireEvent.click(
    screen.getByRole("button", { name: "page.mailboxes.create" }),
  );
  return screen.findByRole("dialog");
}

function fillCreateForm(dialog: HTMLElement, password = PASSWORD) {
  fireEvent.change(within(dialog).getByPlaceholderText("alice"), {
    target: { value: "carol" },
  });
  fireEvent.change(within(dialog).getByPlaceholderText("Alice"), {
    target: { value: "Carol" },
  });
  fireEvent.change(
    within(dialog).getByPlaceholderText("page.mailboxes.password_hint"),
    { target: { value: password } },
  );
}

function mailboxCreateCalls() {
  return mockRequest.mock.calls.filter(
    ([url, opts]) =>
      url === "/api/v1/mailboxes" &&
      (opts as { method?: string } | undefined)?.method === "POST",
  );
}

describe("MailboxListPage", () => {
  beforeEach(() => {
    consoleDomain.selectedDomainId = 7;
    consoleDomain.domains = [FIRST_DOMAIN, LOCKED_DOMAIN];
    consoleDomain.domainsLoading = false;
    authState.permissions = ["mailboxes:read", "mailboxes:write"];
    apiState.domains = [FIRST_DOMAIN, LOCKED_DOMAIN];
    apiState.failMailboxes = false;
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    mockRequest.mockReset();
    mockRequest.mockImplementation(
      (path: string, opts?: { method?: string }) => {
        if (String(path).startsWith("/api/v1/domains")) {
          return Promise.resolve({ domains: apiState.domains });
        }
        if (path === "/api/v1/mailboxes/batch" && opts?.method === "POST") {
          return Promise.resolve({ affected: 1, skipped_ids: [] });
        }
        if (path === "/api/v1/mailboxes" && opts?.method === "POST") {
          return Promise.resolve({ id: 201 });
        }
        if (String(path).startsWith("/api/v1/mailboxes")) {
          if (apiState.failMailboxes) {
            return Promise.reject(new Error("mailbox list failed"));
          }
          return Promise.resolve({
            mailboxes: [
              {
                id: 101,
                domain_id: FIRST_DOMAIN.id,
                local_part: "alice",
                address: "alice@acme.test",
                display_name: "Alice",
                quota_bytes: 0,
                status: "active",
              },
            ],
            total: 40,
            page: 1,
            page_size: 20,
          });
        }
        return Promise.resolve({});
      },
    );
  });

  afterEach(() => {
    cleanup();
  });

  it("requests mailboxes with domain_id when the top bar has a selected domain", async () => {
    consoleDomain.selectedDomainId = 42;
    renderPage();

    await waitFor(() => {
      const last = listRequests().at(-1);
      expect(last?.get("domain_id")).toBe("42");
      expect(last?.get("page")).toBe("1");
      expect(last?.get("page_size")).toBe("20");
    });
    expect(await screen.findByText("alice@acme.test")).toBeTruthy();
  });

  it("omits domain_id when the top bar selection is all", async () => {
    consoleDomain.selectedDomainId = null;
    renderPage();

    await waitFor(() => {
      expect(listRequests().length).toBeGreaterThan(0);
    });
    for (const params of listRequests()) {
      expect(params.has("domain_id")).toBe(false);
      expect(params.get("page")).toBe("1");
    }
    expect(await screen.findByText("alice@acme.test")).toBeTruthy();
  });

  it("refetches with the new domain_id and resets page to 1 when the top bar domain changes", async () => {
    consoleDomain.selectedDomainId = 7;
    const view = renderPage();

    await waitFor(() => {
      expect(
        listRequests().some(
          (params) =>
            params.get("domain_id") === "7" && params.get("page") === "1",
        ),
      ).toBe(true);
    });
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
    await waitFor(() => {
      expect(
        listRequests().some(
          (params) =>
            params.get("domain_id") === "7" && params.get("page") === "2",
        ),
      ).toBe(true);
    });

    consoleDomain.selectedDomainId = 42;
    view.rerenderPage();

    await waitFor(() => {
      const last = listRequests().at(-1);
      expect(last?.get("domain_id")).toBe("42");
      expect(last?.get("page")).toBe("1");
    });
    expect(
      listRequests().some(
        (params) =>
          params.get("domain_id") === "42" && params.get("page") === "2",
      ),
    ).toBe(false);
  });

  it("submits exactly the reviewed selection across pages", async () => {
    const current = mockRequest.getMockImplementation()!;
    mockRequest.mockImplementation(
      (path: string, opts?: { method?: string }) => {
        if (
          path.startsWith("/api/v1/mailboxes?") &&
          new URL(path, "https://example.test").searchParams.get("page") === "2"
        )
          return Promise.resolve({
            mailboxes: [
              {
                id: 102,
                domain_id: 7,
                address: "bob@acme.test",
                local_part: "bob",
                status: "active",
                quota_bytes: 0,
              },
            ],
            total: 40,
            page: 2,
            page_size: 20,
          });
        return current(path, opts);
      },
    );
    renderPage();
    await screen.findByText("alice@acme.test");
    fireEvent.click(screen.getByRole("button", { name: "批量选择" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择行" }));
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await screen.findByText("bob@acme.test");
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择行" }));
    expect(await screen.findByText("已选 2 项")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "action.delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("alice@acme.test");
    expect(dialog.textContent).toContain("bob@acme.test");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "action.delete" }),
    );
    await waitFor(() =>
      expect(mockRequest).toHaveBeenCalledWith("/api/v1/mailboxes/batch", {
        method: "POST",
        body: { action: "delete", ids: [101, 102] },
      }),
    );
  });
  it("invalidates selections and confirmation when the domain changes", async () => {
    const view = renderPage();
    await screen.findByText("alice@acme.test");
    fireEvent.click(screen.getByRole("button", { name: "批量选择" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择行" }));
    fireEvent.click(screen.getByRole("button", { name: "action.delete" }));
    await screen.findByRole("dialog");
    consoleDomain.selectedDomainId = 42;
    view.rerenderPage();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    consoleDomain.selectedDomainId = 7;
    view.rerenderPage();
    expect(screen.queryByText("已选 1 项")).toBeNull();
    expect(
      mockRequest.mock.calls.some(
        ([path]) => path === "/api/v1/mailboxes/batch",
      ),
    ).toBe(false);
  });
  it("submits create with the top-bar domain id when a domain is locked", async () => {
    consoleDomain.selectedDomainId = LOCKED_DOMAIN.id;
    renderPage();

    const dialog = await openCreateDialog();
    fillCreateForm(dialog);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "page.mailboxes.create" }),
    );

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith("/api/v1/mailboxes", {
        method: "POST",
        body: {
          domain_id: LOCKED_DOMAIN.id,
          local_part: "carol",
          password: PASSWORD,
          display_name: "Carol",
        },
      });
    });
  });

  it("keeps the domain snapshotted when the create dialog opened", async () => {
    consoleDomain.selectedDomainId = FIRST_DOMAIN.id;
    const view = renderPage();

    const dialog = await openCreateDialog();
    consoleDomain.selectedDomainId = LOCKED_DOMAIN.id;
    view.rerenderPage();
    fillCreateForm(dialog);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "page.mailboxes.create" }),
    );

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith("/api/v1/mailboxes", {
        method: "POST",
        body: {
          domain_id: FIRST_DOMAIN.id,
          local_part: "carol",
          password: PASSWORD,
          display_name: "Carol",
        },
      });
    });
  });

  it("requires an explicit domain when the top bar selection is all", async () => {
    consoleDomain.selectedDomainId = null;
    renderPage();

    const dialog = await openCreateDialog();
    fillCreateForm(dialog);
    const submit = within(dialog).getByRole("button", {
      name: "page.mailboxes.create",
    });
    expect(submit.hasAttribute("disabled")).toBe(true);
    expect(
      within(dialog).getAllByText("page.mailboxes.domain_required").length,
    ).toBeGreaterThan(0);
    fireEvent.click(submit);
    expect(mailboxCreateCalls()).toHaveLength(0);
  });

  it("posts batch delete and shows the success toast", async () => {
    renderPage();
    expect(await screen.findByText("alice@acme.test")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "批量选择" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择行" }));
    expect(await screen.findByText("已选 1 项")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "action.delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "确定删除选中的 1 个邮箱吗？处于法律保留中的邮箱将被跳过。",
      ),
    ).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "action.delete" }),
    );

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith("/api/v1/mailboxes/batch", {
        method: "POST",
        body: { action: "delete", ids: [101] },
      });
    });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("已批量处理 1 项");
    });
  });

  it("hides create and other write actions without mailboxes:write", async () => {
    authState.permissions = ["mailboxes:read"];
    renderPage();

    expect(await screen.findByText("alice@acme.test")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "page.mailboxes.create" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "批量选择" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "page.mailboxes.change_password" }),
    ).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "选择行" })).toBeNull();
  });

  it("shows a no-domain alert and disables create when domains are empty", async () => {
    consoleDomain.domains = [];
    consoleDomain.domainsLoading = false;
    renderPage();

    expect(
      await screen.findByText("page.mailboxes.create_desc_no_domain"),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(
      "page.mailboxes.create_desc_no_domain",
    );
    expect(
      screen
        .getByRole("button", { name: "page.mailboxes.create" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("rejects a password that fails policy without creating a mailbox", async () => {
    expect(validNewPassword(INVALID_PASSWORD)).toBe(false);
    expect(INVALID_PASSWORD.length).toBeGreaterThanOrEqual(12);
    renderPage();

    const dialog = await openCreateDialog();
    fillCreateForm(dialog, INVALID_PASSWORD);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "page.mailboxes.create" }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("error.PASSWORD_POLICY_INVALID");
    });
    expect(mailboxCreateCalls()).toHaveLength(0);
  });

  it("shows an error alert when the mailbox list request fails", async () => {
    apiState.failMailboxes = true;
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("mailbox list failed");
    expect(
      within(alert).getByRole("button", { name: "action.retry" }),
    ).toBeTruthy();
    expect(screen.queryByText("alice@acme.test")).toBeNull();
  });

  it("does not flash the no-domain state while console domains are loading", async () => {
    consoleDomain.domains = [];
    consoleDomain.domainsLoading = true;
    renderPage();

    expect(await screen.findByText("alice@acme.test")).toBeTruthy();
    expect(
      screen.queryByText("page.mailboxes.create_desc_no_domain"),
    ).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "page.mailboxes.create" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("keeps domain filtering in the top bar and snapshots it into the create dialog", async () => {
    consoleDomain.domains = [FIRST_DOMAIN, LOCKED_DOMAIN];
    renderPage();

    expect(await screen.findByText("alice@acme.test")).toBeTruthy();
    expect(screen.getByText("全部状态")).toBeTruthy();
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(screen.queryByText("全部域名")).toBeNull();

    const dialog = await openCreateDialog();
    expect(within(dialog).getAllByRole("combobox")).toHaveLength(1);
    expect(
      within(dialog).getAllByText("@first.example").length,
    ).toBeGreaterThan(0);
  });
});
