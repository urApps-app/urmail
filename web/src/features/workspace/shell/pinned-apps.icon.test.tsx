import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PinnedAppIcon } from "./pinned-apps";
import type { NormalizedWorkspaceAppItem } from "@/features/workspace/apps/workspace-apps-model";

/**
 * Regression for F-5def0cae6d: APP_ICON_MAP[token] resolved inherited
 * Object.prototype keys, so a plugin icon token like "constructor" handed
 * the renderer a non-component and crashed the workspace shell.
 */
describe("PinnedAppIcon prototype-safe token lookup", () => {
  const app = (icon: string) =>
    ({
      plugin_id: "evil-app",
      connected: true,
      icon,
    }) as unknown as NormalizedWorkspaceAppItem;

  it.each(["constructor", "tostring", "hasownproperty", "valueof"])(
    "renders the fallback icon for inherited key %s without crashing",
    (token) => {
      const { container } = render(<PinnedAppIcon app={app(token)} />);
      const iconEl = container.querySelector("[data-icon]");
      expect(iconEl).not.toBeNull();
      // The fallback is a real Lucide icon component (the shell's default
      // app-window icon), never an inherited Object.prototype member — the
      // old map lookup returned undefined Icon components and crashed.
      expect(iconEl?.getAttribute("data-icon")).toBe("app-window");
    },
  );

  it("still resolves own-property tokens", () => {
    const { container } = render(<PinnedAppIcon app={app("mail")} />);
    expect(
      container.querySelector("[data-icon]")?.getAttribute("data-icon"),
    ).toBe("mail");
  });
});
