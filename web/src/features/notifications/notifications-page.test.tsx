import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NotificationsPage } from "./notifications-page";

const state = vi.hoisted(() => ({
  request: vi.fn(),
  permissions: new Set<string>([]),
  existingKeys: new Set<string>([]),
  hasExplicitExists: false,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) =>
      state.hasExplicitExists && !state.existingKeys.has(key)
        ? (opts?.defaultValue ?? key)
        : key,
    i18n: {
      language: "zh-CN",
      exists: (key: string) =>
        state.hasExplicitExists ? state.existingKeys.has(key) : true,
    },
  }),
}));

vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => ({
    hasPermission: (perm: string) => state.permissions.has(perm),
  }),
}));

vi.mock("@/lib/api/client", async (original) => ({
  ...(await original<typeof import("@/lib/api/client")>()),
  request: state.request,
}));

beforeEach(() => {
  state.permissions = new Set();
  state.existingKeys = new Set();
  state.hasExplicitExists = false;
});

afterEach(() => {
  cleanup();
  state.request.mockReset();
});

it("renders scoped localized facts and distinguishes pending email from delivered in-app notices", async () => {
  state.request.mockResolvedValue({
    notifications: [
      {
        id: 1,
        message_key: "notification.subscription.expiring",
        params: { days: 3 },
        channel: "email",
        state: "pending",
        created_at: "2026-10-24T00:00:00Z",
      },
    ],
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(view.getByText("notification.subscription.expiring")).toBeTruthy();
  });
  expect(view.getByText(/notify.state.pending/)).toBeTruthy();
  expect(view.getAllByRole("tablist")).toHaveLength(1);
  expect(state.request.mock.calls).toHaveLength(1);
  expect(state.request.mock.calls[0][0]).toBe("/api/v1/notifications");
  expect(state.request.mock.calls[0][1]).not.toHaveProperty("method");
});

it("renders single tab bar, Switch controls in MemberPolicy, and graceful fallbacks for missing i18n keys", async () => {
  state.permissions = new Set(["notifications:manage", "plugins:write"]);
  state.hasExplicitExists = true;
  state.existingKeys = new Set([
    "notify.title",
    "notify.tab_logs",
    "notify.tab_channels",
    "notify.tab_reminders",
    "workspace.notifications.member_policy",
    "workspace.notifications.default_inapp",
    "workspace.notifications.mandatory",
    "workspace.notifications.security.alert",
    "workspace.notifications.source.calendar",
    "workspace.notifications.source.security",
    "notify.admin.title",
    "notify.admin.help",
    "notify.admin.host",
    "notify.admin.port",
    "notify.admin.from",
    "notify.admin.username",
    "notify.admin.password",
    "notify.admin.implicit_tls",
    "notify.admin.enable",
    "notify.admin.confirm",
    "notify.admin.save",
    "notify.alert_state.firing",
  ]);

  state.request.mockImplementation((url: string) => {
    if (url.startsWith("/api/v1/notifications/alerts")) {
      return Promise.resolve({
        alerts: [
          {
            id: 1,
            alert_key: "caddy:down",
            tenant_id: null,
            kind: "telemetry_daemon_caddy_down",
            state: "firing",
            last_seen_at: "2026-12-14T00:00:00Z",
          },
          {
            id: 2,
            alert_key: "theme_incompatible:default",
            tenant_id: null,
            kind: "theme_incompatible",
            state: "firing",
            last_seen_at: "2026-12-14T00:00:00Z",
          },
          {
            id: 3,
            alert_key: "plugin_incompatible:ai",
            tenant_id: null,
            kind: "plugin_incompatible",
            state: "firing",
            last_seen_at: "2026-12-14T00:00:00Z",
          },
        ],
      });
    }
    if (url === "/api/v1/workspace/notification-policy") {
      return Promise.resolve({
        policies: [
          {
            source_app: "core:calendar",
            type_id: "sync.notify_failed",
            default_inapp: true,
            mandatory_inapp: false,
          },
          {
            source_app: "core:security",
            type_id: "security.alert",
            default_inapp: true,
            mandatory_inapp: true,
          },
        ],
      });
    }
    return Promise.resolve({ notifications: [] });
  });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/console/notifications?tab=member"]}>
        <NotificationsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  // Only ONE tablist (double-stacked NotificationsAuditTabs removed)
  expect(view.getAllByRole("tablist")).toHaveLength(1);

  await waitFor(() => {
    expect(view.getByText("日程同步邀请发送失败")).toBeTruthy();
  });
  // No raw native checkboxes in MemberPolicy; uses Switch controls
  expect(
    view.container.querySelectorAll(
      'input[type="checkbox"]:not([aria-hidden="true"])',
    ),
  ).toHaveLength(0);
  // 1 switch for sync.notify_failed + 2 switches for security.alert (default + mandatory)
  expect(view.getAllByRole("switch")).toHaveLength(3);

  // Switch to channels tab and verify alert fallbacks + zero native checkboxes
  fireEvent.click(view.getByRole("tab", { name: "notify.tab_channels" }));
  await waitFor(() => {
    expect(view.getByText("caddy 服务不可用")).toBeTruthy();
  });
  expect(view.getByText("主题版本不兼容")).toBeTruthy();
  expect(view.getByText("应用版本不兼容")).toBeTruthy();
  expect(
    view.container.querySelectorAll(
      'input[type="checkbox"]:not([aria-hidden="true"])',
    ),
  ).toHaveLength(0);
  expect(view.getAllByRole("switch")).toHaveLength(2);
  expect(view.getByRole("checkbox")).toBeTruthy();
});

