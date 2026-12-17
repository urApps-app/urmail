import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebhooksSection } from "./webhooks-section";
const fake = vi.hoisted(() => ({
  read: true,
  write: true,
  request: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));
vi.mock("@/app/auth-context", () => ({
  useOptionalAuth: () => ({
    hasAnyPermission: () => fake.read,
    hasPermission: () => fake.write,
    currentTenant: { id: 1 },
    user: { id: 7 },
  }),
}));
vi.mock("@/lib/api/client", () => ({ request: fake.request }));
vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => String,
}));
vi.mock("@/components/ui/toast", () => ({
  toast: { error: fake.error, success: fake.success },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
const endpoints = {
  webhooks: [1, 2].map((id) => ({
    id,
    url: "https://example.test/" + id,
    enabled: true,
    event_types: [],
    created_at: new Date().toISOString(),
  })),
};
const logs = (id: number) => ({
  items: [
    {
      id: id * 100 + 1,
      endpoint_id: id,
      created_at: new Date().toISOString(),
      status: "failed",
    },
  ],
});
const label = "page.open_platform.webhooks.";
beforeEach(() => {
  fake.read = true;
  fake.write = true;
  vi.clearAllMocks();
  sessionStorage.clear();
  fake.request.mockImplementation(async (url: string) =>
    url.endsWith("webhooks") ? endpoints : logs(2),
  );
});
afterEach(cleanup);
it("ignores late results and checks an uncertain receipt without repeating the POST", async () => {
  let finish!: (data: unknown) => void;
  const first = new Promise((resolve) => {
    finish = resolve;
  });
  fake.request.mockImplementation(
    async (path: string, opts: { method?: string }) => {
      if (path.endsWith("webhooks")) return endpoints;
      if (path.includes("/1/deliveries")) return first;
      if (path.includes("/replay")) {
        if (opts.method === "POST") throw new Error("timeout");
        return { delivery_id: 202 };
      }
      return logs(2);
    },
  );
  render(<WebhooksSection />);
  fireEvent.click(await screen.findByText("https://example.test/1"));
  fireEvent.click(screen.getByText("https://example.test/2"));
  await screen.findByText("#201");
  await act(async () => finish(logs(1)));
  expect(screen.queryByText("#101")).toBeNull();
  fireEvent.click(screen.getByText(label + "replay_button"));
  await waitFor(() => expect(fake.success).toHaveBeenCalledOnce());
  const calls = fake.request.mock.calls.filter(([path]) =>
    path.includes("/replay"),
  );
  expect(calls.map(([path, opts]) => [path, opts.method])).toEqual(
    ["POST", "GET"].map((method) => [
      "/api/open/v1/webhooks/deliveries/201/replay?endpoint_id=2",
      method,
    ]),
  );
  expect(calls[0][1].idempotencyKey).toBe(calls[1][1].idempotencyKey);
});
it("revokes open actions and preserves read-only logs", async () => {
  const view = render(<WebhooksSection />);
  fireEvent.click(await screen.findByText(label + "create"));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  fake.write = false;
  view.rerender(<WebhooksSection />);
  fireEvent.click(await screen.findByText("https://example.test/2"));
  await screen.findByText("#201");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(label + "create")).toBeNull();
  expect(screen.queryByText(label + "replay_button")).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  fake.read = false;
  view.rerender(<WebhooksSection />);
  expect(screen.queryByText("#201")).toBeNull();
});

it("offers a deliberate same-key retry only after an authoritative missing receipt", async () => {
  let attempts = 0;
  fake.request.mockImplementation(
    async (path: string, opts: { method?: string }) => {
      if (path.endsWith("webhooks")) return endpoints;
      if (!path.includes("/replay")) return logs(2);
      if (opts.method === "GET")
        throw { status: 404, code: "REPLAY_RECEIPT_NOT_FOUND" };
      if (++attempts === 1) throw new Error("offline");
    },
  );
  render(<WebhooksSection />);
  fireEvent.click(await screen.findByText("https://example.test/2"));
  fireEvent.click(await screen.findByText(label + "replay_button"));
  const retry = await screen.findByText(label + "retry_same_request");
  expect(attempts).toBe(1);
  fireEvent.click(retry);
  await waitFor(() => expect(fake.success).toHaveBeenCalledOnce());
  const calls = fake.request.mock.calls.filter(([path]) =>
    path.includes("/replay"),
  );
  expect(calls.map(([, opts]) => opts.method)).toEqual(["POST", "GET", "POST"]);
  expect(new Set(calls.map(([, opts]) => opts.idempotencyKey)).size).toBe(1);
});
