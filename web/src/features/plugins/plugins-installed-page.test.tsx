/**
 * Critical-path locks for the unified Baota-style App Center page (`/console/plugins`).
 */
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
import * as declarativeApi from "@/features/declarative-apps/api";
import { PluginsInstalledPage } from "./plugins-installed-page";
import * as pluginsApi from "./api";

const h = vi.hoisted(() => ({
  isSuperAdmin: true,
  canWritePlugins: true,
  toastError: vi.fn(),
}));

vi.mock("@/components/ui/toast", () => ({
  toast: {
    error: (...args: unknown[]) => h.toastError(...args),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => ({
    isAuthenticated: true,
    isAdmin: true,
    isSuperAdmin: h.isSuperAdmin,
    hasPermission: (permission: string) =>
      permission === "plugins:write" ? h.canWritePlugins : true,
  }),
}));

vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => (err: unknown) =>
    `generic:${(err as { code?: string }).code ?? "unknown"}`,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      typeof opts?.defaultValue === "string"
        ? opts.defaultValue.replace(/\{\{(\w+)\}\}/g, (_, k) =>
            String(opts[k] ?? ""),
          )
        : key,
    i18n: { language: "en" },
  }),
}));

vi.mock("@/features/openplatform/step-up-dialog", () => ({
  StepUpDialog: ({
    open,
    onOpenChange,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
  }) =>
    open ? (
      <div data-testid="mock-step-up">
        <button type="button" onClick={() => onOpenChange(false)}>
          Cancel Step-Up
        </button>
      </div>
    ) : null,
}));

vi.mock("@/features/openplatform/plugin-visibility-panel", () => ({
  PluginVisibilityPanel: ({ pluginId }: { pluginId: string }) => (
    <div data-testid={`mock-visibility-panel-${pluginId}`} />
  ),
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof pluginsApi>();
  return {
    ...actual,
    listPlugins: vi.fn(),
    listSafeMode: vi.fn(),
    listCatalogUpdates: vi.fn(),
    listCatalogEntriesWithMeta: vi.fn(),
    syncAllCatalogSources: vi.fn(),
    getBuiltinAppVisibility: vi.fn(),
    putBuiltinAppVisibility: vi.fn(),
    enablePlugin: vi.fn(),
    disablePlugin: vi.fn(),
    uninstallPlugin: vi.fn(),
    restorePlugin: vi.fn(),
  };
});

vi.mock("@/features/declarative-apps/api", async (importOriginal) => {
  const actual = await importOriginal<typeof declarativeApi>();
  return {
    ...actual,
    listDeclarativeApps: vi.fn(),
  };
});

function renderPage(initialPath = "/console/plugins") {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/console/plugins" element={<PluginsInstalledPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function menuLabels(items: HTMLElement[]) {
  return items.map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim());
}

async function openActions(pluginId: string) {
  const trigger = await screen.findByTestId(`plugin-actions-${pluginId}`);
  fireEvent.keyDown(trigger, { key: "Enter" });
  const items = await screen.findAllByRole("menuitem");
  return { trigger, items };
}

