import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginDetailPage } from "./plugin-detail-page";
import * as pluginsApi from "./api";

vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => ({
    isAuthenticated: true,
    isAdmin: true,
    isSuperAdmin: true,
    hasPermission: () => true,
  }),
}));

vi.mock("@/app/console-context", () => ({
  useConsoleBreadcrumb: () => {},
}));

vi.mock("@/features/openplatform/plugin-visibility-panel", () => ({
  PluginVisibilityPanel: () => <div data-testid="panel-visibility" />,
}));

vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => (err: unknown) =>
    err instanceof Error ? err.message : "Error",
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      typeof opts?.defaultValue === "string" ? opts.defaultValue : key,
    i18n: { language: "en" },
  }),
}));

vi.mock("./plugin-collections-panel", () => ({
  PluginCollectionsPanel: () => <div data-testid="panel-collections" />,
}));
vi.mock("./plugin-service-grant-panel", () => ({
  PluginServiceGrantPanel: () => <div data-testid="panel-service-grant" />,
}));
vi.mock("./plugin-capability-bindings-panel", () => ({
  PluginCapabilityBindingsPanel: () => <div data-testid="panel-bindings" />,
}));
vi.mock("./plugin-runtime-status-panel", () => ({
  PluginRuntimeStatusPanel: () => <div data-testid="panel-runtime" />,
}));

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof pluginsApi>()),
  listPlugins: vi.fn(),
  listCatalogUpdates: vi.fn(),
  getPluginConfig: vi.fn(),
}));

describe("PluginDetailPage keeps internal governance panels hidden", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
      devMode: false,
      plugins: [
        {
          id: "demo",
          plugin_id: "demo",
          version: "1.0.0",
          enabled: true,
          status: "running",
          manifest: { id: "demo", name: "Demo", version: "1.0.0" },
        },
      ],
    } as never);
    vi.mocked(pluginsApi.listCatalogUpdates).mockResolvedValue([]);
    vi.mocked(pluginsApi.getPluginConfig).mockResolvedValue({
      config: {},
      configured_secrets: {},
    });
  });
  afterEach(cleanup);

  it("does not mount internal governance / runtime / collections panels on the focused detail view", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/console/plugins/demo"]}>
          <Routes>
            <Route
              path="/console/plugins/:pluginId"
              element={<PluginDetailPage />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Demo" })).toBeTruthy(),
    );
    expect(screen.getByTestId("panel-visibility")).toBeTruthy();
    expect(screen.queryByTestId("panel-collections")).toBeNull();
    expect(screen.queryByTestId("panel-service-grant")).toBeNull();
    expect(screen.queryByTestId("panel-bindings")).toBeNull();
    expect(screen.queryByTestId("panel-runtime")).toBeNull();
  });
});
