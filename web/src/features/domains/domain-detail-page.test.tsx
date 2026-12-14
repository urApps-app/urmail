import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DomainDetailPage } from "./domain-detail-page";

const authState = vi.hoisted(() => ({
  permissions: ["domains:read", "domains:write"] as string[],
}));

const mockRequest = vi.hoisted(() => vi.fn());

const translate = vi.hoisted(
  () => (key: string, opts?: { defaultValue?: string }) =>
    opts?.defaultValue ?? key,
);

const errorMessage = vi.hoisted(
  () => (err: unknown) =>
    err instanceof Error ? err.message : "REQUEST_FAILED",
);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: "zh-CN" },
  }),
}));

vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => ({
    hasPermission: (perm: string) => authState.permissions.includes(perm),
    domainScope: "all" as const,
    currentTenant: { role: "owner" },
  }),
  useAuth: () => ({
    hasPermission: (perm: string) => authState.permissions.includes(perm),
    domainScope: "all" as const,
    currentTenant: { role: "owner" },
  }),
}));

vi.mock("@/lib/api/client", () => ({
  request: mockRequest,
}));

vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => errorMessage,
}));

vi.mock("@/components/ui/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("./domain-dns-panel", async () => {
  const React = await import("react");
  return {
    DomainDNSPanel: () =>
      React.createElement("div", { "data-testid": "dns-panel-stub" }),
  };
});

vi.mock("./domain-transport-panel", async () => {
  const React = await import("react");
  return {
    DomainTransportPanel: () =>
      React.createElement("div", { "data-testid": "transport-panel-stub" }),
  };
});

vi.mock("./domain-authority-panel", async () => {
  const React = await import("react");
  return {
    DomainAuthorityPanel: () =>
      React.createElement("div", { "data-testid": "authority-panel-stub" }),
  };
});

const detailDomain = {
  id: 7,
  fqdn: "mail.example",
  mode: "delegated",
  status: "active",
  created_at: "2026-12-01T00:00:00Z",
  lifecycle_state: "ready",
  dns_setup_mode: "manual",
  provisioning_state: "ready",
};

function SearchProbe() {
  const { search } = useLocation();
  return <div data-testid="location-search">{search}</div>;
}

