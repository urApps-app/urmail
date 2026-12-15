import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAT_SCOPES, ScopeSelector } from "./scope-selector";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) =>
      opts?.defaultValue ?? key,
  }),
}));

afterEach(() => {
  cleanup();
});

describe("ScopeSelector (PAT)", () => {
  it("exposes all canonical member PAT scopes and omits legacy invalid scopes", () => {
    const onChange = vi.fn();
    render(<ScopeSelector kind="pat" selected={[]} onChange={onChange} />);

    const expectedScopes = [
      "mail:read",
      "mail:write",
      "mail:draft",
      "mail:send",
      "mail:delete",
      "calendar:read",
      "calendar:write",
      "calendar:delete",
      "contacts:read",
      "contacts:write",
      "contacts:delete",
      "directory:read",
      "tasks:read",
      "tasks:write",
      "tasks:delete",
      "notes:read",
      "notes:write",
      "notes:delete",
      "apps:read",
      "apps:write",
      "apps:destructive",
      "pats:read",
      "pats:write",
    ];

    expect(PAT_SCOPES.map((s) => s.scope)).toEqual(expectedScopes);
    for (const sc of expectedScopes) {
      expect(screen.getByRole("button", { name: sc })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "messages:read" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "attachments:read" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "directory:read" }));
    expect(onChange).toHaveBeenCalledWith(["directory:read"]);
  });
});
