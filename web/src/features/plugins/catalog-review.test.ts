import { describe, it, expect, vi } from "vitest";
import { request } from "@/lib/api/client";
import { commitCatalogTarget } from "./api";
import { matchesReview, catalogOutcome } from "./catalog-review";
import {
  extractCatalogPluginEntries,
  getCatalogPluginVersion,
  updateTarget,
  lifecycleReview,
  type CatalogPreview,
  type CatalogTarget,
} from "./types";

vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/client")>()),
  request: vi.fn(),
}));

const release = {
  version: "4.6.1",
  digest: "sha256:abc",
  scopes: ["ops:read"],
  delegated_scopes: [
    "mail:read",
    "mail:write",
    "mail:send",
    "auth:challenge:respond",
  ],
  allowed_hosts: ["api.telegram.org"],
  host_capabilities: ["core:api@1", "core:kv@1", "net:http@1"],
};
const target: CatalogTarget = {
  id: "telegram-bot",
  source_id: 1,
  publisher: "urmail-official",
  action: "install",
  release,
};
const preview: CatalogPreview = {
  ...target,
  source_id: 1,
  publisher: "urmail-official",
  release,
  signature_valid: true,
  visibility: "none",
  review_id: "bound",
};

describe("Catalog approval contract", () => {
  it("does not offer a retired theme in the app catalog", () => {
    const entry = { id: "bot", name: "Bot", kind: "plugin" };
    expect(
      extractCatalogPluginEntries({
        entries: [entry, { id: "frost", name: "Frost", kind: "theme" }],
      }),
    ).toEqual([entry]);
  });
  it("uses only the core-selected release even when a newer version exists", () => {
    expect(
      getCatalogPluginVersion({
        id: "bot",
        name: "Bot",
        release,
        latest_version: "5.0.0",
        releases: [{ version: "5.0.0" }, release],
      }),
    ).toBe("4.6.1");
    expect(
      getCatalogPluginVersion({ id: "bot", name: "Bot", releases: [release] }),
    ).toBe("-");
  });
  it("rejects changed or incomplete package identity, approvals, or visibility", () => {
    expect(matchesReview(target, preview)).toBe(true);
    for (const patch of [
      { id: "other" },
      { source_id: 2 },
      { publisher: "other" },
      { review_id: "" },
      { signature_valid: false },
      { active_version: "1.0.0" },
      { visibility: undefined },
      { release: { ...release, digest: "changed" } },
      { release: { ...release, version: "4.6.2" } },
      { release: { ...release, scopes: undefined } },
      { release: { ...release, host_capabilities: undefined } },
    ]) {
      expect(
        matchesReview(target, { ...preview, ...patch } as CatalogPreview),
      ).toBe(false);
    }
  });
  it("sends the reviewed values and explicit arrays for an install without activation", async () => {
    await commitCatalogTarget("install", preview, false, "step");
    expect(request).toHaveBeenCalledWith(
      "/api/open/v1/plugins/install-from-catalog",
      {
        method: "POST",
        headers: { "X-UrMail-Step-Up": "step" },
        body: {
          id: "telegram-bot",
          version: "4.6.1",
          source_id: 1,
          digest: release.digest,
          auto_enable: false,
          review_id: "bound",
          approved_scopes: [...release.scopes, ...release.delegated_scopes],
          approved_hosts: release.allowed_hosts,
          approved_host_capabilities: release.host_capabilities,
        },
      },
    );
  });
  it("uses a separate restore route with explicit empty grants", async () => {
    const recovery = updateTarget({
      id: "telegram-bot",
      kind: "plugin",
      source_id: 1,
      source_name: "official",
      current_version: "5.0.0",
      action: "compat_downgrade",
      release,
    });
    expect(recovery.action).toBe("restore");
    expect(matchesReview(recovery, preview)).toBe(false);
    const approved = {
      ...preview,
      active_version: "5.0.0",
      release: {
        ...release,
        scopes: [],
        delegated_scopes: [],
        host_capabilities: [],
        allowed_hosts: [],
      },
    };
    expect(matchesReview(recovery, approved)).toBe(true);
    await commitCatalogTarget(recovery.action, approved, false, "step");
    expect(request).toHaveBeenLastCalledWith(
      "/api/open/v1/plugins/telegram-bot/restore-from-catalog",
      expect.objectContaining({
        body: expect.objectContaining({
          approved_scopes: [],
          approved_hosts: [],
          approved_host_capabilities: [],
        }),
      }),
    );
  });
  it("never counts staged, skipped or failed activation responses as active", () => {
    expect(catalogOutcome({ pending_approval: true }, "upgrade", false)).toBe(
      "pending",
    );
    expect(catalogOutcome({ enable_error: "denied" }, "install", true)).toBe(
      "enable_failed",
    );
    expect(catalogOutcome({ skipped: true }, "upgrade", false)).toBe("skipped");
  });
  it("reviews staged permissions and preserves current approvals on a simple re-enable", () => {
    const plugin = {
      id: "bot",
      image_digest: "old",
      version: "1.0.0",
      enabled: false,
      approved_scopes: ["mail:read"],
      manifest: {
        id: "bot",
        name: "Bot",
        version: "1.0.0",
        scopes: ["mail:send"],
      },
    };
    expect(lifecycleReview(plugin, false)?.approved_scopes).toEqual([
      "mail:read",
    ]);
    expect(
      lifecycleReview(
        {
          ...plugin,
          staged_digest: release.digest,
          staged_version: release.version,
          staged_manifest: { ...plugin.manifest, ...release },
        },
        true,
      ),
    ).toEqual({
      digest: release.digest,
      version: release.version,
      approved_scopes: [...release.scopes, ...release.delegated_scopes],
      approved_host_capabilities: release.host_capabilities,
      approved_hosts: release.allowed_hosts,
    });
  });
});
