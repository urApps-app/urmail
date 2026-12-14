import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "@/lib/api/client";
import { TrashPage } from "./trash-page";

const h = vi.hoisted(() => ({
  mailboxRequest: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/features/mailbox/mailbox-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/mailbox/mailbox-api")>()),
  mailboxRequest: h.mailboxRequest,
  getMailboxAddress: () => "me@example.com",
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
      opts && Object.keys(opts).length > 0
        ? `${key}|${JSON.stringify(opts)}`
        : key,
    i18n: { language: "en" },
  }),
}));

function err(status: number, code: string) {
  return new ApiRequestError(status, { error: { code, message: code } });
}

const NOW = Date.now();
const eventItem = {
  id: 11,
  kind: "event",
  title: "<script>alert(1)</script> Planning",
  collection_name: "Work",
  source_name: "Acme <Cal>",
  deleted_at: new Date(NOW - 86_400_000).toISOString(),
  purge_after: new Date(NOW + 29 * 86_400_000).toISOString(),
  days_left: 29,
  trashed_by: "member",
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TrashPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function mockList(items: unknown[]) {
  h.mailboxRequest.mockImplementation(
    async (_path: string, options?: { method?: string }) => {
      if (!options?.method || options.method === "GET") return { items };
      return { restored: true, id: 11 };
    },
  );
}

beforeEach(() => {
  h.mailboxRequest.mockReset();
  h.toastSuccess.mockReset();
  h.toastError.mockReset();
});
afterEach(() => cleanup());

describe("TrashPage", () => {
  it("lists the event tab with escaped titles and a days-left hint", async () => {
    mockList([eventItem]);
    renderPage();
    expect(
      await screen.findByText("<script>alert(1)</script> Planning"),
    ).toBeTruthy();
    expect(document.querySelector("script")).toBeNull();
    expect(h.mailboxRequest).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/workspace/trash?kind=event"),
      expect.anything(),
    );
    expect(screen.getByTestId("trash-page").textContent).toContain(
      'workspace.trash.days_left|{"count":29}',
    );
  });

  it("shows the empty state", async () => {
    mockList([]);
    renderPage();
    expect(await screen.findByText("workspace.trash.empty_event")).toBeTruthy();
  });

  it("restores an item and reports success", async () => {
    mockList([eventItem]);
    renderPage();
    fireEvent.click(await screen.findByTestId("trash-restore-event-11"));
    await waitFor(() =>
      expect(h.mailboxRequest).toHaveBeenCalledWith(
        "/api/v1/workspace/trash/event/11/restore?as_copy=0",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    await waitFor(() =>
      expect(h.toastSuccess).toHaveBeenCalledWith("workspace.trash.restored"),
    );
  });

  it("UID conflict (409) offers restore-as-copy, which retries with as_copy=1", async () => {
    let restoreCalls = 0;
    h.mailboxRequest.mockImplementation(
      async (_path: string, options?: { method?: string }) => {
        if (options?.method === "POST") {
          restoreCalls += 1;
          if (restoreCalls === 1) throw err(409, "TRASH_RESTORE_CONFLICT");
          return { restored: true, id: 99 };
        }
        return { items: [eventItem] };
      },
    );
    renderPage();
    fireEvent.click(await screen.findByTestId("trash-restore-event-11"));
    const conflict = await screen.findByTestId("trash-conflict-event-11");
    fireEvent.click(conflict.querySelector("button") as HTMLButtonElement);
    await waitFor(() =>
      expect(h.mailboxRequest).toHaveBeenCalledWith(
        "/api/v1/workspace/trash/event/11/restore?as_copy=1",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("expired (410) disables restore and explains why", async () => {
    h.mailboxRequest.mockImplementation(
      async (_path: string, options?: { method?: string }) => {
        if (options?.method === "POST") throw err(410, "TRASH_EXPIRED");
        return { items: [eventItem] };
      },
    );
    renderPage();
    fireEvent.click(await screen.findByTestId("trash-restore-event-11"));
    expect(await screen.findByTestId("trash-expired-event-11")).toBeTruthy();
    expect(screen.getByTestId("trash-restore-event-11")).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("permanent delete needs a second confirmation click", async () => {
    mockList([eventItem]);
    renderPage();
    await screen.findByTestId("trash-restore-event-11");
    fireEvent.click(screen.getByText("workspace.trash.purge"));
    expect(
      h.mailboxRequest.mock.calls.some(
        ([, o]) => (o as { method?: string } | undefined)?.method === "DELETE",
      ),
    ).toBe(false);
    // F7: the confirmation names the item being deleted permanently.
    const confirmDialog = screen.getByRole("dialog");
    expect(confirmDialog.textContent).toContain(
      "workspace.trash.purge_confirm",
    );
    expect(confirmDialog.textContent).toContain(
      "<script>alert(1)</script> Planning",
    );
    const purgeButtons = screen.getAllByRole("button", {
      name: "workspace.trash.purge",
    });
    fireEvent.click(purgeButtons[purgeButtons.length - 1]);
    await waitFor(() =>
      expect(h.mailboxRequest).toHaveBeenCalledWith(
        "/api/v1/workspace/trash/event/11",
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
  });

  it("switching to the contacts tab queries kind=contact", async () => {
    mockList([]);
    renderPage();
    await screen.findByText("workspace.trash.empty_event");
    fireEvent.click(screen.getByRole("tab", { name: /tab_contact/ }));
    await waitFor(() =>
      expect(h.mailboxRequest).toHaveBeenCalledWith(
        expect.stringContaining("kind=contact"),
        expect.anything(),
      ),
    );
  });

  it("permanent delete failures toast and close the confirmation dialog (F7)", async () => {
    h.mailboxRequest.mockImplementation(
      async (_path: string, options?: { method?: string }) => {
        if (options?.method === "DELETE") throw err(500, "TRASH_PURGE_FAILED");
        return { items: [eventItem] };
      },
    );
    renderPage();
    await screen.findByTestId("trash-restore-event-11");
    fireEvent.click(screen.getAllByText("workspace.trash.purge")[0]);
    const purgeButtons = screen.getAllByRole("button", {
      name: "workspace.trash.purge",
    });
    fireEvent.click(purgeButtons[purgeButtons.length - 1]);

    await waitFor(() =>
      expect(h.toastError).toHaveBeenCalledWith("generic:TRASH_PURGE_FAILED"),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The row keeps an inline error as well as the toast.
    expect(screen.getByText("generic:TRASH_PURGE_FAILED")).toBeTruthy();
  });

  it("search is debounced and sent to the server instead of filtering loaded rows (F12)", async () => {
    const unrelated = {
      ...eventItem,
      id: 12,
      title: "Unrelated Board Meeting",
    };
    h.mailboxRequest.mockImplementation(
      async (path: string, options?: { method?: string }) => {
        if (options?.method && options.method !== "GET") {
          return { restored: true, id: 11 };
        }
        if (path.includes("q=")) return { items: [unrelated] };
        return { items: [eventItem] };
      },
    );
    renderPage();
    await screen.findByTestId("trash-restore-event-11");

    fireEvent.change(
      screen.getByLabelText("workspace.trash.search_placeholder"),
      { target: { value: "board" } },
    );

    await waitFor(
      () =>
        expect(
          h.mailboxRequest.mock.calls.some(([path]) =>
            String(path).includes("q=board"),
          ),
        ).toBe(true),
      { timeout: 2000 },
    );
    // The server picked the row: no local filtering of already loaded pages.
    expect(await screen.findByTestId("trash-row-event-12")).toBeTruthy();
    expect(screen.queryByTestId("trash-row-event-11")).toBeNull();
  });

  it("a failed restore surfaces a toast in addition to the inline row error", async () => {
    h.mailboxRequest.mockImplementation(
      async (_path: string, options?: { method?: string }) => {
        if (options?.method === "POST") throw err(500, "TRASH_RESTORE_FAILED");
        return { items: [eventItem] };
      },
    );
    renderPage();
    fireEvent.click(await screen.findByTestId("trash-restore-event-11"));
    await waitFor(() =>
      expect(h.toastError).toHaveBeenCalledWith("generic:TRASH_RESTORE_FAILED"),
    );
  });

  it("omits external-source recreate hint for legacy or local-delete markers", async () => {
    mockList([
      {
        ...eventItem,
        id: 21,
        title: "Legacy Deleted Event",
        source_name: "历史删除",
        trashed_by: "legacy",
      },
    ]);
    renderPage();
    const row = await screen.findByTestId("trash-row-event-21");
    expect(row.textContent).not.toContain("workspace.trash.restore_recreates");
    expect(row.textContent).not.toContain("workspace.trash.from_source");
  });
});
