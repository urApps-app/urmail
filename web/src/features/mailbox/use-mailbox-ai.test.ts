import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { ApiRequestError } from "@/lib/api/client";
import { mailboxRequest } from "./mailbox-api";
import { useWorkspaceAITasks } from "./use-mailbox-ai";
vi.mock("./mailbox-api", () => ({
  getMailboxAddress: () => "owner@example.test",
  mailboxRequest: vi.fn(),
}));
afterEach(() => vi.mocked(mailboxRequest).mockReset());

function denied(status: number) {
  return new ApiRequestError(status, {
    error: { message: "Access denied", code: "DENIED" },
  });
}
it("retries a transient task request once and discards grants on revocation", async () => {
  vi.mocked(mailboxRequest)
    .mockRejectedValueOnce(denied(503))
    .mockResolvedValueOnce({ tasks: [{ task: "draft" }] })
    .mockRejectedValueOnce(denied(403));
  const h = renderHook(() => useWorkspaceAITasks(true));
  await waitFor(() => expect(h.result.current.hasComposeTasks).toBe(true), {
    timeout: 4000,
  });
  await act(async () => {
    await h.result.current.refetch();
  });
  await waitFor(() => expect(h.result.current.hasComposeTasks).toBe(false));
  expect(h.result.current.canRetry).toBe(false);
  expect(mailboxRequest).toHaveBeenCalledTimes(3);
  expect(
    vi
      .mocked(mailboxRequest)
      .mock.calls.every(([path]) => path.endsWith("/tasks")),
  ).toBe(true);
  h.unmount();
});
it("keeps an explicit retry after a network outage and accepts an empty grants list", async () => {
  vi.mocked(mailboxRequest)
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ tasks: [] });
  const h = renderHook(() => useWorkspaceAITasks(true));
  await waitFor(() => expect(h.result.current.canRetry).toBe(true), {
    timeout: 4000,
  });
  await act(async () => {
    await h.result.current.refetch();
  });
  await waitFor(() => expect(h.result.current.canRetry).toBe(false));
  expect(h.result.current.tasks).toHaveLength(0);
  h.unmount();
});
