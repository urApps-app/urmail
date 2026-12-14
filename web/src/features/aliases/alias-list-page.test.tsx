import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AliasListPage } from "./alias-list-page";
import { request } from "@/lib/api/client";

const aliasConsole = vi.hoisted(() => ({
  selectedDomainId: null as number | null,
  domains: [{ id: 3, fqdn: "urmail.test" }] as { id: number; fqdn: string }[],
  domainsLoading: false,
}));

vi.mock("@/app/console-context", () => ({
  useOptionalConsoleDomain: () => ({
    selectedDomainId: aliasConsole.selectedDomainId,
    domains: aliasConsole.domains,
    domainsLoading: aliasConsole.domainsLoading,
    selectedDomain:
      aliasConsole.domains.find(
        (domain) => domain.id === aliasConsole.selectedDomainId,
      ) ?? null,
    setSelectedDomainId: (id: number | null) => {
      aliasConsole.selectedDomainId = id;
    },
  }),
}));

vi.mock("@/lib/api/client", () => ({ request: vi.fn() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  aliasConsole.selectedDomainId = null;
  aliasConsole.domains = [{ id: 3, fqdn: "urmail.test" }];
  aliasConsole.domainsLoading = false;
});
it("clears inherited sender grants on a recipient edit and accepts only an explicitly reviewed sender list", async () => {
  const alias = {
    id: 4,
    domain_id: 3,
    domain_fqdn: "urmail.test",
    local_part: "staff",
    target: "alice@urmail.test",
    kind: "alias",
    active: true,
    sender_logins: ["alice@urmail.test"],
  };
  vi.mocked(request).mockImplementation(async (path, options) => {
    if (options?.method === "PATCH") return {};
    return path.startsWith("/api/v1/domains")
      ? { domains: [{ id: 3, fqdn: "urmail.test" }] }
      : { aliases: [alias] };
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AliasListPage />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "action.edit" }));
  const editSender = screen
    .getAllByLabelText("page.aliases.field_sender_logins")
    .at(-1)!;
  expect(editSender).toHaveProperty("value", "alice@urmail.test");
  fireEvent.change(
    screen.getByRole("textbox", { name: "page.aliases.field_target" }),
    { target: { value: "bob@urmail.test" } },
  );
  expect(editSender).toHaveProperty("value", "");
  expect(screen.getByRole("status").textContent).toBe(
    "page.aliases.sender_grants_revoked_on_edit",
  );
  fireEvent.change(editSender, {
    target: { value: "BOB@urmail.test; bob@urmail.test" },
  });
  fireEvent.click(screen.getByRole("button", { name: "action.save" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/v1/aliases/4",
      expect.objectContaining({
        method: "PATCH",
        body: expect.objectContaining({ sender_logins: ["bob@urmail.test"] }),
      }),
    ),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("textbox", { name: "page.aliases.field_target" }),
    ).toBeNull(),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "page.aliases.add" }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: "page.aliases.catchall" }),
  );
  expect(
    screen.getByLabelText("page.aliases.field_sender_logins"),
  ).toHaveProperty("disabled", true);
});

function renderAliases() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <AliasListPage />
    </QueryClientProvider>,
  );
}

it("loads aliases for the top-bar domain and locks create to that domain", async () => {
  aliasConsole.selectedDomainId = 3;
  vi.mocked(request).mockImplementation(async (_path, options) => {
    if (options?.method === "POST") return {};
    return { aliases: [] };
  });
  renderAliases();
  await waitFor(() => {
    expect(request).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/aliases?"),
      expect.anything(),
    );
  });
  const listCall = vi
    .mocked(request)
    .mock.calls.map((call) => String(call[0]))
    .find((path) => path.startsWith("/api/v1/aliases"));
  expect(
    new URL(listCall ?? "", "http://localhost").searchParams.get("domain_id"),
  ).toBe("3");

  fireEvent.click(
    await screen.findByRole("button", { name: "page.aliases.add" }),
  );
  fireEvent.change(screen.getByPlaceholderText("contact"), {
    target: { value: "staff" },
  });
  fireEvent.change(
    screen.getByPlaceholderText("target@example.com, other@example.com"),
    { target: { value: "alice@urmail.test" } },
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "page.aliases.add" }).at(-1)!,
  );
  await waitFor(() => {
    expect(request).toHaveBeenCalledWith(
      "/api/v1/aliases",
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({ domain_id: 3, local_part: "staff" }),
      }),
    );
  });
});

it("does not submit an alias until a domain is chosen when the top bar is all", async () => {
  aliasConsole.selectedDomainId = null;
  vi.mocked(request).mockResolvedValue({ aliases: [] });
  renderAliases();
  fireEvent.click(
    await screen.findByRole("button", { name: "page.aliases.add" }),
  );
  const submit = screen
    .getAllByRole("button", { name: "page.aliases.add" })
    .at(-1)!;
  expect(submit.hasAttribute("disabled")).toBe(true);
  expect(
    screen.getAllByText("page.aliases.domain_required").length,
  ).toBeGreaterThan(0);
  fireEvent.click(submit);
  expect(
    vi.mocked(request).mock.calls.some((call) => call[1]?.method === "POST"),
  ).toBe(false);
});

it("sends search query q to /api/v1/aliases from FilterBar", async () => {
  vi.mocked(request).mockResolvedValue({ aliases: [] });
  renderAliases();
  const searchInput = await screen.findByPlaceholderText("action.search");
  fireEvent.change(searchInput, { target: { value: "billing" } });
  await waitFor(() => {
    const calls = vi.mocked(request).mock.calls.map((c) => String(c[0]));
    expect(calls.some((url) => url.includes("q=billing"))).toBe(true);
  });
});
