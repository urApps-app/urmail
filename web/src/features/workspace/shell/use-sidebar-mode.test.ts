import { describe, expect, it } from "vitest";
import {
  isWorkspaceHomePath,
  routeRailSection,
  routeWantsRail,
} from "./use-sidebar-mode";

describe("routeWantsRail (F16)", () => {
  it("keeps the saved preference on the workspace home page", () => {
    expect(routeWantsRail("/workspace")).toBe(false);
    expect(routeWantsRail("/workspace/")).toBe(false);
    expect(isWorkspaceHomePath("/workspace")).toBe(true);
    expect(isWorkspaceHomePath("/workspace/")).toBe(true);
  });

  it("forces the icon rail on every other workspace route", () => {
    for (const path of [
      "/workspace/mail",
      "/workspace/calendar",
      "/workspace/notes",
      "/workspace/contacts",
      "/workspace/directory",
      "/workspace/tasks",
      "/workspace/apps",
      "/workspace/settings",
      "/workspace/trash",
      "/workspace/notifications",
      "/workspace/mcp-confirmations",
      "/workspace/popout/read",
    ]) {
      expect(routeWantsRail(path), path).toBe(true);
    }
  });

  it("leaves /console and other non-workspace paths untouched", () => {
    expect(routeWantsRail("/console")).toBe(false);
    expect(routeWantsRail("/console/mailboxes")).toBe(false);
    expect(routeWantsRail("/login")).toBe(false);
    expect(routeWantsRail("/workspacex")).toBe(false);
    expect(routeWantsRail("/webmail")).toBe(false);
  });

  it("groups forced-rail routes by page section so an expansion stays per page", () => {
    expect(routeRailSection("/workspace/mail")).toBe("mail");
    expect(routeRailSection("/workspace/mail/u/42")).toBe("mail");
    expect(routeRailSection("/workspace/apps/urmail-ai")).toBe("apps");
    expect(routeRailSection("/workspace")).toBeNull();
    expect(routeRailSection("/console")).toBeNull();
  });
});
