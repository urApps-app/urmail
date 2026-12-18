import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "@/lib/api/client";
import { PluginDetailPage } from "./plugin-detail-page";
import * as pluginsApi from "./api";

const h = vi.hoisted(() => ({
  isSuperAdmin: true,
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => ({
    isAuthenticated: true,
    isAdmin: true,
    isSuperAdmin: h.isSuperAdmin,
    hasPermission: () => true,
  }),
}));

vi.mock("@/app/console-context", () => ({
  useConsoleBreadcrumb: () => {},
}));

vi.mock("@/components/ui/toast", () => ({
  toast: Object.assign(vi.fn(), {
    success: h.toastSuccess,
    error: h.toastError,
    warning: vi.fn(),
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

vi.mock("@/features/openplatform/plugin-visibility-panel", () => ({
  PluginVisibilityPanel: () => null,
}));

// Mirrors the real dialog: close first, then report the token.
vi.mock("@/features/openplatform/step-up-dialog", () => ({
  StepUpDialog: ({
    open,
    onOpenChange,
    onVerified,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onVerified: (token: string) => void;
  }) =>
    open ? (
      <div data-testid="mock-step-up">
        <button
          type="button"
          onClick={() => {
            onOpenChange(false);
            onVerified("tok-1");
          }}
        >
          Verify Step-Up
        </button>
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
    listCatalogUpdates: vi.fn(),
    listCatalogEntriesWithMeta: vi.fn().mockResolvedValue({ entries: [] }),
    getPluginConfig: vi.fn(),
    setPluginAutoUpdate: vi.fn(),
    uninstallPlugin: vi.fn(),
    restorePlugin: vi.fn(),
  };
});

const stepUpRequired = () =>
  new ApiRequestError(401, { error: { code: "STEP_UP_REQUIRED" } });
const forbidden = () =>
  new ApiRequestError(403, { error: { code: "FORBIDDEN" } });
const reapprovalRequired = () =>
  new ApiRequestError(400, { error: { code: "REAPPROVAL_REQUIRED" } });

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/console/plugins/demo"]}>
        <Routes>
          <Route
            path="/console/plugins/:pluginId"
            element={<PluginDetailPage />}
          />
          <Route path="/console/plugins" element={<div>App Center Home</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function clickButton(name: string) {
  const button = await screen.findByRole("button", { name });
  await act(async () => fireEvent.click(button));
}

async function clickStepUp(name: "Verify Step-Up" | "Cancel Step-Up") {
  await act(async () =>
    fireEvent.click(await screen.findByRole("button", { name })),
  );
}

describe("PluginDetailPage Step-Up for super-admin lifecycle operations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.isSuperAdmin = true;
    vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
      devMode: false,
      plugins: [
        {
          id: "demo",
          plugin_id: "demo",
          version: "1.0.0",
          active_version: "1.0.0",
          enabled: true,
          status: "running",
          approved_by_operator: true,
          catalog_source_id: 1,
          auto_update: false,
          manifest: { id: "demo", name: "Demo", version: "1.0.0" },
        },
      ],
    } as never);
    vi.mocked(pluginsApi.listCatalogUpdates).mockResolvedValue([]);
    vi.mocked(pluginsApi.getPluginConfig).mockResolvedValue({
      config: {},
      configured_secrets: {},
    });
    vi.mocked(pluginsApi.setPluginAutoUpdate).mockResolvedValue();
    vi.mocked(pluginsApi.uninstallPlugin).mockResolvedValue();
    vi.mocked(pluginsApi.restorePlugin).mockResolvedValue();
  });

  afterEach(cleanup);

  describe("auto-update", () => {
    async function toggle() {
      renderPage();
      const sw = await screen.findByRole("switch", {
        name: "page.open_platform.plugins.auto_update",
      });
      await act(async () => fireEvent.click(sw));
    }

    it("retries once with the Step-Up token", async () => {
      vi.mocked(pluginsApi.setPluginAutoUpdate)
        .mockRejectedValueOnce(stepUpRequired())
        .mockResolvedValueOnce();
      await toggle();
      await clickStepUp("Verify Step-Up");

      await waitFor(() =>
        expect(pluginsApi.setPluginAutoUpdate).toHaveBeenCalledTimes(2),
      );
      expect(vi.mocked(pluginsApi.setPluginAutoUpdate).mock.calls).toEqual([
        ["demo", true, undefined],
        ["demo", true, "tok-1"],
      ]);
    });

    it("cancelling Step-Up does not retry", async () => {
      vi.mocked(pluginsApi.setPluginAutoUpdate).mockRejectedValue(
        stepUpRequired(),
      );
      await toggle();
      await clickStepUp("Cancel Step-Up");

      expect(pluginsApi.setPluginAutoUpdate).toHaveBeenCalledTimes(1);
      expect(h.toastError).not.toHaveBeenCalled();
    });

    it("403 FORBIDDEN shows the super-admin message without Step-Up", async () => {
      vi.mocked(pluginsApi.setPluginAutoUpdate).mockRejectedValue(forbidden());
      await toggle();

      await waitFor(() => expect(h.toastError).toHaveBeenCalledTimes(1));
      expect(h.toastError).toHaveBeenCalledWith("error.SUPER_ADMIN_REQUIRED");
      expect(screen.queryByTestId("mock-step-up")).toBeNull();
    });
  });

  describe("danger zone uninstall", () => {
    it("confirms purgeData and uninstalls behind Step-Up then returns to /console/plugins", async () => {
      renderPage();
      const uninstallBtn = await screen.findByTestId("plugin-detail-uninstall");
      await act(async () => fireEvent.click(uninstallBtn));

      const purgeCheckbox = await screen.findByRole("checkbox");
      fireEvent.click(purgeCheckbox);
      await clickButton("Confirm Uninstall");
      await clickStepUp("Verify Step-Up");

      await waitFor(() =>
        expect(pluginsApi.uninstallPlugin).toHaveBeenCalledWith(
          "demo",
          "tok-1",
          true,
        ),
      );
      expect(await screen.findByText("App Center Home")).toBeTruthy();
    });
  });

  describe("restore / re-approval", () => {
    it("REAPPROVAL_REQUIRED on a plain restore asks for explicit confirmation, then sends approve_expanded with Step-Up", async () => {
      vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
        devMode: false,
        plugins: [
          {
            id: "demo",
            plugin_id: "demo",
            version: "1.0.0",
            active_version: "1.0.0",
            enabled: false,
            status: "disabled_incompatible",
            approved_by_operator: true,
            incompatible_reason: { failed_contracts: [] },
            was_enabled_before_incompat: true,
            manifest: { id: "demo", name: "Demo", version: "1.0.0" },
          },
        ],
      } as never);
      vi.mocked(pluginsApi.restorePlugin)
        .mockRejectedValueOnce(reapprovalRequired())
        .mockRejectedValueOnce(stepUpRequired())
        .mockResolvedValueOnce();
      renderPage();
      await clickButton("Restore");

      expect(h.toastError).not.toHaveBeenCalled();
      const proceed = await screen.findByRole("button", {
        name: "page.open_platform.plugins.reapproval_proceed",
      });
      expect((proceed as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByRole("checkbox"));
      await act(async () => fireEvent.click(proceed));
      await clickStepUp("Verify Step-Up");

      await waitFor(() =>
        expect(pluginsApi.restorePlugin).toHaveBeenCalledTimes(3),
      );
      expect(vi.mocked(pluginsApi.restorePlugin).mock.calls).toEqual([
        ["demo", { approveExpanded: false, stepUpToken: undefined }],
        ["demo", { approveExpanded: true, stepUpToken: undefined }],
        ["demo", { approveExpanded: true, stepUpToken: "tok-1" }],
      ]);
    });

    it("a plugin with a permission diff is only restored after the explicit confirmation; cancelling Step-Up stops", async () => {
      vi.mocked(pluginsApi.listPlugins).mockResolvedValue({
        devMode: false,
        plugins: [
          {
            id: "demo",
            plugin_id: "demo",
            version: "1.0.0",
            enabled: false,
            status: "pending_reapproval",
            approved_by_operator: true,
            permission_diff: { added_scopes: ["mail:send"] },
            manifest: { id: "demo", name: "Demo", version: "1.0.0" },
          },
        ],
      } as never);
      vi.mocked(pluginsApi.restorePlugin).mockRejectedValue(stepUpRequired());
      renderPage();
      await clickButton("Approve & Restore");

      expect(pluginsApi.restorePlugin).not.toHaveBeenCalled();
      expect(screen.getByText("mail:send")).toBeTruthy();
      fireEvent.click(screen.getByRole("checkbox"));
      await clickButton("page.open_platform.plugins.reapproval_proceed");
      await clickStepUp("Cancel Step-Up");

      expect(pluginsApi.restorePlugin).toHaveBeenCalledTimes(1);
      expect(pluginsApi.restorePlugin).toHaveBeenCalledWith("demo", {
        approveExpanded: true,
        stepUpToken: undefined,
      });
      expect(h.toastError).not.toHaveBeenCalled();
    });
  });

  it("disables super-admin-only controls with a hint for a non-super admin", async () => {
    h.isSuperAdmin = false;
    renderPage();
    const uninstallBtn = await screen.findByTestId("plugin-detail-uninstall");
    expect((uninstallBtn as HTMLButtonElement).disabled).toBe(true);
    expect(
      document.querySelector('span[title="error.SUPER_ADMIN_REQUIRED"]'),
    ).not.toBeNull();
    fireEvent.click(uninstallBtn);
    expect(pluginsApi.uninstallPlugin).not.toHaveBeenCalled();
  });
});
