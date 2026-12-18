import { describe, it, expect } from "vitest";
import { taskDeadline } from "./deadline";
describe("task deadlines", () => {
  it("keeps the creation calendar day and timezone when the viewer travels", () => {
    const now = new Date("2026-12-18T16:00:00Z");
    const task = {
      status: "todo",
      due_date: "2026-12-18",
      due_timezone: "Asia/Shanghai",
      due_at: "2026-12-18T15:59:59Z",
    } as const;
    const d = taskDeadline(task, now, "America/New_York");
    expect(d.overdue).toBe(true);
    expect(d.label).toContain("Asia/Shanghai");
    expect(
      taskDeadline({ ...task, status: "done" }, now, "America/New_York")
        .overdue,
    ).toBe(false);
    expect(
      taskDeadline(task, new Date("2026-12-18T15:59:59Z"), "UTC").today,
    ).toBe(true);
  });
  it("preserves the instant for legacy stamps even at UTC day end", () => {
    const d = taskDeadline(
      { status: "todo", due_at: "2026-12-17T23:59:59Z" },
      new Date("2026-12-18T01:00:00Z"),
      "Asia/Shanghai",
    );
    expect(d.today).toBe(true);
    expect(d.date).toBe("2026-12-18");
  });
});
