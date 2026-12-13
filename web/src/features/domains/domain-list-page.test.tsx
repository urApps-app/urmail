import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, useSearchParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOptionalConsoleDomain } from "@/app/console-context";
import { DomainListPage } from "./domain-list-page";

const authState = vi.hoisted(() => ({
  permissions: ["domains:read", "domains:write"] as string[],
  domainScope: "all" as "all" | "selected",
}));

const consoleDomain = vi.hoisted(() => ({
  selectedDomainId: null as number | null,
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
    hasPermission: (perm: string) => authState.permissions.includes(perm),
    domainScope: authState.domainScope,
  }),
}));

vi.mock("@/app/console-context", () => ({
  useOptionalConsoleDomain: () => ({
    selectedDomainId: consoleDomain.selectedDomainId,
    selectedDomain:
      consoleDomain.selectedDomainId == null
        ? null
        : {
            id: consoleDomain.selectedDomainId,
            fqdn: "scoped.example",
          },
    setSelectedDomainId: (id: number | null) => {
      consoleDomain.selectedDomainId = id;
    },
    domains: [],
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

const readyDomain = {
  id: 7,
  fqdn: "mail.example",
  display_fqdn: "mail.example",
  mode: "delegated",
  status: "active",
  created_at: "2026-12-01T00:00:00Z",
  lifecycle_state: "ready" as const,
  dns_setup_mode: "manual" as const,
};

function listPaths(): string[] {
  return mockRequest.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => {
      try {
        return new URL(path, "http://localhost").pathname === "/api/v1/domains";
      } catch {
        return false;
      }
    });
}

function expectUnscopedList(paths: string[]) {
  expect(paths.length).toBeGreaterThan(0);
  for (const path of paths) {
    const params = new URL(path, "http://localhost").searchParams;
    expect(path.includes("domain_id")).toBe(false);
    expect(params.has("domain_id")).toBe(false);
    expect(params.get("page")).toBe("1");
    expect(params.get("page_size")).toBe("20");
  }
}

function mockDomainList(
  domains: unknown[] = [readyDomain],
  total = domains.length,
) {
  mockRequest.mockImplementation((path: string) => {
    const url = new URL(String(path), "http://localhost");
    if (url.pathname === "/api/v1/domains") {
      return Promise.resolve({ domains, total, page: 1, page_size: 20 });
    }
    if (url.pathname === "/api/v1/dns/credentials") {
      return Promise.resolve({ credentials: [] });
    }
    return Promise.resolve({});
  });
}

function TopBarProbe() {
  const domain = useOptionalConsoleDomain();
  return (
    <div data-testid="topbar-domain">{domain.selectedDomainId ?? "none"}</div>
  );
}

function SearchProbe() {
  const [params] = useSearchParams();
  return <div data-testid="search">{params.toString()}</div>;
}

function renderList(initialEntry = "/console/domains") {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = (): ReactElement => (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <TopBarProbe />
        <SearchProbe />
        <DomainListPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, rerenderPage: () => view.rerender(tree()) };
}

describe("DomainListPage", () => {
  beforeEach(() => {
    authState.permissions = ["domains:read", "domains:write"];
    authState.domainScope = "all";
    consoleDomain.selectedDomainId = null;
    mockRequest.mockReset();
    mockDomainList();
  });

  afterEach(() => {
    cleanup();
  });

  it.each([null, 42])(
    "loads every domain without domain_id when the top bar selection is %s",
    async (selectedDomainId) => {
      consoleDomain.selectedDomainId = selectedDomainId;
      renderList();

      expect(await screen.findByText("mail.example")).toBeTruthy();
      expect(screen.getByRole("button", { name: "管理" })).toBeTruthy();
      expect(screen.getByTestId("topbar-domain").textContent).toBe(
        selectedDomainId == null ? "none" : String(selectedDomainId),
      );
      expectUnscopedList(listPaths());
    },
  );

  it("keeps the full list after the top bar selection changes", async () => {
    const view = renderList();
    expect(await screen.findByText("mail.example")).toBeTruthy();
    expect(screen.getByTestId("topbar-domain").textContent).toBe("none");
    const before = listPaths().length;
    expectUnscopedList(listPaths());

    consoleDomain.selectedDomainId = 42;
    view.rerenderPage();
    expect(screen.getByTestId("topbar-domain").textContent).toBe("42");

    const refresh = screen.getByRole("button", { name: "刷新" });
    await waitFor(() => {
      expect(refresh).toHaveProperty("disabled", false);
    });
    fireEvent.click(refresh);

    await waitFor(() => {
      expect(listPaths().length).toBeGreaterThan(before);
    });
    expectUnscopedList(listPaths());
    expectUnscopedList(listPaths().slice(before));
  });

  it("hides add-domain and vault actions without domains:write", async () => {
    authState.permissions = ["domains:read"];
    renderList();

    expect(await screen.findByText("mail.example")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "dns.vault.title" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "page.domains.add" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "操作" })).toBeNull();
    expect(screen.getByRole("button", { name: "管理" })).toBeTruthy();
  });

  it("hides add-domain and vault actions when the domain scope is selected", async () => {
    authState.domainScope = "selected";
    renderList();

    expect(await screen.findByText("mail.example")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "dns.vault.title" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "page.domains.add" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "操作" })).toBeTruthy();
  });

  it("shows an empty state when the domain list is empty", async () => {
    mockDomainList([], 0);
    renderList();

    expect(await screen.findByText("page.domains.empty")).toBeTruthy();
    expect(screen.queryByText("mail.example")).toBeNull();
    expectUnscopedList(listPaths());
  });

  it("shows a load error and retries the unscoped list", async () => {
    let fail = true;
    mockRequest.mockImplementation((path: string) => {
      const url = new URL(String(path), "http://localhost");
      if (url.pathname === "/api/v1/domains") {
        if (fail) return Promise.reject(new Error("domains-down"));
        return Promise.resolve({
          domains: [readyDomain],
          total: 1,
          page: 1,
          page_size: 20,
        });
      }
      return Promise.resolve({ credentials: [] });
    });

    renderList();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("domains-down")).toBeTruthy();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "action.retry" }));

    expect(await screen.findByText("mail.example")).toBeTruthy();
    expect(screen.queryByText("domains-down")).toBeNull();
    expectUnscopedList(listPaths());
  });

  it("opens the DNS vault dialog from the header button", async () => {
    renderList();
    await screen.findByText("mail.example");

    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "dns.vault.title" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("dns.vault.title");
    expect(await screen.findByText("dns.vault.empty")).toBeTruthy();
    expect(
      mockRequest.mock.calls.some((call) =>
        String(call[0]).startsWith("/api/v1/dns/credentials"),
      ),
    ).toBe(true);
    expect(screen.getByTestId("search").textContent).toContain("vault=1");
  });

  it("opens the DNS vault from ?vault=1 and clears the param on close", async () => {
    renderList("/console/domains?vault=1");
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByTestId("search").textContent).toContain("vault=1");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "action.close" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.getByTestId("search").textContent ?? "").not.toContain(
      "vault=1",
    );
  });

  it("ignores ?vault=1 without domains:write", async () => {
    authState.permissions = ["domains:read"];
    renderList("/console/domains?vault=1&q=mail");
    expect(await screen.findByText("mail.example")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("search").textContent).toContain("vault=1");
  });

  it("opens the add-domain wizard from the header button", async () => {
    renderList();
    await screen.findByText("mail.example");

    fireEvent.click(screen.getByRole("button", { name: "page.domains.add" }));
    expect(await screen.findByText("添加邮件域名向导")).toBeTruthy();
    expect(screen.getByPlaceholderText("example.com")).toBeTruthy();
  });
});