function renderDetail(search = "") {
  return render(
    <MemoryRouter initialEntries={[`/console/domains/7${search}`]}>
      <Routes>
        <Route
          path="/console/domains/:id"
          element={
            <>
              <DomainDetailPage />
              <SearchProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("DomainDetailPage", () => {
  beforeEach(() => {
    authState.permissions = ["domains:read", "domains:write"];
    mockRequest.mockReset();
    mockRequest.mockImplementation((path: string) => {
      if (String(path).startsWith("/api/v1/domains/7/dns/status")) {
        return Promise.resolve({
          health_status: "healthy",
          checked_at: "2026-12-01T00:00:00Z",
          records: [],
        });
      }
      if (String(path).startsWith("/api/v1/domains/7")) {
        return Promise.resolve({ domain: detailDomain });
      }
      return Promise.resolve({});
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("follows ?tab=dns and switches to security", async () => {
    renderDetail("?tab=dns");

    const dnsTab = await screen.findByRole("tab", { name: "DNS 配置与状态" });
    expect(dnsTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("mail.example")).toBeTruthy();
    expect(screen.getByTestId("dns-panel-stub")).toBeTruthy();
    expect(screen.queryByTestId("transport-panel-stub")).toBeNull();
    expect(screen.getByTestId("location-search").textContent).toBe("?tab=dns");

    fireEvent.click(screen.getByRole("tab", { name: "高级安全" }));

    expect(
      screen
        .getByRole("tab", { name: "高级安全" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByTestId("transport-panel-stub")).toBeTruthy();
    expect(screen.getByTestId("authority-panel-stub")).toBeTruthy();
    expect(screen.queryByTestId("dns-panel-stub")).toBeNull();
    expect(screen.getByTestId("location-search").textContent).toBe(
      "?tab=security",
    );

    fireEvent.click(screen.getByRole("tab", { name: "DNS 配置与状态" }));
    expect(screen.getByTestId("dns-panel-stub")).toBeTruthy();
    expect(screen.getByTestId("location-search").textContent).toBe("");
  });

  it.each(["security", "authority", "transport"])(
    "opens the security tab from ?tab=%s",
    async (tab) => {
      renderDetail(`?tab=${tab}`);

      const securityTab = await screen.findByRole("tab", { name: "高级安全" });
      expect(securityTab.getAttribute("aria-selected")).toBe("true");
      expect(screen.getByTestId("transport-panel-stub")).toBeTruthy();
      expect(screen.getByTestId("authority-panel-stub")).toBeTruthy();
      expect(screen.queryByTestId("dns-panel-stub")).toBeNull();
      expect(screen.getByTestId("location-search").textContent).toBe(
        `?tab=${tab}`,
      );
    },
  );

  it("shows the delete confirmation dialog", async () => {
    renderDetail();

    expect(
      await screen.findByRole("button", { name: "action.delete" }),
    ).toBeTruthy();
    expect(screen.queryByText("page.domains.delete_confirm_title")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "action.delete" }));

    expect(
      await screen.findByText("page.domains.delete_confirm_title"),
    ).toBeTruthy();
    expect(screen.getByText("page.domains.delete_confirm")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("hides the security tab and delete action without domains:write", async () => {
    authState.permissions = ["domains:read"];
    renderDetail("?tab=security");

    expect(
      await screen.findByRole("tab", { name: "DNS 配置与状态" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("tab", { name: "DNS 配置与状态" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.queryByRole("tab", { name: "高级安全" })).toBeNull();
    expect(screen.queryByRole("button", { name: "action.delete" })).toBeNull();
    expect(screen.queryByTestId("transport-panel-stub")).toBeNull();
    expect(screen.queryByTestId("dns-panel-stub")).toBeNull();
  });

  it("synchronizes expand toggle across expected and observed DKIM records and renders a single sync button", async () => {
    const longDkim = `v=DKIM1; k=rsa; p=${"A".repeat(120)}`;
    const longObserved = `v=DKIM1; k=rsa; p=${"B".repeat(120)}`;
    mockRequest.mockImplementation((path: string) => {
      if (String(path).startsWith("/api/v1/domains/7/dns/status")) {
        return Promise.resolve({
          health_status: "healthy",
          checked_at: "2026-12-01T00:00:00Z",
          records: [
            {
              type: "TXT",
              name: "dkim._domainkey.mail.example",
              expected: longDkim,
              observed: [longObserved],
              status: "ok",
              required: true,
            },
          ],
        });
      }
      if (String(path).startsWith("/api/v1/domains/7")) {
        return Promise.resolve({
          domain: { ...detailDomain, dns_setup_mode: "provider" },
        });
      }
      return Promise.resolve({});
    });

    renderDetail("?tab=dns");

    const expandButtons = await screen.findAllByRole("button", {
      name: "展开完整值",
    });
    expect(expandButtons).toHaveLength(2);
    expect(screen.getByText(longDkim).className).toContain("truncate");
    expect(screen.getByText(longObserved).className).toContain("truncate");

    // Clicking expand on observed expands both expected and observed together
    fireEvent.click(expandButtons[1]);
    expect(screen.getByText(longDkim).className).toContain("break-all");
    expect(screen.getByText(longObserved).className).toContain("break-all");
    expect(screen.getAllByRole("button", { name: "收起" })).toHaveLength(2);

    // Only one primary DNS sync button exists (top toolbar), not duplicated in bottom card
    expect(
      screen.getAllByRole("button", { name: "dns.check.resync" }),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "同步 DNS 记录" })).toBeNull();
  });
});
