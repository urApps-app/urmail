import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useScheduledDraft, useDirectDraftSend } from "./use-scheduled-draft";
import {
  mailboxRequest,
  scheduleSend,
  sendMessage,
  getSendReceiptByRequestKey,
} from "@/features/mailbox/mailbox-api";
import {
  clearMailboxSession,
  setMailboxSession,
} from "@/features/mailbox/mailbox-session";
vi.mock("@/features/mailbox/mailbox-api", () => ({
  mailboxRequest: vi.fn(),
  scheduleSend: vi.fn(),
  sendMessage: vi.fn(),
  getSendReceiptByRequestKey: vi.fn(),
}));
const body = { draft_uid: 8, draft_uidvalidity: 3, immediate: true as const };
const item = {
  id: 22,
  status: "review",
  send_at: "2030-01-01T12:00:00Z",
  draft_uid: 8,
  draft_uidvalidity: 3,
  draft_folder: "Drafts",
  attempts: 1,
  created_at: "",
  updated_at: "",
};
const login = (address = "owner@example.test") =>
  setMailboxSession(
    { address, token: "fixture", expires_at: "2099-01-01T00:00:00Z" },
    false,
  );
beforeEach(() => {
  vi.resetAllMocks();
  login();
});
afterEach(() => {
  cleanup();
  clearMailboxSession({ silent: true });
  window.sessionStorage.clear();
});
it.each(["review", "held", "uncertain", "unrecognized"])(
  "keeps %s locked across remounts and missing receipts, then handles explicit cancellation",
  async (status) => {
    const prepare = vi.fn().mockResolvedValue(body);
    vi.mocked(scheduleSend).mockResolvedValueOnce({ ...item, status });
    const first = renderHook(() => useScheduledDraft("one"));
    await expect(first.result.current.submit(prepare)).rejects.toThrow(
      status === "review" ? "schedule_review_body" : "schedule_check_unknown",
    );
    const key = first.result.current.attempt.current?.key;
    first.unmount();
    const { result } = renderHook(() => useScheduledDraft("other", 8, 3));
    expect(result.current.attempt.current?.key).toBe(key);
    const lookup = vi
      .mocked(mailboxRequest)
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [{ ...item, id: 33, status: "sent" }] })
      .mockResolvedValueOnce({ items: [{ ...item, status: "cancelled" }] });
    await expect(result.current.submit(prepare)).rejects.toThrow(
      "schedule_check_unknown",
    );
    await expect(result.current.submit(prepare)).rejects.toThrow(
      "schedule_check_unknown",
    );
    await expect(result.current.submit(prepare)).rejects.toThrow(
      "schedule_stopped",
    );
    expect(result.current.attempt.current).toBeNull();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(scheduleSend).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledTimes(3);
  },
);
it("requires a fresh lookup after re-login, rejects late replies and never adopts another mailbox", async () => {
  const { result } = renderHook(() => useScheduledDraft("one"));
  const prepare = vi.fn().mockResolvedValue(body);
  vi.mocked(scheduleSend).mockRejectedValueOnce(new Error("lost"));
  await expect(result.current.submit(prepare)).rejects.toThrow("lost");
  const key = result.current.attempt.current?.key;
  vi.mocked(mailboxRequest).mockResolvedValueOnce({ items: [] });
  await expect(result.current.submit(prepare)).rejects.toThrow(
    "schedule_no_receipt",
  );
  login();
  vi.mocked(mailboxRequest).mockImplementationOnce(async () => {
    login("other@example.test");
    return { items: [{ ...item, status: "sent" }] };
  });
  await expect(result.current.submit(prepare)).rejects.toThrow("send_login");
  expect(result.current.attempt.current?.key).toBe(key);
  await expect(result.current.submit(prepare)).rejects.toThrow("send_login");
  expect(mailboxRequest).toHaveBeenCalledTimes(2);
  login();
  vi.mocked(mailboxRequest).mockResolvedValueOnce({
    items: [{ ...item, status: "sent" }],
  });
  await expect(result.current.submit(prepare)).resolves.toMatchObject({
    status: "sent",
  });
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(scheduleSend).toHaveBeenCalledTimes(1);
});
it("ignores a POST answer from a different session and never clears the original key", async () => {
  const { result } = renderHook(() => useScheduledDraft("one"));
  vi.mocked(scheduleSend).mockImplementationOnce(async () => {
    login();
    return { ...item, status: "sent" };
  });
  await expect(result.current.submit(async () => body)).rejects.toThrow(
    "send_login",
  );
  expect(result.current.attempt.current?.key).toBeTruthy();
  vi.mocked(mailboxRequest).mockResolvedValueOnce({
    items: [
      {
        ...item,
        status: "cancelled",
        last_error: "SCHEDULE_UNCERTAIN_ACKNOWLEDGED",
      },
    ],
  });
  await expect(result.current.submit(async () => body)).rejects.toThrow(
    "schedule_acknowledged",
  );
  expect(scheduleSend).toHaveBeenCalledTimes(1);
});
it("does not replay a direct submission if the mailbox changes during verification", async () => {
  const { result } = renderHook(() => useDirectDraftSend());
  const prepare = vi.fn().mockResolvedValue({ to: ["to@example.test"] });
  vi.mocked(sendMessage).mockRejectedValueOnce(new Error("lost"));
  await expect(result.current.submit(prepare)).rejects.toThrow("lost");
  vi.mocked(getSendReceiptByRequestKey).mockImplementationOnce(async () => {
    login("other@example.test");
    return null;
  });
  await expect(result.current.submit(prepare)).rejects.toThrow("send_login");
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(result.current.attempt.current).not.toBeNull();
});
