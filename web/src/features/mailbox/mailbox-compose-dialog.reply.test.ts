import { beforeEach, describe, expect, it } from "vitest";
import { draftFromMessage } from "./mailbox-compose-dialog";
import { setMailboxSession } from "./mailbox-api";
import type { MessageDetail } from "./mailbox-api";

const message: MessageDetail = {
  uid: 1,
  subject: "Hello",
  from: [{ email: "author@example.test" }],
  reply_to: [{ email: "list@example.test" }],
  to: [{ email: "me@example.test" }, { email: "bob@example.test" }],
  cc: [{ email: "cara@example.test" }, { email: "list@example.test" }],
  date: "2026-10-26T00:00:00Z",
  flags: [],
  size: 10,
  text: "body",
  attachments: [],
};

describe("draftFromMessage", () => {
  beforeEach(() => {
    sessionStorage.clear();
    setMailboxSession({
      token: "t",
      address: "me@example.test",
      expires_at: "2099-01-01T00:00:00Z",
    });
  });

  it("replies to Reply-To and does not copy other recipients", () => {
    const draft = draftFromMessage("reply", message);
    expect(draft.to).toBe("list@example.test");
    expect(draft.cc ?? "").toBe("");
  });

  it("reply-all keeps visible people and drops self", () => {
    const draft = draftFromMessage("reply-all", message);
    expect(draft.to).toBe("list@example.test");
    expect(draft.cc).toBe("bob@example.test, cara@example.test");
  });

  it("sanitizes quoted HTML and escapes sender/subject when embedding a reply quote", () => {
    const evil: MessageDetail = {
      ...message,
      subject: `Re: <img src=x onerror=alert(1)> & "quotes"`,
      from: [{ email: "author@example.test", name: `<b>Evil</b> & "Co"` }],
      html: `
        <p>hello</p>
        <img src="https://attacker.example/track.png">
        <script>alert(1)</script>
        <div style="background:url(https://attacker.example/bg.png)">styled</div>
      `,
    };
    const draft = draftFromMessage("reply", evil);
    expect(draft.html).toBeTruthy();
    const html = draft.html ?? "";
    // Remote tracking images and active content are stripped by the mail
    // sanitizer before the quote reaches the app-origin editor.
    expect(html).not.toContain("attacker.example");
    expect(html).not.toContain("<script");
    // Sender display name is HTML-escaped, not injected as markup.
    expect(html).not.toContain("<b>Evil</b>");
    expect(html).toContain("&lt;b&gt;Evil&lt;/b&gt;");
  });

  it("sanitizes forwarded HTML the same way", () => {
    const evil: MessageDetail = {
      ...message,
      subject: `Fwd: <style>body{background:url(https://attacker.example/x)}</style>`,
      html: `<img src="https://attacker.example/pixel.gif"><p>fwd</p>`,
    };
    const draft = draftFromMessage("forward", evil);
    const html = draft.html ?? "";
    // The attacker URL may only survive as inert escaped TEXT (subject),
    // never as a live style/img payload.
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<style");
    expect(html).not.toContain('src="https://attacker.example');
    expect(html).toContain("&lt;style&gt;");
  });
});
