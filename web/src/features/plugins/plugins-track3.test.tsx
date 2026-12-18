import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExtensionInstallDialog } from "./extension-install-dialog";
import { PluginsInstalledPage } from "./plugins-installed-page";
import { PluginsGovernanceTabs } from "./plugins-governance-tabs";
import * as pluginsApi from "./api";

vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => ({
    isAuthenticated: true,
    isAdmin: true,
    hasPermission: () => true,
    isSuperAdmin: true,
  }),
}));

vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => (err: unknown) =>
    err instanceof Error ? err.message : "Error",
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      typeof opts?.defaultValue === "string"
        ? opts.defaultValue.replace(/\{\{(\w+)\}\}/g, (_, k) =>
            String(opts[k] ?? ""),
          )
        : key,
  }),
}));

vi.mock("@/features/openplatform/step-up-dialog", () => ({
  StepUpDialog: ({
    open,
    onVerified,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onVerified: (token: string) => void;
  }) =>
    open ? (
      <div data-testid="mock-step-up">
        <button type="button" onClick={() => onVerified("step-up-token-123")}>
          Verify Step-Up
        </button>
      </div>
    ) : null,
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof pluginsApi>();
  return {
    ...actual,
    listPlugins: vi.fn(),
    listSafeMode: vi.fn(),
    listCatalogUpdates: vi.fn(),
    previewCatalogTarget: vi.fn(),
    inspectPluginPackage: vi.fn(),
    uploadPluginPackage: vi.fn(),
    uninstallPlugin: vi.fn(),
    enablePlugin: vi.fn(),
    disablePlugin: vi.fn(),
    commitCatalogTarget: vi.fn(),
  };
});

describe("Track 3: Plugin Install Wizard, Batch Ops & Safe Uninstall", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(pluginsApi.listSafeMode).mockResolvedValue([]);
    vi.mocked(pluginsApi.listCatalogUpdates).mockResolvedValue([
      {
        id: "alpha-plugin",
        kind: "plugin",
        current_version: "1.0.0",
        source_name: "official",
        source_id: 1,
        publisher: "urmail",
        release: { version: "1.1.0", digest: "sha256:abc" },
      },
    ]);
    vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
      devMode: false,
      plugins: [
        {
          id: "alpha-plugin",
          plugin_id: "alpha-plugin",
          catalog_source_id: 1,
          name: "Alpha Plugin",
          version: "1.0.0",
          enabled: false,
          status: "stopped",
          approved_by_operator: true,
          manifest: {
            id: "alpha-plugin",
            name: "Alpha Plugin",
            version: "1.0.0",
            scopes: ["mail:read"],
          },
        },
        {
          id: "beta-plugin",
          plugin_id: "beta-plugin",
          name: "Beta Plugin",
          version: "2.0.0",
          enabled: true,
          status: "running",
          approved_by_operator: true,
          manifest: {
            id: "beta-plugin",
            name: "Beta Plugin",
            version: "2.0.0",
            scopes: [],
          },
        },
      ],
    } as never);
    vi.mocked(pluginsApi.previewCatalogTarget).mockImplementation(
      async (target) => ({
        id: target.id,
        publisher: "urmail",
        source_id: 1,
        signature_valid: true,
        active_version: target.active_version,
        visibility: "none",
        review_id: "reviewed",
        release: {
          ...target.release,
          scopes: ["mail:read"],
          delegated_scopes: ["mail:write"],
          allowed_hosts: ["api.example.com"],
          host_capabilities: ["net:http@1"],
        },
      }),
    );
    vi.mocked(pluginsApi.commitCatalogTarget).mockResolvedValue({
      plugin: {
        id: "demo-plugin",
        plugin_id: "demo-plugin",
        enabled: true,
      } as never,
    });
    vi.mocked(pluginsApi.uninstallPlugin).mockResolvedValue();
    vi.mocked(pluginsApi.enablePlugin).mockResolvedValue();
    vi.mocked(pluginsApi.disablePlugin).mockResolvedValue();
  });

  afterEach(() => {
    cleanup();
  });

  it("binds the selected version and enables only after explicit approval", async () => {
    const onSuccess = vi.fn();
    render(
      <MemoryRouter initialEntries={["/console/plugins/catalog"]}>
        <Routes>
          <Route
            path="/console/plugins/catalog"
            element={
              <ExtensionInstallDialog
                open={true}
                onOpenChange={vi.fn()}
                mode="catalog"
                catalogEntry={{
                  id: "demo-plugin",
                  name: "Demo Plugin",
                  publisher: "urmail",
                  source_id: 1,
                  compatible: true,
                  latest_version: "2.0.0",
                  release: { version: "1.0.0", digest: "sha256:abc" },
                  releases: [{ version: "2.0.0" }, { version: "1.0.0" }],
                }}
                onSuccess={onSuccess}
              />
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Demo Plugin")).toBeTruthy();
    expect(screen.getByText("mail:read")).toBeTruthy();
    expect(screen.getByText("mail:write")).toBeTruthy();
    expect(screen.getByText("net:http@1")).toBeTruthy();
    expect(screen.getByText("api.example.com")).toBeTruthy();
    expect(screen.getByRole("checkbox").getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(
      screen.getByRole("button", { name: "page.plugins.wizard_install_only" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(
      screen.getByRole("button", {
        name: "page.plugins.wizard_install_and_enable",
      }),
    );
    fireEvent.click(screen.getByText("Verify Step-Up"));

    await waitFor(() => {
      expect(pluginsApi.commitCatalogTarget).toHaveBeenCalledWith(
        "install",
        expect.objectContaining({
          review_id: "reviewed",
          release: expect.objectContaining({
            version: "1.0.0",
            digest: "sha256:abc",
          }),
        }),
        true,
        "step-up-token-123",
      );
    });
    expect(await screen.findByText("catalog.result.enabled")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "workspace.apps.settings" }),
    ).toBeTruthy();
    expect(onSuccess).toHaveBeenCalledWith({
      pluginId: "demo-plugin",
      enabled: true,
    });
  });

  it("PluginsInstalledPage supports Upgrade All, batch enable/disable, and safe uninstall with purgeData", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/console/plugins"]}>
          <Routes>
            <Route path="/console/plugins" element={<PluginsInstalledPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Alpha Plugin")).toBeTruthy();
    });

    // Upgrade All (1) button is shown
    const upgradeAllBtn = screen.getByRole("button", {
      name: /Upgrade All \(1\)/,
    });
    fireEvent.click(upgradeAllBtn);
    expect(await screen.findByText("catalog.package_verified")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "catalog.confirm_updates" }),
    );
    fireEvent.click(screen.getByText("Verify Step-Up"));
    await waitFor(() => {
      expect(pluginsApi.commitCatalogTarget).toHaveBeenCalledWith(
        "upgrade",
        expect.objectContaining({
          review_id: "reviewed",
          id: "alpha-plugin",
          active_version: "1.0.0",
        }),
        false,
        "step-up-token-123",
      );
    });
    expect(await screen.findByText("catalog.result.updated")).toBeTruthy();
    fireEvent.click(screen.getByTestId("catalog-close"));

    // Enable Alpha Plugin directly via inline toggle + Step-Up
    fireEvent.click(screen.getByTestId("plugin-toggle-alpha-plugin"));
    fireEvent.click(screen.getByRole("button", { name: "Verify Step-Up" }));

    await waitFor(() => {
      expect(pluginsApi.enablePlugin).toHaveBeenCalledWith(
        "alpha-plugin",
        "step-up-token-123",
        undefined,
      );
    });

    // Safe Uninstall with purgeData checked
    fireEvent.keyDown(screen.getByTestId("plugin-actions-alpha-plugin"), {
      key: "Enter",
    });
    const deleteItem = await screen.findByRole("menuitem", { name: "卸载" });
    fireEvent.click(deleteItem);

    expect(
      screen.getByText(
        "Saved configuration, secrets, and user data are preserved by default (recoverable on reinstall).",
      ),
    ).toBeTruthy();

    const purgeCheckbox = screen.getByRole("checkbox", {
      name: /Also permanently delete all configuration and user data/,
    });
    fireEvent.click(purgeCheckbox);
    fireEvent.click(screen.getByRole("button", { name: "Confirm Uninstall" }));
    fireEvent.click(screen.getByRole("button", { name: "Verify Step-Up" }));

    await waitFor(() => {
      expect(pluginsApi.uninstallPlugin).toHaveBeenCalledWith(
        "alpha-plugin",
        "step-up-token-123",
        true,
      );
    });
  });

  it("PluginsInstalledPage offers a re-approval entry for a staged upgrade (pending_reapproval)", async () => {
    vi.mocked(pluginsApi.listCatalogUpdates).mockResolvedValue([]);
    vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
      devMode: false,
      plugins: [
        {
          id: "staged-plugin",
          plugin_id: "staged-plugin",
          name: "Staged Plugin",
          version: "2.0.0",
          active_version: "1.0.0",
          staged_version: "2.0.0",
          enabled: true,
          status: "pending_reapproval",
          approved_by_operator: true,
          permission_diff: { added_host_capabilities: ["net:http@1"] },
          manifest: {
            id: "staged-plugin",
            name: "Staged Plugin",
            version: "1.0.0",
            scopes: [],
          },
        },
      ],
    } as never);
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/console/plugins"]}>
          <Routes>
            <Route path="/console/plugins" element={<PluginsInstalledPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Staged Plugin")).toBeTruthy();
    });
    expect(
      screen.getByRole("button", { name: "Approve & Restore" }),
    ).toBeTruthy();
  });

  it("PluginsGovernanceTabs omits retired actions while keeping active app navigation", () => {
    render(
      <MemoryRouter initialEntries={["/console/plugins/sources"]}>
        <PluginsGovernanceTabs active="installed" />
      </MemoryRouter>,
    );

    expect(
      screen.queryByRole("tab", { name: "Catalog Sources & Publishers" }),
    ).toBeNull();
    expect(
      screen.queryByRole("tab", { name: "Capabilities & Upgrade Preflight" }),
    ).toBeNull();
    expect(
      screen
        .getByRole("tab", { name: "Installed apps" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });
});
