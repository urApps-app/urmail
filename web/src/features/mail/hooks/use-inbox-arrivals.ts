import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { MessageSummary } from "@/features/mailbox/mailbox-api";

export interface ArrivalMonitor {
  next?: number;
  paged: boolean;
  hold: (held: boolean) => void;
  check: (
    from: number,
    signal: AbortSignal,
  ) => Promise<{ uid_next: number; count: number }>;
  refresh: () => Promise<boolean>;
}

// The caller remounts the list on a change of mailbox, folder, filter or UIDVALIDITY.
// A protected viewport polls just the arrival range. Manual refresh, flag changes
// and legacy servers may still replace the page; preserve those arrivals as well.
export function useInboxArrivals(
  monitor: ArrivalMonitor | undefined,
  messages: MessageSummary[],
  reading: boolean,
  scroller: React.RefObject<HTMLDivElement | null>,
) {
  const [scrolled, setScrolled] = useState(false);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [revealedNext, setRevealedNext] = useState<number>();
  const next = monitor?.next;
  const from = useRef(next);
  const latestProbe = useRef(next);
  const pending = useRef(new Set<number>());
  const protectedView = reading || scrolled;
  const held = protectedView || count > 0;
  const hold = monitor?.hold;
  const check = monitor?.check;
  const refresh = monitor?.refresh;
  const paged = monitor?.paged;
  const serial = useRef(0);
  const maxUID = messages.reduce((max, m) => Math.max(max, m.uid), 0);
  const legacyNext = useRef(maxUID + 1);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !hold) return;
    const scroll = () => setScrolled(el.scrollTop > 1);
    scroll();
    el.addEventListener("scroll", scroll, { passive: true });
    return () => el.removeEventListener("scroll", scroll);
  }, [scroller, hold]);

  useLayoutEffect(() => {
    hold?.(!!next && held);
    return () => hold?.(false);
  }, [next, held, hold]);

  useLayoutEffect(() => {
    if (!hold || loading) return;
    if (!held) {
      from.current = next;
      latestProbe.current = next;
      legacyNext.current = maxUID + 1;
      pending.current.clear();
      return;
    }
    if (!legacyNext.current) legacyNext.current = maxUID + 1;
    if (next && !from.current) from.current = next;
    if (next) return;
    for (const m of messages)
      if (m.uid >= legacyNext.current) pending.current.add(m.uid);
    setCount(pending.current.size);
  }, [hold, held, next, messages, maxUID, loading]);

  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  const reveal = useCallback(async () => {
    if (!refresh || loading) return;
    const id = ++serial.current;
    const acknowledged = latestProbe.current;
    setLoading(true);
    try {
      if (!(await refresh()) || id !== serial.current) return;
      pending.current.clear();
      from.current = acknowledged;
      setRevealedNext(acknowledged);
      legacyNext.current = 0;
      setCount(0);
      if (scroller.current) scroller.current.scrollTop = 0;
      setScrolled(false);
    } finally {
      if (id === serial.current) setLoading(false);
    }
  }, [refresh, loading, scroller]);

  useEffect(() => {
    if (!next || !check || !refresh || loading || (!held && !paged)) return;
    const abort = new AbortController();
    let busy = false;
    const poll = async () => {
      const start = from.current;
      if (!start || busy || document.hidden) return;
      busy = true;
      const id = serial.current;
      try {
        const result = await check(start, abort.signal);
        if (
          abort.signal.aborted ||
          id !== serial.current ||
          start !== from.current
        )
          return;
        if (result.count && !held) {
          await refresh();
          return;
        }
        latestProbe.current = result.uid_next;
        setCount(result.count);
        if (!result.count) from.current = result.uid_next;
      } catch {
        // Full refresh reports errors using the existing folder access and
        // generation checks. Never clear the notice on a failed probe.
        if (!abort.signal.aborted && id === serial.current) await refresh();
      } finally {
        busy = false;
      }
    };
    if (from.current && next > from.current) void poll();
    const timer = window.setInterval(poll, 30000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [check, refresh, held, paged, next, loading]);
  return { count, loading, reveal, revealedNext };
}
