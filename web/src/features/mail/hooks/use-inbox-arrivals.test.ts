import { act, renderHook } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { useInboxArrivals } from "./use-inbox-arrivals";
import type { MessageSummary } from "@/features/mailbox/mailbox-api";

afterEach(() => vi.useRealTimers());
describe("inbox polling", () => {
  it("counts two replies to one thread, ignores a stale probe and only acknowledges a successful refresh", async () => {
    vi.useFakeTimers();
    const hold = vi.fn();
    const refresh = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const check = vi
      .fn()
      .mockResolvedValueOnce({ uid_next: 27, count: 2 })
      .mockResolvedValueOnce({ uid_next: 27, count: 2 });
    const scroller = { current: document.createElement("div") };
    scroller.current.scrollTop = 491;
    const rows = [
      { uid: 23, conversation_id: "unchanged" },
    ] as MessageSummary[];
    const { result, unmount } = renderHook(() =>
      useInboxArrivals(
        { next: 24, paged: true, hold, check, refresh },
        rows,
        true,
        scroller,
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(check).toHaveBeenCalledTimes(2);
    expect(check.mock.calls.map((c) => c[0])).toEqual([24, 24]);
    expect(result.current.count).toBe(2);
    expect(refresh).not.toHaveBeenCalled();
    await act(() => result.current.reveal());
    expect(result.current.count).toBe(2);
    expect(scroller.current.scrollTop).toBe(491);
    await act(() => result.current.reveal());
    expect(result.current.count).toBe(0);
    expect(scroller.current.scrollTop).toBe(0);
    unmount();
    expect(hold).toHaveBeenLastCalledWith(false);
  });
  it("recounts deletions and does not consume arrivals newer than the click", async () => {
    vi.useFakeTimers();
    const hold = vi.fn(),
      refresh = vi.fn().mockResolvedValue(true);
    const check = vi
      .fn()
      .mockResolvedValueOnce({ uid_next: 29, count: 3 })
      .mockResolvedValueOnce({ uid_next: 29, count: 1 })
      .mockResolvedValue({ uid_next: 31, count: 2 });
    const scroller = { current: document.createElement("div") };
    const { result, rerender } = renderHook(
      (next: number) =>
        useInboxArrivals(
          { next, paged: false, hold, check, refresh },
          [],
          true,
          scroller,
        ),
      { initialProps: 25 },
    );
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(result.current.count).toBe(3);
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(result.current.count).toBe(1);
    await act(() => result.current.reveal());
    await act(async () => rerender(31));
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(check.mock.calls.at(-1)?.[0]).toBe(29);
    expect(result.current.count).toBe(2);
  });
});
