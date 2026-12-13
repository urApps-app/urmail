/**
 * Critical-path locks for the installed apps page (review P2, option C).
 *
 * Out of scope here:
 * - Step-Up retry, cancel, and 403 handling: plugins-installed-stepup.test.tsx
 * - Install wizard, Upgrade All success, purge uninstall, and batch-enable
 *   success: plugins-track3.test.tsx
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
import { PluginsInstalledPage } from "./plugins-installed-page";
import * as pluginsApi from "./api";

const h = vi.hoisted(() => ({
  isSuperAdmin: true,
  canWritePlugins: true,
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

// Presence only. Completing verification belongs to the step-up suite.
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

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof pluginsApi>();
  return {
    ...actual,
    listPlugins: vi.fn(),
    listSafeMode: vi.fn(),
    listCatalogUpdates: vi.fn(),
    enablePlugin: vi.fn(),
    disablePlugin: vi.fn(),
    uninstallPlugin: vi.fn(),
    restorePlugin: vi.fn(),
  };
});

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/console/plugins"]}>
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

async function enterBatchAndSelect(pluginId: "alpha" | "beta") {
  await screen.findByTestId("plugin-actions-alpha");
  fireEvent.click(screen.getByRole("button", { name: "Batch Select" }));
  const rowIndex = pluginId === "alpha" ? 0 : 1;
  const rows = screen.getAllByRole("checkbox", { name: "选择行" });
  fireEvent.click(rows[rowIndex]);
  expect(screen.getByText("已选 1 项")).toBeTruthy();
}

describe("PluginsInstalledPage critical paths", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.isSuperAdmin = true;
    h.canWritePlugins = true;
    vi.mocked(pluginsApi.listSafeMode).mockResolvedValue([]);
    vi.mocked(pluginsApi.listCatalogUpdates).mockResolvedValue([]);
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

  it("opens plugin-actions and lists Disable then Delete for an enabled plugin", async () => {
    renderPage();
    const { trigger, items } = await openActions("beta");

    expect(trigger.getAttribute("data-testid")).toBe("plugin-actions-beta");
    expect(menuLabels(items)).toEqual(["Disable", "Delete"]);
  });

  it("opens plugin-actions and lists Enable then Delete for a disabled plugin", async () => {
    renderPage();
    const { items } = await openActions("alpha");

    expect(menuLabels(items)).toEqual(["Enable", "Delete"]);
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

  it("shows batch enable and disable, and batch enable stops at Step-Up", async () => {
    renderPage();
    await enterBatchAndSelect("alpha");

    const batchEnable = screen.getByRole("button", { name: "Batch Enable" });
    const batchDisable = screen.getByRole("button", { name: "Batch Disable" });
    expect((batchEnable as HTMLButtonElement).disabled).toBe(false);
    expect((batchDisable as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(batchEnable);

    expect(await screen.findByTestId("mock-step-up")).toBeTruthy();
    expect(pluginsApi.enablePlugin).not.toHaveBeenCalled();
    expect(pluginsApi.disablePlugin).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("runs batch disable immediately, without a confirmation dialog", async () => {
    renderPage();
    await enterBatchAndSelect("beta");

    fireEvent.click(screen.getByRole("button", { name: "Batch Disable" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("mock-step-up")).toBeNull();
    await waitFor(() => {
      expect(pluginsApi.disablePlugin).toHaveBeenCalledTimes(1);
    });
    expect(pluginsApi.disablePlugin).toHaveBeenCalledWith("beta");
    expect(pluginsApi.enablePlugin).not.toHaveBeenCalled();
  });

  it("disables batch enable for a non-super admin who can still batch-disable", async () => {
    h.isSuperAdmin = false;
    renderPage();
    await enterBatchAndSelect("beta");

    const batchEnable = screen.getByRole("button", { name: "Batch Enable" });
    const batchDisable = screen.getByRole("button", { name: "Batch Disable" });
    expect((batchEnable as HTMLButtonElement).disabled).toBe(true);
    expect((batchDisable as HTMLButtonElement).disabled).toBe(false);
    expect(batchEnable.closest("span")?.getAttribute("title")).toBe(
      "error.SUPER_ADMIN_REQUIRED",
    );

    fireEvent.click(batchEnable);
    expect(screen.queryByTestId("mock-step-up")).toBeNull();
    expect(pluginsApi.enablePlugin).not.toHaveBeenCalled();
  });

  it("hides write actions when plugins:write is missing", async () => {
    h.canWritePlugins = false;
    h.isSuperAdmin = true;
    renderPage();

    await screen.findByRole("link", { name: "Alpha" });

    expect(screen.queryByTestId("plugin-actions-alpha")).toBeNull();
    expect(screen.queryByTestId("plugin-actions-beta")).toBeNull();
    expect(screen.queryByRole("button", { name: "Batch Select" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Upload .urplug" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Batch Enable" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Batch Disable" })).toBeNull();

    const switches = screen.getAllByRole("switch", {
      name: "page.open_platform.plugins.auto_update",
    });
    expect(switches).toHaveLength(2);
    for (const sw of switches) {
      expect((sw as HTMLButtonElement).disabled).toBe(true);
    }

    expect(screen.getAllByRole("link", { name: "Configure" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Browse Catalog" })).toBeTruthy();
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
    // Failure must not look like a loaded catalog. DataTable still mounts its
    // empty placeholder because it is not told about loadError; that heading
    // is not the pass condition for this case.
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

  it("shows a safe-mode alert when listSafeMode returns an unacked stage", async () => {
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
    expect(screen.queryByTestId("mock-step-up")).toBeNull();
  });
});