it("shows the resolved incident separately from delivery and can inspect raw read state", async () => {
  const notice = {
    id: 246,
    message_key: "notification.onboarding_requires_review",
    params: { workflow: "onboarding" },
    domain: "example.test",
    alert_state: "resolved",
    channel: "in_app",
    state: "delivered",
    created_at: "2026-12-18T14:00:00Z",
    read_at: "2026-12-18T14:02:00Z",
  };
  state.request.mockImplementation((url: string) =>
    Promise.resolve({
      notifications: url.includes("history=1")
        ? [
            { ...notice, occurrences: 1 },
            {
              ...notice,
              id: 245,
              occurrences: 1,
              read_at: null,
              alert_state: "firing",
            },
          ]
        : [{ ...notice, occurrences: 245, unread_count: 244 }],
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await view.findByText("example.test");
  expect(view.getByText("notify.alert_state.resolved")).toBeTruthy();
  expect(view.getByText("notify.state.delivered")).toBeTruthy();
  expect(view.getByText("notify.occurrences")).toBeTruthy();
  expect(view.getByText("notify.unread_count")).toBeTruthy();
  expect(view.queryByText(notice.message_key)).toBeNull();
  fireEvent.click(view.getByRole("switch", { name: "notify.raw_history" }));
  await view.findByText("notify.read");
  expect(view.getByText("notify.unread")).toBeTruthy();
  expect(view.getByText(notice.message_key)).toBeTruthy();
  expect(view.queryByText("notify.occurrences")).toBeNull();
  expect(state.request.mock.calls.at(-1)?.[0]).toBe(
    "/api/v1/notifications?history=1",
  );
});

it("keeps resolved onboarding alerts out of active alerts", async () => {
  state.permissions.add("notifications:manage");
  state.request.mockImplementation((url: string) =>
    Promise.resolve(
      url.includes("/alerts")
        ? {
            alerts: [
              {
                alert_key: "onboarding:1",
                kind: "onboarding_requires_review",
                state: "resolved",
                last_seen_at: "2026-12-08T11:00:00Z",
                resolved_at: "2026-12-18T12:00:00Z",
              },
              {
                alert_key: "dns:2",
                kind: "dns_requires_review",
                state: "firing",
                last_seen_at: "2026-12-18T12:00:00Z",
              },
            ],
          }
        : { notifications: [] },
    ),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/console/notifications?tab=channels"]}>
        <NotificationsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const active = await view.findByRole("region", {
    name: "notify.current_alerts",
  });
  const resolved = view.getByRole("region", {
    name: "notify.recently_resolved",
  });
  expect(active.textContent).toContain("notify.alert.dns_requires_review");
  expect(active.textContent).not.toContain("onboarding:1");
  expect(resolved.textContent).toContain(
    "notify.alert.onboarding_requires_review",
  );
  expect(resolved.textContent).not.toContain("dns:2");
});