describe("PluginsInstalledPage unified Baota-style App Store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.isSuperAdmin = true;
    h.canWritePlugins = true;
    vi.mocked(pluginsApi.listSafeMode).mockResolvedValue([]);
    vi.mocked(pluginsApi.listCatalogUpdates).mockResolvedValue([]);
    vi.mocked(pluginsApi.syncAllCatalogSources).mockResolvedValue({
      synced: 1,
      failed: 0,
    });
    vi.mocked(pluginsApi.listCatalogEntriesWithMeta).mockResolvedValue({
      entries: [
        {
          id: "external-mail",
          name: "External Mail",
          version: "4.0.4",
          publisher: "urmail",
          description: "Aggregate external mailboxes",
          compatible: true,
        },
      ],
      last_synced_at: undefined,
    });
    vi.mocked(pluginsApi.getBuiltinAppVisibility).mockResolvedValue({
      version: "rev1",
      visibility_mode: "all",
    });
    vi.mocked(pluginsApi.putBuiltinAppVisibility).mockResolvedValue({
      version: "rev1",
      visibility_mode: "all",
      deny_all: true,
    });
    vi.mocked(declarativeApi.listDeclarativeApps).mockResolvedValue([]);
    vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
      devMode: false,
      plugins: [
        {
          id: "alpha",
          plugin_id: "alpha",
          name: "Alpha",
          version: "1.0.0",
          enabled: false,
          status: "stopped",
          approved_by_operator: true,
          catalog_source_id: 1,
          auto_update: false,
          manifest: { id: "alpha", name: "Alpha", version: "1.0.0" },
        },
        {
          id: "beta",
          plugin_id: "beta",
          name: "Beta",
          version: "2.0.0",
          enabled: true,
          status: "running",
          approved_by_operator: true,
          catalog_source_id: 1,
          auto_update: false,
          manifest: { id: "beta", name: "Beta", version: "2.0.0" },
        },
      ],
    } as never);
    vi.mocked(pluginsApi.enablePlugin).mockResolvedValue();
    vi.mocked(pluginsApi.disablePlugin).mockResolvedValue();
    vi.mocked(pluginsApi.uninstallPlugin).mockResolvedValue();
    vi.mocked(pluginsApi.restorePlugin).mockResolvedValue();
  });

  afterEach(cleanup);

  it("renders single-page store with filter pills, built-ins, installed & available official apps, and no 5-tab bar", async () => {
    renderPage();
    await screen.findByRole("link", { name: "Alpha" });

    // No multi-tab governance or catalog-sources bar
    expect(screen.queryByText("Catalog Sources & Publishers")).toBeNull();
    expect(screen.queryByText("Capabilities & Upgrade Preflight")).toBeNull();

    // Filter pills with live counts: 2 installed + 1 available + 5 built-ins = 8
    expect(screen.getByTestId("store-filter-all").textContent).toContain("8");
    expect(screen.getByTestId("store-filter-installed").textContent).toContain(
      "7",
    );
    expect(screen.getByTestId("store-filter-builtin").textContent).toContain(
      "5",
    );
    expect(screen.getByTestId("store-filter-official").textContent).toContain(
      "3",
    );

    // Uninstalled catalog app has 1-click install CTA
    expect(screen.getByTestId("catalog-install-external-mail")).toBeTruthy();

    // Filter to built-ins hides official plugins
    fireEvent.click(screen.getByTestId("store-filter-builtin"));
    expect(screen.queryByRole("link", { name: "Alpha" })).toBeNull();
    expect(screen.getByTestId("builtin-scope-btn-tasks")).toBeTruthy();
    expect(screen.getByTestId("builtin-toggle-tasks")).toBeTruthy();
  });

  it("syncs initial category filter from URL ?filter=official", async () => {
    renderPage("/console/plugins?filter=official");
    await screen.findByRole("link", { name: "Alpha" });
    expect(
      screen.getByTestId("store-filter-official").getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.queryByTestId("builtin-toggle-tasks")).toBeNull();
  });

  it("opens plugin-actions and lists Disable then Uninstall for an enabled plugin", async () => {
    renderPage();
    const { trigger, items } = await openActions("beta");

    expect(trigger.getAttribute("data-testid")).toBe("plugin-actions-beta");
    expect(menuLabels(items)).toEqual(["Disable", "卸载"]);
  });

  it("opens plugin-actions and lists Enable then Uninstall for a disabled plugin", async () => {
    renderPage();
    const { items } = await openActions("alpha");

    expect(menuLabels(items)).toEqual(["Enable", "卸载"]);
  });

  it("asks for confirmation before uninstall and does not call the API yet", async () => {
    renderPage();
    const { items } = await openActions("beta");
    fireEvent.click(items[1]);

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Uninstall Beta");
    expect(dialog.textContent).toContain(
      "Saved configuration, secrets, and user data are preserved by default (recoverable on reinstall).",
    );
    expect(
      screen.getByRole("button", { name: "Confirm Uninstall" }),
    ).toBeTruthy();
    expect(pluginsApi.uninstallPlugin).not.toHaveBeenCalled();
    expect(screen.queryByTestId("mock-step-up")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(pluginsApi.uninstallPlugin).not.toHaveBeenCalled();
  });

  it("toggles built-in tasks app via putBuiltinAppVisibility and opens visibility drawer", async () => {
    renderPage();
    const tasksToggle = await screen.findByTestId("builtin-toggle-tasks");
    fireEvent.click(tasksToggle);
    await waitFor(() => {
      expect(pluginsApi.putBuiltinAppVisibility).toHaveBeenCalledWith("tasks", {
        version: "rev1",
        deny_all: true,
      });
    });

    fireEvent.click(screen.getByTestId("builtin-scope-btn-tasks"));
    expect(
      await screen.findByTestId("mock-visibility-panel-tasks"),
    ).toBeTruthy();
  });

  it("never writes an unknown visibility policy and retries just that app", async () => {
    vi.mocked(pluginsApi.getBuiltinAppVisibility).mockRejectedValueOnce(
      new Error("offline"),
    );
    renderPage();
    const retry = await screen.findByTestId("builtin-retry-tasks");
    expect(screen.queryByTestId("builtin-toggle-tasks")).toBeNull();
    expect(pluginsApi.putBuiltinAppVisibility).not.toHaveBeenCalled();
    fireEvent.click(retry);
    expect(await screen.findByTestId("builtin-toggle-tasks")).toBeTruthy();
    expect(pluginsApi.getBuiltinAppVisibility).toHaveBeenCalledTimes(3);
  });

  it("does not infer an update from the latest version or offer install to a non-super-admin", async () => {
    h.isSuperAdmin = false;
    vi.mocked(pluginsApi.listCatalogEntriesWithMeta).mockResolvedValue({
      entries: [
        {
          id: "alpha",
          name: "Alpha",
          release: { version: "9.0.0", digest: "sha256:abc" },
        },
        {
          id: "any",
          name: "Any",
          release: { version: "3.0.0", digest: "sha256:def" },
        },
      ],
      verified: true,
      sequence: 50,
    });
    renderPage();
    const install = await screen.findByTestId("catalog-install-any");
    expect((install as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("plugin-upgrade-alpha")).toBeNull();
    expect(screen.getByText("catalog.index_verified")).toBeTruthy();
  });

  it("keeps CLI provenance and blocks unverified updates and revoked activation", async () => {
    const plugins = ["linked", "manual"].map((id, i) => ({
      id,
      plugin_id: id,
      install_source: "cli",
      publisher: "urmail",
      version: "1.0.0",
      catalog_source_id: i === 0 ? 1 : 0,
      enabled: false,
      auto_update: false,
      manifest: { id, name: id, version: "1.0.0" },
    }));
    vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
      devMode: false,
      plugins,
    } as never);
    vi.mocked(pluginsApi.listCatalogEntriesWithMeta).mockResolvedValue({
      entries: plugins.map(({ id }) => ({
        id,
        name: id,
        publisher: "urmail",
        source_id: 1,
        installed_release_status: "revoked",
      })),
    });
    renderPage();
    await screen.findByTestId("plugin-toggle-linked");
    expect(
      (screen.getByTestId("plugin-toggle-linked") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId("plugin-toggle-manual") as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(screen.getByText(/cli · catalog.linked/)).toBeTruthy();
    expect(screen.getByText(/cli · catalog.unlinked/)).toBeTruthy();
    const switches = screen.getAllByRole("switch", {
      name: "page.open_platform.plugins.auto_update",
    });
    expect(
      switches.filter((sw) => (sw as HTMLButtonElement).disabled),
    ).toHaveLength(1);
  });

  it("hides write actions when plugins:write is missing", async () => {
    h.canWritePlugins = false;
    h.isSuperAdmin = true;
    renderPage();

    await screen.findByRole("link", { name: "Alpha" });

    expect(screen.queryByTestId("plugin-actions-alpha")).toBeNull();
    expect(screen.queryByTestId("plugin-actions-beta")).toBeNull();
    expect(screen.queryByTestId("app-center-more-actions")).toBeNull();
    expect(screen.queryByTestId("catalog-install-external-mail")).toBeNull();

    const switches = screen.getAllByRole("switch", {
      name: "page.open_platform.plugins.auto_update",
    });
    expect(switches).toHaveLength(2);
    for (const sw of switches) {
      expect((sw as HTMLButtonElement).disabled).toBe(true);
    }

    expect(screen.getAllByRole("link", { name: "设置" })).toHaveLength(2);
  });

  it("shows a load error when listPlugins fails and does not render plugin rows", async () => {
    vi.mocked(pluginsApi.listPlugins).mockRejectedValue(
      Object.assign(new Error("list failed"), { code: "PLUGIN_LIST_FAILED" }),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Failed to load");
    expect(alert.textContent).toContain("generic:PLUGIN_LIST_FAILED");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Alpha" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Beta" })).toBeNull();
  });

  it("shows re-approval for a pending plugin and does not restore before confirmation", async () => {
    vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
      devMode: false,
      plugins: [
        {
          id: "staged",
          plugin_id: "staged",
          name: "Staged",
          version: "2.0.0",
          enabled: true,
          status: "pending_reapproval",
          approved_by_operator: true,
          permission_diff: { added_scopes: ["mail:send"] },
          manifest: { id: "staged", name: "Staged", version: "2.0.0" },
        },
      ],
    } as never);
    renderPage();

    expect(
      await screen.findByText("Expanded permissions require re-approval"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve & Restore" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("mail:send");
    expect(
      (
        screen.getByRole("button", {
          name: "page.open_platform.plugins.reapproval_proceed",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(pluginsApi.restorePlugin).not.toHaveBeenCalled();
    expect(screen.queryByTestId("mock-step-up")).toBeNull();
  });

  it("discloses the five expansion categories in the re-approval dialog (F-aa08bccac0)", async () => {
    vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
      devMode: false,
      plugins: [
        {
          id: "staged-expansion",
          plugin_id: "staged-expansion",
          name: "Staged Expansion",
          version: "2.0.0",
          enabled: true,
          status: "pending_reapproval",
          approved_by_operator: true,
          permission_diff: {
            added_collections: ["crm_contacts"],
            added_declarative_ops: ["op:fetch:read:crm_contacts"],
            added_published_events: ["crm.contact.created"],
            added_provides: ["cap:crm.crm_contacts@1"],
            added_requires: ["cap:core.notes@1"],
          },
          manifest: {
            id: "staged-expansion",
            name: "Staged Expansion",
            version: "2.0.0",
          },
        },
      ],
    } as never);
    renderPage();

    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Restore" }),
    );
    const dialog = await screen.findByRole("dialog");
    // Every added permission must be visible before the super admin can
    // confirm approve_expanded:true — the dialog used to omit these five
    // categories entirely, so an expansion could be approved unseen.
    expect(dialog.textContent).toContain("crm_contacts");
    expect(dialog.textContent).toContain("op:fetch:read:crm_contacts");
    expect(dialog.textContent).toContain("crm.contact.created");
    expect(dialog.textContent).toContain("cap:crm.crm_contacts@1");
    expect(dialog.textContent).toContain("cap:core.notes@1");
  });

  it("shows a safe-mode alert ONLY when listSafeMode returns an unacked stage", async () => {
    vi.mocked(pluginsApi.listSafeMode).mockResolvedValue([
      {
        stage: "smtp.inbound",
        reason: "inbound hook halted",
        entered_at: "2026-12-13T00:00:00Z",
      },
    ]);
    renderPage();

    const alert = await screen.findByRole("status");
    expect(alert.textContent).toContain(
      "page.open_platform.plugins.safe_mode_title",
    );
    expect(alert.textContent).toContain("inbound hook halted");
    expect(
      screen.getByRole("button", {
        name: "page.open_platform.plugins.ack_safe_mode",
      }),
    ).toBeTruthy();
  });

  it.each(["sources", "governance"])(
    "explains a retired %s deep link without starting a sync",
    async (name) => {
      renderPage("/console/plugins?retired=" + name);
      expect(await screen.findByText("console.retired." + name)).toBeTruthy();
      expect(pluginsApi.syncAllCatalogSources).not.toHaveBeenCalled();
    },
  );
  it("surfaces catalog sync errors on Refresh and omits the retired Manage Sources menu item", async () => {
    vi.mocked(pluginsApi.syncAllCatalogSources).mockResolvedValue({
      synced: 0,
      failed: 1,
      errors: [
        {
          source_id: 1,
          name: "official",
          error: "catalog: index signature verification failed",
        },
      ],
    });
    renderPage();
    await screen.findByRole("link", { name: "Alpha" });

    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(h.toastError).toHaveBeenCalledWith(
        "Catalog sync failed: official: catalog: index signature verification failed",
      );
    });

    const moreTrigger = screen.getByTestId("app-center-more-actions");
    fireEvent.keyDown(moreTrigger, { key: "Enter" });
    await screen.findByTestId("app-center-import-declarative");
    expect(screen.queryByTestId("app-center-manage-sources")).toBeNull();
  });
});
