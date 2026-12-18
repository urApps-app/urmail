import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DomainDNSPanel } from "./domain-dns-panel";
const state = vi.hoisted(() => ({
  request: vi.fn(),
  error: () => "safe-error",
  t: (key: string) => key,
  permissions: new Set<string>(["domains:write"]),
}));
vi.mock("@/app/auth-context", () => ({
  useAuth: () => ({
    hasPermission: (perm: string) => state.permissions.has(perm),
  }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: state.t }) }));
vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => state.error,
}));
vi.mock("@/lib/api/client", () => ({ request: state.request }));
afterEach(() => {
  cleanup();
  state.request.mockReset();
  vi.restoreAllMocks();
});
const domain = {
  id: 1,
  fqdn: "owned.example.test",
  mode: "delegated",
  provisioning_state: "pending",
};
const draft = {
  id: "plan-one",
  kind: "provider",
  status: "draft",
  source_digest: "immutable-digest",
  before_records: [],
  desired_records: [],
  expires_at: "2099-01-01T00:00:00Z",
  changes: {
    actions: [
      {
        kind: "create",
        after: {
          name: "owned.example.test",
          type: "MX",
          value: "mail.platform.test",
          priority: 10,
        },
      },
    ],
    conflicts: [],
  },
};
function mockReads(plans: unknown[] = [], onboarding: unknown = { tasks: [] }) {
  state.request.mockImplementation(
    (path: string, opts?: { method?: string }) => {
      if (opts?.method) return Promise.resolve({});
      if (path.endsWith("/credentials"))
        return Promise.resolve({ credentials: [] });
      if (path.endsWith("/plans")) return Promise.resolve({ plans });
      return Promise.resolve(onboarding);
    },
  );
}
describe("explicit DNS execution boundaries", () => {
  it("a preview never confirms a plan; confirmation requires explicit confirm action", async () => {
    mockReads([draft]);
    render(<DomainDNSPanel domain={domain} />);
    const confirm = await screen.findByRole("button", {
      name: "page.dns.confirm",
    });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    expect(
      state.request.mock.calls.some(([path]) =>
        String(path).includes("/confirm"),
      ),
    ).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(state.request).toHaveBeenCalledWith(
        "/api/v1/domains/1/dns/plans/plan-one/confirm",
        expect.objectContaining({
          method: "POST",
          body: expect.objectContaining({
            source_digest: "immutable-digest",
            confirm: true,
          }),
        }),
      ),
    );
  });
  it("credentials use a password input, probe only on explicit save and clear the secret afterward", async () => {
    mockReads();
    render(<DomainDNSPanel domain={domain} />);
    const token = (await screen.findByLabelText(
      "page.dns.token",
    )) as HTMLInputElement;
    expect(token.type).toBe("password");
    fireEvent.change(token, { target: { value: "ephemeral-secret" } });
    expect(state.request.mock.calls.every(([, opts]) => !opts?.method)).toBe(
      true,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "page.dns.probe_save" }),
    );
    await waitFor(() => expect(token.value).toBe(""));
    expect(state.request).toHaveBeenCalledWith(
      "/api/v1/domains/1/dns/credentials",
      expect.objectContaining({
        method: "PUT",
        body: expect.objectContaining({
          provider: "cloudflare",
          zone: "owned.example.test",
          credentials: expect.objectContaining({ token: "ephemeral-secret" }),
        }),
      }),
    );
  });
  it("conflicts block execution", async () => {
    mockReads([
      {
        ...draft,
        changes: { actions: [], conflicts: ["MX requires manual resolution"] },
      },
    ]);
    render(<DomainDNSPanel domain={domain} />);
    await screen.findByRole("alert");
    expect(
      (
        screen.getByRole("button", {
          name: "page.dns.confirm",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
  it("an unmounted tenant scope cannot render a late credential response", async () => {
    let resolve!: (value: unknown) => void;
    state.request.mockImplementation((path: string) =>
      path.endsWith("/credentials")
        ? new Promise((done) => {
            resolve = done;
          })
        : Promise.resolve(
            path.endsWith("/plans") ? { plans: [] } : { tasks: [] },
          ),
    );
    const view = render(<DomainDNSPanel domain={domain} />);
    view.unmount();
    resolve({
      credentials: [
        {
          id: 1,
          provider: "cloudflare",
          zone_name: "foreign.example.test",
          version: 1,
          enabled: true,
        },
      ],
    });
    await Promise.resolve();
    expect(screen.queryByText("foreign.example.test")).toBeNull();
  });

  it("hides DNS write controls when domains:write is absent", async () => {
    state.permissions = new Set();
    state.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/plans")) return { plans: [draft] };
      if (path.endsWith("/credentials")) return { credentials: [] };
      return { tasks: [] };
    });
    try {
      render(<DomainDNSPanel domain={domain} />);
      await screen.findByText("page.dns.state.draft");
      expect(screen.queryByText("page.dns.confirm")).toBeNull();
      expect(screen.queryByText("page.dns.probe_save")).toBeNull();
      expect(screen.queryByText("page.dns.preview_only")).toBeNull();
    } finally {
      state.permissions = new Set(["domains:write"]);
    }
  });
});

describe("onboarding retry", () => {
  const ready = {
    status: "active",
    provisioning_state: "ready",
    retry_version: "reviewed",
  };
  const job = {
    id: 8,
    domain_id: 1,
    step: "dns_propagation",
    status: "failed",
    attempts: 3,
    max_attempts: 12,
    error_code: "SUPERSEDED_BY_EXPLICIT_RETRY",
    superseded: true,
  };
  const progress = () =>
    within(screen.getByRole("region", { name: "page.dns.progress" }));
  const submissions = () =>
    state.request.mock.calls.filter(
      ([, options]) => options?.method === "POST",
    );

  it("shows historical replacements without marking them as current failures", async () => {
    mockReads([], {
      domain: ready,
      tasks: [
        job,
        {
          ...job,
          id: 7,
          superseded_by_task_id: 8,
          previous_error_code: "ONBOARDING_MX_NOT_PROPAGATED",
        },
      ],
    });
    render(<DomainDNSPanel domain={domain} />);
    expect(
      await screen.findAllByText("page.dns.state.superseded"),
    ).toHaveLength(2);
    expect(screen.queryByText(job.error_code)).toBeNull();
    expect(screen.queryByText("page.dns.state.failed")).toBeNull();
    expect(screen.getByText("page.dns.previous_error")).toBeTruthy();
    expect(screen.getByText("page.dns.successor_task")).toBeTruthy();
  });

  it("requires explicit reconfiguration of a ready domain even when the parent page is stale", async () => {
    mockReads([], { domain: ready, tasks: [] });
    render(<DomainDNSPanel domain={domain} />);
    const button = await screen.findByText("page.dns.reconfigure");
    expect(screen.queryByText("page.dns.retry")).toBeNull();
    fireEvent.click(button);
    expect(
      await screen.findByText("page.dns.intent_desc.reconfigure"),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("action.cancel"));
    expect(submissions()).toHaveLength(0);
    fireEvent.click(button);
    fireEvent.click(await screen.findByText("page.dns.reconfigure_confirm"));
    expect(submissions()).toEqual([
      [
        "/api/v1/domains/1/onboarding/retry",
        expect.objectContaining({
          body: {
            intent: "reconfigure",
            expected_version: ready.retry_version,
          },
        }),
      ],
    ]);
  });

  it("never confirms a newer snapshot on behalf of the operator", async () => {
    const timer = vi.spyOn(window, "setInterval");
    mockReads([], { domain: ready, tasks: [] });
    render(<DomainDNSPanel domain={domain} />);
    fireEvent.click(await screen.findByText("page.dns.reconfigure"));
    mockReads([], {
      domain: { ...ready, retry_version: "changed" },
      tasks: [],
    });
    const refresh = timer.mock.calls.find(([, ms]) => ms === 10000)?.[0];
    if (typeof refresh !== "function")
      throw new Error("Missing domain refresh");
    await act(async () => {
      refresh();
    });
    fireEvent.click(screen.getByText("page.dns.reconfigure_confirm"));
    expect(
      await progress().findByText("error.ONBOARDING_RETRY_STALE"),
    ).toBeTruthy();
    expect(submissions()).toHaveLength(0);
  });

  it("keeps a rejected reconfiguration next to the onboarding controls", async () => {
    mockReads([], { domain: ready, tasks: [job] });
    render(<DomainDNSPanel domain={domain} />);
    fireEvent.click(await screen.findByText("page.dns.reconfigure"));
    state.request.mockRejectedValueOnce(new Error("conflict"));
    fireEvent.click(await screen.findByText("page.dns.reconfigure_confirm"));
    await screen.findByText("safe-error");
    const message = progress().getByRole("alert");
    expect(message.textContent).toContain("safe-error");
    expect(screen.getAllByText("safe-error")).toHaveLength(1);
  });

  it("refreshes the domain header when onboarding changes its readiness", async () => {
    const onDomainUpdate = vi.fn();
    const detail = { ...domain, lifecycle_state: "configuring" };
    state.request.mockImplementation(async (path: string) => {
      if (path === "/api/v1/domains/1") return { domain: detail };
      if (path.endsWith("/credentials")) return { credentials: [] };
      if (path.endsWith("/plans")) return { plans: [] };
      return { domain: { ...ready, provisioning_state: "pending" }, tasks: [] };
    });
    render(
      <DomainDNSPanel
        domain={{ ...domain, provisioning_state: "ready" }}
        onDomainUpdate={onDomainUpdate}
      />,
    );
    await waitFor(() => expect(onDomainUpdate).toHaveBeenCalledWith(detail));
  });

  it("retries pending onboarding with the observed version", async () => {
    mockReads([], {
      domain: { ...ready, provisioning_state: "pending" },
      tasks: [],
    });
    render(<DomainDNSPanel domain={domain} />);
    fireEvent.click(await screen.findByText("page.dns.retry"));
    expect((await progress().findByRole("status")).textContent).toContain(
      "page.dns.retry_accepted",
    );
    expect(submissions()).toEqual([
      [
        "/api/v1/domains/1/onboarding/retry",
        expect.objectContaining({
          body: { intent: "retry", expected_version: ready.retry_version },
        }),
      ],
    ]);
  });
});
