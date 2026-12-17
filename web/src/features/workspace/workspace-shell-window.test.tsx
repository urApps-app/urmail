import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import * as mailboxApi from "@/features/mailbox/mailbox-api";
import * as tasksApi from "@/features/workspace/tasks/api";
import { useBuiltinAccess } from "./builtin-access";
import { WorkspaceShell } from "./workspace-shell";

const authState = {
  isAuthenticated: true,
  isAdmin: false,
  admin: null as null | { is_super_admin: boolean },
  user: {
    id: 1,
    email: "member@acme.test",
    display_name: "Member",
    locale: "en",
  },
  logout: vi.fn(),
};

const themeState = {
  mode: "light" as "light" | "dark" | "system",
  resolvedTheme: "light" as "light" | "dark",
  setMode: vi.fn(),
};

const localeState = {
  locale: "en",
  setLocale: vi.fn(),
};

vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => authState,
}));

vi.mock("@/app/providers", () => ({
  useI18nLocale: () => localeState,
}));

vi.mock("@/app/theme-provider", () => ({
  useOptionalThemeMode: () => themeState,
}));

vi.mock("@/components/brand/public-brand", () => ({
  usePublicBrand: () => ({ name: "Acme Workspace", theme: {} }),
  BrandAppearance: () => null,
  safeBrandURL: () => undefined,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

/** Renders the builtin access context so window-mode wiring is observable. */
function WindowProbe() {
  const access = useBuiltinAccess();
  return (
    <div>
      <p>Popout read</p>
      <span data-testid="probe-tasks">{String(access.tasks)}</span>
      <span data-testid="probe-notes">{String(access.notes)}</span>
    </div>
  );
}

function renderShell(
  initialEntry: string,
  availableBuiltins = ["tasks", "notes"],
  outlet = <WindowProbe />,
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  qc.setQueryData(["workspace", "builtin-apps", authState.user.email], {
    apps: availableBuiltins.map((id) => ({ id })),
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/workspace" element={<WorkspaceShell />}>
            <Route path="mail" element={<div>Mail App View</div>} />
            <Route path="popout/read" element={outlet} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function expectNoShellChrome() {
  expect(screen.queryByTestId("workspace-nav-mail")).toBeNull();
  expect(screen.queryByTestId("workspace-sidebar-footer")).toBeNull();
  expect(screen.queryByTestId("workspace-mobile-header")).toBeNull();
  expect(screen.queryByTestId("workspace-mobile-bar")).toBeNull();
  expect(screen.queryByTestId("workspace-command-palette")).toBeNull();
  // The command palette shortcut is registered by the shell only.
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  expect(screen.queryByTestId("workspace-command-palette")).toBeNull();
}

beforeEach(() => {
  themeState.mode = "light";
  themeState.resolvedTheme = "light";
  themeState.setMode.mockReset();
  authState.logout.mockReset();
  vi.spyOn(mailboxApi, "listFolders").mockResolvedValue({ folders: [] });
  vi.spyOn(mailboxApi, "mailboxRequest").mockResolvedValue({ apps: [] });
  vi.spyOn(tasksApi, "taskSummary").mockResolvedValue({
    tasks: [],
    open_count: 0,
    overdue_count: 0,
    has_overdue: false,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.getElementById("urmail-theme-tokens")?.remove();
});

describe("WorkspaceShell window mode", () => {
  it("drops the shell chrome only for a window=1 popout URL", () => {
    const { container } = renderShell(
      "/workspace/popout/read?folder=INBOX&uid=1&window=1",
    );

    expect(screen.getByText("Popout read")).toBeTruthy();
    expectNoShellChrome();
    // The window keeps the theme root anchors the shell would otherwise set.
    const root = container.querySelector(".um-shell");
    expect(root?.getAttribute("data-um-workspace")).toBe("");
    expect(root?.className).toContain("h-dvh");
  });

  it("keeps the shell for an in-app popout URL without window=1", () => {
    renderShell("/workspace/popout/read?folder=INBOX&uid=1");

    expect(screen.getByText("Popout read")).toBeTruthy();
    expect(screen.getByTestId("workspace-nav-mail")).toBeTruthy();
    expect(screen.getByTestId("workspace-sidebar-footer")).toBeTruthy();
  });

  it("keeps the shell when a non-popout route carries window=1", () => {
    renderShell("/workspace/mail?window=1", ["tasks", "notes"], <div />);

    expect(screen.getByText("Mail App View")).toBeTruthy();
    expect(screen.getByTestId("workspace-nav-mail")).toBeTruthy();
  });

  it("provides the builtin access context inside a window-mode popout (N3)", () => {
    renderShell("/workspace/popout/read?folder=INBOX&uid=1&window=1", [
      "tasks",
    ]);

    expect(screen.getByTestId("probe-tasks").textContent).toBe("true");
    // Notes is disabled for this mailbox: the window must not fall back to the
    // permissive default context.
    expect(screen.getByTestId("probe-notes").textContent).toBe("false");
    expectNoShellChrome();
  });
});
