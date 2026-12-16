import { describe, expect, it } from "vitest";
import { toWorkspaceRoute } from "./declarative-view";

/**
 * Regression for F-a531a7a6b7: the navigation allow-list used to test raw
 * string prefixes, so dot-segment targets like /workspace/../console
 * resolved outside the workspace namespace.
 */
describe("toWorkspaceRoute (declarative view navigation allow-list)", () => {
  it("passes plain workspace and /apps routes", () => {
    expect(toWorkspaceRoute("/workspace")).toBe("/workspace");
    expect(toWorkspaceRoute("/workspace/mail")).toBe("/workspace/mail");
    expect(toWorkspaceRoute("/apps/crm/main")).toBe("/workspace/apps/crm/main");
  });

  it("keeps query strings and hashes", () => {
    expect(toWorkspaceRoute("/workspace/mail?folder=INBOX#top")).toBe(
      "/workspace/mail?folder=INBOX#top",
    );
  });

  it("rejects dot-segment escapes after URL normalization", () => {
    expect(toWorkspaceRoute("/workspace/../console")).toBeNull();
    expect(toWorkspaceRoute("/workspace/%2e%2e/console/settings")).toBeNull();
    expect(toWorkspaceRoute("/apps/../../console")).toBeNull();
    // %2f is a single encoded segment (the URL parser does not decode it
    // into a separator), so it stays inside the workspace namespace.
    expect(toWorkspaceRoute("/workspace/..%2fconsole")).toBe(
      "/workspace/..%2fconsole",
    );
  });

  it("rejects backslashes, control characters and non-relative targets", () => {
    expect(toWorkspaceRoute("/workspace\\console")).toBeNull();
    expect(toWorkspaceRoute("/workspace/\u0000console")).toBeNull();
    expect(toWorkspaceRoute("https://evil.example/workspace")).toBeNull();
    expect(toWorkspaceRoute("//evil.example/workspace")).toBeNull();
    expect(toWorkspaceRoute("console/settings")).toBeNull();
    expect(toWorkspaceRoute("")).toBeNull();
  });
});
