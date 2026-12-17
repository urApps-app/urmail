import { renderHook, act } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { saveDraft } from "@/features/mailbox/mailbox-api";
import { useDebouncedDraft } from "./use-debounced-draft";
vi.mock("@/features/mailbox/mailbox-api", () => ({
  getMailboxAddress: () => "sender@example.test",
  getExpiredMailboxSession: () => null,
  saveDraft: vi.fn(),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(saveDraft).mockReset();
  localStorage.clear();
});
const initial = {
  uid: 10,
  uid_validity: 70,
  subject: "Server version",
  text: "body",
};
const saved = {
  uid: 11,
  uid_validity: 70,
  saved: true,
  folder: "Drafts",
  name_enc: "Drafts",
};

it("does not mark a failed local write as saved", async () => {
  const h = renderHook(() =>
    useDebouncedDraft(undefined, undefined, undefined, undefined, {
      serverDraftDisabled: true,
    }),
  );
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  act(() => h.result.current.updateDraft({ subject: "Cannot lose this" }));
  expect(h.result.current.isDirty).toBe(true);
  expect(h.result.current.lastSaveFailed).toBe(true);
  await act(async () => {
    expect(await h.result.current.flushPending()).toBe(false);
  });
  expect(saveDraft).not.toHaveBeenCalled();
  h.unmount();
});

it("separates sender identities before a previous receipt can arrive", async () => {
  const h = renderHook(() =>
    useDebouncedDraft(initial, undefined, undefined, undefined, {
      serverDraftDisabled: (from) => from === "source:external",
    }),
  );
  let resolve!: (value: typeof saved) => void;
  vi.mocked(saveDraft).mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  act(() => h.result.current.updateDraft({ subject: "Native edit" }));
  let result!: Promise<boolean>;
  act(() => {
    result = h.result.current.retrySave();
  });
  act(() =>
    h.result.current.updateDraft({
      from: "source:external",
      subject: "External edit",
    }),
  );
  await act(async () => {
    resolve(saved);
    await result;
  });
  expect(h.result.current.draft.uid).toBeUndefined();
  expect(h.result.current.draft.subject).toBe("External edit");
  expect(h.result.current.localOnly).toBe(true);
  expect(h.result.current.isDirty).toBe(false);
  expect(saveDraft).toHaveBeenCalledTimes(1);
  h.unmount();
});

it("offers unsynced local content and replays its exact APPEND before edits", async () => {
  vi.mocked(saveDraft)
    .mockRejectedValueOnce(new Error("lost acknowledgement"))
    .mockResolvedValueOnce(saved)
    .mockResolvedValueOnce({ ...saved, uid: 12 });
  const original = renderHook(() => useDebouncedDraft(initial));
  act(() =>
    original.result.current.updateDraft({ subject: "Unconfirmed edit" }),
  );
  await act(async () => {
    expect(await original.result.current.retrySave()).toBe(false);
  });
  original.unmount();
  const h = renderHook(() => useDebouncedDraft(initial));
  expect(h.result.current.draft.subject).toBe("Server version");
  expect(h.result.current.recovery?.subject).toBe("Unconfirmed edit");
  act(() => h.result.current.chooseRecovery(true));
  act(() => h.result.current.updateDraft({ subject: "Newer edit" }));
  await act(async () => {
    expect(await h.result.current.retrySave()).toBe(true);
  });
  const calls = vi.mocked(saveDraft).mock.calls;
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[2][0]).toMatchObject({ subject: "Newer edit", uid: 11 });
  expect(calls[2][1]).not.toBe(calls[1][1]);
  expect(h.result.current.draft.uid).toBe(12);
  expect(h.result.current.isDirty).toBe(false);
  h.unmount();
  const clean = renderHook(() => useDebouncedDraft({ ...initial, uid: 12 }));
  expect(clean.result.current.recovery).toBe(null);
  clean.unmount();
});
