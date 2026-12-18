import { formatH23Time } from "@/lib/format-h23";
import { useSyncExternalStore } from "react";
import type { WorkspaceTask } from "./types";

export const localZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const formatters = new Map<string, Intl.DateTimeFormat>();
function dayIn(date: Date, zone: string) {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatters.set(zone, formatter);
  }
  return formatter.format(date);
}

type Deadline = Pick<
  WorkspaceTask,
  "due_at" | "due_date" | "due_timezone" | "status"
>;

export function taskDeadline(
  task: Deadline,
  now = new Date(),
  local = localZone(),
) {
  const instant = task.due_at ? new Date(task.due_at) : null;
  const zone = task.due_date && task.due_timezone ? task.due_timezone : local;
  const date =
    task.due_date ||
    (instant && Number.isFinite(instant.getTime())
      ? dayIn(instant, local)
      : "");
  if (!date)
    return {
      date: "",
      label: null,
      overdue: false,
      today: false,
      zoneHint: "",
    };
  const today = dayIn(now, zone);
  const zoneHint = zone === local ? "" : zone;
  const suffix = task.due_date
    ? zoneHint
    : instant
      ? formatH23Time(instant)
      : "";
  const active = task.status !== "done" && task.status !== "archived";
  return {
    date,
    label: suffix ? `${date} · ${suffix}` : date,
    zoneHint,
    today: active && date === today,
    overdue: active && date < today,
  };
}

// Share one clock across memoized list and board rows.
const listeners = new Set<() => void>();
let timer: number | undefined;
let currentZone = localZone();
function tick() {
  currentZone = localZone();
  for (const notify of listeners) notify();
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    timer = window.setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
  }
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    }
  };
}
export function useTaskDeadline(task: Deadline) {
  useSyncExternalStore(
    subscribe,
    () =>
      currentZone + " " + dayIn(new Date(), task.due_timezone || currentZone),
  );
  return taskDeadline(task, new Date(), currentZone);
}
