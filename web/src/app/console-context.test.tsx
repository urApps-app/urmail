import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConsoleProvider, useConsoleContext } from "@/app/console-context";
import { consoleQueryKeys } from "@/lib/query/keys";

const DOMAIN_STORAGE_KEY = "urmail.console.domain_id";

const mockRequest = vi.hoisted(() => vi.fn());
const mockToast = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) =>
      opts?.defaultValue ?? key,
    i18n: { language: "zh-CN" },
  }),
}));

vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => ({
    isAuthenticated: true,
    isAdmin: true,
    isSuperAdmin: false,
    admin: { id: 1 },
    hasPermission: () => true,
    hasAnyPermission: () => true,
  }),
}));

vi.mock("@/lib/api/client", () => ({
  request: (...args: unknown[]) => mockRequest(...args),
}));

vi.mock("@/components/ui/toast", () => ({
  toast: (...args: unknown[]) => mockToast(...args),
}));

const pendingResolvers: Array<(value: unknown) => void> = [];

function createClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

function storeDomain(id: number) {
  window.sessionStorage.setItem(DOMAIN_STORAGE_KEY, String(id));
}

function seedScopedQueries(client: QueryClient) {
  client.setQueryData(consoleQueryKeys.mailboxes({ domain_id: 99 }), {
    items: [{ id: 1 }],
  });
  client.setQueryData(consoleQueryKeys.mailboxes({ page: 1 }), {
    items: [{ id: 2 }],
  });
  client.setQueryData(consoleQueryKeys.aliases({ domain_id: 99 }), {
    items: [{ id: 3 }],
  });
  client.setQueryData(consoleQueryKeys.deliveryQueue(), { queued: 4 });
  client.setQueryData(consoleQueryKeys.deliveryHealth("24h"), { ok: true });
  client.setQueryData(consoleQueryKeys.domains({ page: 1 }), {
    items: [{ id: 3 }],
  });
  client.setQueryData(consoleQueryKeys.overview, { ok: true });
}

function DomainProbe() {
  const { selectedDomainId, domainsLoading, domains } = useConsoleContext();
  return (
    <div>
      <span data-testid="selected">
        {selectedDomainId == null ? "none" : String(selectedDomainId)}
      </span>
      <span data-testid="loading">{String(domainsLoading)}</span>
      <span data-testid="domain-count">{String(domains.length)}</span>
    </div>
  );
}

function renderConsole(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <ConsoleProvider>
        <DomainProbe />
      </ConsoleProvider>
    </QueryClientProvider>,
  );
}

function mockDomains(domains: Array<{ id: number; fqdn: string }>) {
  mockRequest.mockImplementation((path: string) => {
    if (String(path).startsWith("/api/v1/domains")) {
      return Promise.resolve({
        domains,
        total: domains.length,
        page: 1,
        page_size: 100,
      });
    }
    return Promise.resolve({});
  });
}

function expectDomainListRequested() {
  const paths = mockRequest.mock.calls.map((call) => String(call[0]));
  expect(paths).toContain("/api/v1/domains?page_size=100");
}

