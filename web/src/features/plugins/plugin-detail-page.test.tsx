import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginDetailPage } from "./plugin-detail-page";
import * as pluginsApi from "./api";

const breadcrumbMock = vi.hoisted(() => vi.fn());

vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => ({
    isAuthenticated: true,
    isAdmin: true,
    hasPermission: () => true,
    isSuperAdmin: true,
  }),
}));

vi.mock("@/app/console-context", () => ({
  useConsoleBreadcrumb: (label?: string | null) => breadcrumbMock(label),
}));

vi.mock("@/features/openplatform/plugin-visibility-panel", () => ({
  PluginVisibilityPanel: ({ pluginId }: { pluginId: string }) => (
    <div data-testid={`visibility-panel-${pluginId}`} />
  ),
}));

vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => (err: unknown) =>
    err instanceof Error ? err.message : "Error",
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      typeof opts?.defaultValue === "string" ? opts.defaultValue : key,
  }),
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof pluginsApi>();
  return {
    ...actual,
    listPlugins: vi.fn(),
    listCatalogUpdates: vi.fn(),
    getPluginConfig: vi.fn(),
  };
});

describe("PluginDetailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
      plugins: [
        {
          id: "external-mail",
          plugin_id: "external-mail",
          name: "External Mail",
          version: "1.2.0",
          enabled: true,
          status: "running",
          approved_by_operator: true,
          manifest: {
            id: "external-mail",
            name: "External Mail",
            version: "1.2.0",
            description: "Sync external IMAP accounts",
            scopes: ["mail:read"],
            config_schema: {
              type: "object",
              properties: {
                sync_interval: {
                  type: "string",
                  title: "Sync Interval",
                },
              },
            },
          },
        },
      ],
    } as never);
    vi.mocked(pluginsApi.listCatalogUpdates).mockResolvedValue([]);
    vi.mocked(pluginsApi.getPluginConfig).mockResolvedValue({
      config_version: '"v1"',
      config: { sync_interval: "5m" },
      configured_secrets: {},
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders focused single-page app detail with breadcrumb hook, back link, visibility, config, permissions, and danger zone", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/console/plugins/external-mail"]}>
          <Routes>
            <Route
              path="/console/plugins/:pluginId"
              element={<PluginDetailPage />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "External Mail" }),
      ).toBeTruthy();
    });

    // Sets topbar breadcrumb and does not render duplicate inline Breadcrumb nav
    expect(breadcrumbMock).toHaveBeenCalledWith("External Mail");
    expect(container.querySelector('nav[aria-label="Breadcrumb"]')).toBeNull();

    // Back link points to /console/plugins
    const backLink = screen.getByRole("link", { name: "应用中心" });
    expect(backLink.getAttribute("href")).toBe("/console/plugins");

    // 4 focused sections mounted directly without 6-tab SettingsShell bloat
    expect(screen.getByTestId("visibility-panel-external-mail")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByDisplayValue("5m")).toBeTruthy();
    });
    expect(screen.getByText("mail:read")).toBeTruthy();
    expect(screen.getByTestId("plugin-detail-uninstall")).toBeTruthy();
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
  });
});
