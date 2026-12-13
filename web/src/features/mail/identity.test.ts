import { describe, expect, it } from "vitest";
import {
  chooseMailboxIdentity,
  defaultComposeFrom,
  resolveReplyFrom,
} from "./identity";
import type {
  MailboxIdentity,
  MailboxSettingsView,
} from "@/features/mailbox/mailbox-api";

function settings(
  overrides: Partial<MailboxSettingsView["preferences"]> = {},
  address = "me@acme.test",
): MailboxSettingsView {
  return {
    address,
    display_name: "Me",
    signature_text: "",
    signature_html: "",
    preferences: { reply_identity: "default", ...overrides },
    version: 1,
    updated_at: "2026-12-13T00:00:00Z",
  };
}

const identities: MailboxIdentity[] = [
  { address: "me@acme.test", primary: true },
  { address: "sales@acme.test", primary: false },
];

describe("chooseMailboxIdentity", () => {
  it("keeps an explicit draft From", () => {
    expect(
      chooseMailboxIdentity(settings(), identities, {
        from: "sales@acme.test",
        mode: "reply",
      }),
    ).toBe("sales@acme.test");
  });

  it("uses the preferred default identity", () => {
    expect(
      chooseMailboxIdentity(
        settings({ default_from: "sales@acme.test" }),
        identities,
        { mode: "new" },
      ),
    ).toBe("sales@acme.test");
  });

  it("falls back to the mailbox address when the default is not sendable", () => {
    expect(
      chooseMailboxIdentity(
        settings({ default_from: "elsewhere@other.test" }),
        identities,
        { mode: "new" },
      ),
    ).toBe("me@acme.test");
  });

  it("pins the receiving identity for replies when reply_identity is not default", () => {
    expect(
      chooseMailboxIdentity(
        settings({ reply_identity: "recipient" }),
        identities,
        {
          mode: "reply",
          replyRecipients: ["someone@else.test", "sales@acme.test"],
        },
      ),
    ).toBe("sales@acme.test");
  });

  it("ignores the receiving identity for replies when reply_identity is default", () => {
    expect(
      chooseMailboxIdentity(
        settings({ reply_identity: "default" }),
        identities,
        { mode: "reply", replyRecipients: ["sales@acme.test"] },
      ),
    ).toBe("me@acme.test");
  });
});

describe("resolveReplyFrom", () => {
  const message = {
    from: [{ email: "client@example.test" }],
    to: [{ email: "sales@acme.test" }],
    cc: [{ email: "me@acme.test" }],
  };

  it("returns the receiving identity for a reply (F3)", () => {
    expect(
      resolveReplyFrom(
        message,
        settings({ reply_identity: "recipient" }),
        identities,
      ),
    ).toBe("sales@acme.test");
  });

  it("returns the default identity when the mailbox replies as default", () => {
    expect(resolveReplyFrom(message, settings(), identities)).toBe(
      "me@acme.test",
    );
  });

  it("returns undefined when the settings are unavailable", () => {
    expect(resolveReplyFrom(message, null, identities)).toBeUndefined();
    expect(resolveReplyFrom(message, undefined, identities)).toBeUndefined();
  });

  it("keeps the sendable mailbox address as the last resort", () => {
    const foreign = settings({ default_from: "nope@other.test" });
    expect(resolveReplyFrom(message, foreign, [])).toBe("me@acme.test");
  });
});

describe("defaultComposeFrom", () => {
  it("prefers the default From, then the primary identity", () => {
    expect(
      defaultComposeFrom(
        settings({ default_from: "sales@acme.test" }),
        identities,
      ),
    ).toBe("sales@acme.test");
    expect(defaultComposeFrom(settings(), identities)).toBe("me@acme.test");
  });

  it("falls back to the mailbox address without identities", () => {
    expect(defaultComposeFrom(settings(), [])).toBe("me@acme.test");
  });

  it("returns an empty string when nothing is known", () => {
    expect(defaultComposeFrom(null, [])).toBe("");
  });
});