describe("ConsoleProvider stale domain reset", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    mockRequest.mockReset();
    mockToast.mockReset();
  });

  afterEach(() => {
    for (const resolve of pendingResolvers) resolve({});
    pendingResolvers.length = 0;
    cleanup();
  });

  it("keeps the selected domain when it is still in the loaded list", async () => {
    storeDomain(7);
    mockDomains([{ id: 7, fqdn: "mail.example" }]);
    const client = createClient();
    seedScopedQueries(client);
    renderConsole(client);

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
      expect(screen.getByTestId("domain-count").textContent).toBe("1");
    });

    expect(screen.getByTestId("selected").textContent).toBe("7");
    expect(window.sessionStorage.getItem(DOMAIN_STORAGE_KEY)).toBe("7");
    expect(mockToast).not.toHaveBeenCalled();
    expect(
      client.getQueryData(consoleQueryKeys.mailboxes({ domain_id: 99 })),
    ).toEqual({ items: [{ id: 1 }] });
    expect(client.getQueryData(consoleQueryKeys.deliveryQueue())).toEqual({
      queued: 4,
    });
    expectDomainListRequested();
  });

  it("resets a missing domain after success, toasts, and clears scoped queries", async () => {
    storeDomain(99);
    mockDomains([{ id: 3, fqdn: "other.example" }]);
    const client = createClient();
    seedScopedQueries(client);
    renderConsole(client);

    await waitFor(() => {
      expect(screen.getByTestId("selected").textContent).toBe("none");
    });

    expect(screen.getByTestId("loading").textContent).toBe("false");
    expect(screen.getByTestId("domain-count").textContent).toBe("1");
    expect(window.sessionStorage.getItem(DOMAIN_STORAGE_KEY)).toBeNull();
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith({
      title: "console.domain_context.reset_to_all",
      variant: "warning",
    });
    expect(
      client.getQueryData(consoleQueryKeys.mailboxes({ domain_id: 99 })),
    ).toBeUndefined();
    expect(
      client.getQueryData(consoleQueryKeys.mailboxes({ page: 1 })),
    ).toBeUndefined();
    expect(
      client.getQueryData(consoleQueryKeys.aliases({ domain_id: 99 })),
    ).toBeUndefined();
    expect(
      client.getQueryData(consoleQueryKeys.deliveryQueue()),
    ).toBeUndefined();
    expect(
      client.getQueryData(consoleQueryKeys.deliveryHealth("24h")),
    ).toBeUndefined();
    expect(
      client.getQueryCache().findAll({ queryKey: ["console", "mailboxes"] }),
    ).toEqual([]);
    expect(
      client.getQueryCache().findAll({ queryKey: ["console", "aliases"] }),
    ).toEqual([]);
    expect(
      client.getQueryCache().findAll({ queryKey: ["console", "delivery"] }),
    ).toEqual([]);
    expect(client.getQueryData(consoleQueryKeys.domains({ page: 1 }))).toEqual({
      items: [{ id: 3 }],
    });
    expect(client.getQueryData(consoleQueryKeys.overview)).toEqual({
      ok: true,
    });
    expect(client.getQueryData(["console", "context-domains"])).toMatchObject({
      domains: [{ id: 3, fqdn: "other.example" }],
    });
    expectDomainListRequested();
  });

  it("does not reset while the domain list is loading", async () => {
    storeDomain(42);
    mockRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          pendingResolvers.push(resolve);
        }),
    );
    const client = createClient();
    seedScopedQueries(client);
    renderConsole(client);

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalled();
      expect(screen.getByTestId("loading").textContent).toBe("true");
    });

    expect(screen.getByTestId("selected").textContent).toBe("42");
    expect(window.sessionStorage.getItem(DOMAIN_STORAGE_KEY)).toBe("42");
    expect(mockToast).not.toHaveBeenCalled();
    expect(
      client.getQueryData(consoleQueryKeys.mailboxes({ domain_id: 99 })),
    ).toEqual({ items: [{ id: 1 }] });
    expect(
      client.getQueryData(consoleQueryKeys.aliases({ domain_id: 99 })),
    ).toEqual({ items: [{ id: 3 }] });
    expect(client.getQueryData(consoleQueryKeys.deliveryHealth("24h"))).toEqual(
      { ok: true },
    );
    expectDomainListRequested();
  });

  it("does not reset when the domain list query fails", async () => {
    storeDomain(99);
    mockRequest.mockRejectedValue(new Error("domains failed"));
    const client = createClient();
    seedScopedQueries(client);
    renderConsole(client);

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalled();
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    expect(screen.getByTestId("selected").textContent).toBe("99");
    expect(screen.getByTestId("domain-count").textContent).toBe("0");
    expect(window.sessionStorage.getItem(DOMAIN_STORAGE_KEY)).toBe("99");
    expect(mockToast).not.toHaveBeenCalled();
    expect(client.getQueryData(consoleQueryKeys.deliveryQueue())).toEqual({
      queued: 4,
    });
    expectDomainListRequested();
  });

  it("does not reset when a full first page may hide the selected domain", async () => {
    storeDomain(999);
    const domains = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      fqdn: `d${i + 1}.example`,
    }));
    mockRequest.mockImplementation((path: string) => {
      if (String(path).startsWith("/api/v1/domains")) {
        return Promise.resolve({
          domains,
          total: 250,
          page: 1,
          page_size: 100,
        });
      }
      return Promise.resolve({});
    });
    const client = createClient();
    seedScopedQueries(client);
    renderConsole(client);

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
      expect(screen.getByTestId("domain-count").textContent).toBe("100");
    });

    expect(screen.getByTestId("selected").textContent).toBe("999");
    expect(window.sessionStorage.getItem(DOMAIN_STORAGE_KEY)).toBe("999");
    expect(mockToast).not.toHaveBeenCalled();
    expectDomainListRequested();
  });
});
