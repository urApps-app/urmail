import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

test.skip(
  process.env.URMAIL_E2E_NATIVE_FIXTURE !== "1",
  "Requires the isolated local Vite fixture",
);

interface FixtureHandlers {
  onDraftSave?: (data: unknown) => void;
  onSend?: (headers: Record<string, string>, body: unknown) => void;
  onSchedule?: (headers: Record<string, string>, body: unknown) => void;
  onCancel?: () => void;
}

async function setupComposeFixture(page: Page, handlers: FixtureHandlers = {}) {
  const catalogue = JSON.parse(
    await readFile(
      resolve(process.cwd(), "../internal/i18n/locales/zh-CN.json"),
      "utf8",
    ),
  ) as Record<string, string>;

  await page.addInitScript(() => {
    sessionStorage.setItem("urmail.mailbox-token", "fixture-token");
    sessionStorage.setItem("urmail.mailbox-address", "reader@example.test");
    localStorage.setItem("urmail.webmail_version", "next");
  });

  const folder = "b64.RHJhZnRz";
  let detail: Record<string, unknown> | undefined;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (!path.startsWith("/api/")) return route.continue();

    let payload: unknown = {};
    if (path.startsWith("/api/v1/i18n/")) payload = catalogue;
    else if (path.endsWith("/branding"))
      payload = { brand: { name: "urMail Next", theme: {} } };
    else if (path.endsWith("/mailbox/status"))
      payload = { native: true, mail_host: "box.example.test" };
    else if (path.endsWith("/mailbox/folders"))
      payload = {
        folders: [
          { name: "INBOX", name_enc: "INBOX", delimiter: "/", flags: [] },
          {
            name: "Drafts",
            name_enc: folder,
            delimiter: "/",
            flags: ["\\Drafts"],
          },
        ],
      };
    else if (path.endsWith(`/${folder}/messages/888`)) {
      if (!detail) throw new Error("Missing saved draft");
      payload = detail;
    } else if (
      path.endsWith("/messages") ||
      (path.endsWith("/mailbox/drafts") && route.request().method() === "GET")
    ) {
      const messages =
        detail && (path.includes(folder) || path.endsWith("/mailbox/drafts"))
          ? [detail]
          : [];
      payload = {
        messages,
        total: messages.length,
        uid_validity: 1,
        limit: 50,
        offset: 0,
        name_enc: folder,
      };
    } else if (path.endsWith("/mailbox/drafts")) {
      const body = route.request().postDataJSON();
      const contacts = (items: string[] = []) =>
        items.map((email) => ({ email }));
      detail = {
        uid: 888,
        uid_validity: 1,
        folder_enc: folder,
        subject: body.subject,
        text: body.text,
        html: body.html,
        from: contacts([body.from ?? "reader@example.test"]),
        to: contacts(body.to),
        cc: contacts(body.cc),
        bcc: contacts(body.bcc),
        date: "2026-10-30T08:00:00Z",
        flags: ["\\Draft"],
        size: 100,
        attachments: [],
      };
      handlers.onDraftSave?.(body);
      payload = {
        saved: true,
        uid: 888,
        uid_validity: 1,
        folder: "Drafts",
        name_enc: "b64.RHJhZnRz",
      };
    } else if (
      path.endsWith("/mailbox/scheduled-sends") &&
      route.request().method() === "POST"
    ) {
      const body = route.request().postDataJSON();
      handlers.onSchedule?.(route.request().headers(), body);
      payload = {
        id: 42,
        status: "pending",
        draft_uid: body.draft_uid,
        draft_uidvalidity: body.draft_uidvalidity,
        send_at: new Date(Date.now() + body.undo_seconds * 1000).toISOString(),
      };
    } else if (
      path.endsWith("/scheduled-sends/42") &&
      route.request().method() === "DELETE"
    ) {
      handlers.onCancel?.();
      payload = { cancelled: true, item: { id: 42, status: "cancelled" } };
    } else if (path.endsWith("/mailbox/send")) {
      const headers = route.request().headers();
      const body = route.request().postDataJSON();
      handlers.onSend?.(headers, body);
      payload = { sent: true };
    }

    await route.fulfill({
      status: 200,
      headers:
        (path.endsWith("/mailbox/drafts") &&
          route.request().method() === "PUT") ||
        url.searchParams.get("verify") === "draft"
          ? { "X-Draft-Version": "fixture-888" }
          : {},
      contentType: "application/json",
      body: JSON.stringify(payload),
    });
  });
}

test.describe("Webmail Compose & Debounced Drafts", () => {
  test("validates recipient chip, subject, and attachment size limits", async ({
    page,
  }) => {
    await setupComposeFixture(page);
    await page.goto("/workspace/mail");

    // Click compose button in rail
    const composeBtn = page.getByTestId("webmail-compose-button");
    await composeBtn.click();

    // Verify dock appears
    await expect(page.getByTestId("webmail-compose-dock")).toBeVisible();

    // Type recipient and press Enter
    const toInput = page.getByTestId("compose-to-input");
    await toInput.fill("partner@example.test");
    await toInput.press("Enter");

    await expect(
      page.getByTestId("recipient-pill-partner@example.test"),
    ).toBeVisible();

    // Fill subject
    const subjectInput = page.getByTestId("compose-subject-input");
    await subjectInput.fill("Project Kickoff Proposal");

    // Verify send button is enabled
    const sendBtn = page.getByTestId("compose-send-button");
    await expect(sendBtn).toBeEnabled();

    // Test file attachment over 5MB limit rejection
    const fileInput = page.getByTestId("compose-file-input");
    const oversizedBuffer = Buffer.alloc(6 * 1024 * 1024, "a");
    await fileInput.setInputFiles({
      name: "large-video.mp4",
      mimeType: "video/mp4",
      buffer: oversizedBuffer,
    });

    await expect(page.getByTestId("attachment-error-notice")).toBeVisible();
    await expect(sendBtn).toBeDisabled();

    // Attach valid file under limit
    const validBuffer = Buffer.from("Valid attachment content", "utf-8");
    await fileInput.setInputFiles({
      name: "specs.txt",
      mimeType: "text/plain",
      buffer: validBuffer,
    });

    await expect(page.getByTestId("attachment-error-notice")).toHaveCount(0);
    await expect(sendBtn).toBeEnabled();
  });

  test("debounces draft auto-save and restores draft with enabled send button after page reload (P0 regression)", async ({
    page,
  }) => {
    let savedDraftData: unknown = null;
    await setupComposeFixture(page, {
      onDraftSave: (data) => {
        savedDraftData = data;
      },
    });

    await page.goto("/workspace/mail");
    await page.getByTestId("webmail-compose-button").click();
    await expect(page.getByTestId("webmail-compose-dock")).toBeVisible();

    // Enter recipient
    const toInput = page.getByTestId("compose-to-input");
    await toInput.fill("partner@example.test");
    await toInput.press("Enter");

    // Enter subject
    const subjectInput = page.getByTestId("compose-subject-input");
    await subjectInput.fill("Draft Recovery Subject 2026");

    // Enter body in TipTap editor
    const editor = page.locator(".tiptap.ProseMirror");
    await editor.click();
    await page.keyboard.type("This draft must survive page reload.");

    // Wait for the debounced save and its committed UID to reach the stash.
    await expect.poll(() => savedDraftData).not.toBeNull();

    // The durable stash is scoped to the authenticated mailbox.
    const savedKey =
      "urmail.webmail.active_draft:reader@example.test:draft:888:1";
    const stored = () =>
      page.evaluate(
        (key) =>
          localStorage.getItem(key + ":main-" + history.state.urmailBranch),
        savedKey,
      );
    await expect.poll(stored).not.toBeNull();
    const parsed = JSON.parse((await stored())!);
    expect(parsed.uid).toBe(888);
    expect(parsed.uid_validity).toBe(1);
    expect(parsed.to).toContain("partner@example.test");
    expect(parsed.subject).toBe("Draft Recovery Subject 2026");

    // Real browser reload (P0 #1 reproduction trigger)
    await page.reload();

    // Confirmed drafts belong to Drafts. A new composer must not inherit them.
    await page.getByRole("button", { name: "草稿箱", exact: true }).click();
    await page.getByTestId("mail-row-888").click();
    await expect(page.getByTestId("webmail-compose-dock")).toBeVisible();

    // Assert recipient pill is recovered
    await expect(
      page.getByTestId("recipient-pill-partner@example.test"),
    ).toBeVisible();

    // Assert subject is recovered
    await expect(page.getByTestId("compose-subject-input")).toHaveValue(
      "Draft Recovery Subject 2026",
    );

    // Assert send button is ENABLED (P0 #1 bug was disabled permanent lock)
    const sendBtn = page.getByTestId("compose-send-button");
    await expect(sendBtn).toBeEnabled();
  });

  test("replays an interrupted save with the original key and all recipients after reload", async ({
    page,
  }) => {
    await setupComposeFixture(page);
    const attempts: { key: string; body: unknown }[] = [];
    let offline = true;
    await page.route("**/mailbox/drafts", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      attempts.push({
        key: route.request().headers()["idempotency-key"],
        body: route.request().postDataJSON(),
      });
      if (offline) return route.abort();
      return route.fallback();
    });
    await page.goto("/workspace/mail");
    await page.getByTestId("webmail-compose-button").click();
    await page.getByTestId("compose-to-input").fill("offline@example.test");
    await page.getByTestId("compose-to-input").press("Enter");
    await page.getByTestId("compose-subject-input").fill("Interrupted draft");
    await page
      .locator(".tiptap.ProseMirror")
      .fill("Body recovered from this device");
    await expect(page.getByTestId("draft-save-error-notice")).toBeVisible();
    expect(attempts[0].key).toBeTruthy();
    await page.reload();
    offline = false;
    await page.getByTestId("webmail-compose-button").click();
    await expect(page.getByTestId("compose-subject-input")).toHaveValue(
      "Interrupted draft",
    );
    await expect(
      page.getByTestId("recipient-pill-offline@example.test"),
    ).toBeVisible();
    await expect(page.locator(".tiptap.ProseMirror")).toContainText(
      "Body recovered from this device",
    );
    await expect(page.getByTestId("compose-send-button")).toBeEnabled();
    await expect.poll(() => attempts.length).toBeGreaterThan(1);
    expect(attempts.at(-1)).toEqual(attempts[0]);
    await expect
      .poll(() =>
        page.evaluate(() =>
          localStorage.getItem(
            "urmail.webmail.active_draft:reader@example.test:draft:888:1:main-" +
              history.state.urmailBranch,
          ),
        ),
      )
      .not.toBeNull();
  });
  for (const found of [true, false]) {
    test(`verifies a lost immediate response by key and ${found ? "accepts its receipt" : "requires an explicit same-key retry when absent"}`, async ({
      page,
    }) => {
      let saves = 0;
      let direct = 0;
      const calls: { key: string; method: string; body?: unknown }[] = [];
      await setupComposeFixture(page, {
        onDraftSave: () => saves++,
        onSend: () => direct++,
      });
      await page.addInitScript(() =>
        localStorage.setItem("urmail.webmail.undo_send_delay", "0"),
      );
      const accepted = {
        id: 42,
        status: "sent",
        draft_uid: 888,
        draft_uidvalidity: 1,
        send_at: new Date().toISOString(),
      };
      await page.route("**/mailbox/scheduled-sends**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const key = req.headers()["idempotency-key"];
        if (
          req.method() === "GET" &&
          url.searchParams.get("lookup") === "key"
        ) {
          calls.push({ key, method: "GET" });
          return route.fulfill({ json: { items: found ? [accepted] : [] } });
        }
        if (req.method() !== "POST") return route.fallback();
        expect(req.headers()["x-draft-version"]).toBe("fixture-888");
        calls.push({ key, method: "POST", body: req.postDataJSON() });
        if (calls.length === 1) return route.abort();
        return route.fulfill({ json: accepted });
      });
      await page.goto("/workspace/mail");
      await page.getByTestId("webmail-compose-button").click();
      const to = page.getByTestId("compose-to-input");
      await to.fill("partner@example.test");
      await to.press("Enter");
      await page.getByTestId("compose-subject-input").fill("Immediate send");
      await page.getByTestId("compose-send-button").click();
      const action = page.getByTestId("send-retry-button");
      await expect(action).toContainText("核对发送状态");
      expect(calls).toHaveLength(1);
      const first = calls[0];
      expect(first.key).toMatch(/^[0-9a-f-]{36}$/i);
      expect(first.body).toEqual({
        draft_uid: 888,
        draft_uidvalidity: 1,
        immediate: true,
      });
      await action.click();
      if (!found) {
        await expect(action).toContainText("重试发送");
        expect(calls).toEqual([first, { key: first.key, method: "GET" }]);
        await action.click();
      }
      await expect(page.getByTestId("webmail-compose-dock")).toBeHidden();
      expect(calls).toEqual([
        first,
        { key: first.key, method: "GET" },
        ...(found ? [] : [first]),
      ]);
      expect(saves).toBe(1);
      expect(direct).toBe(0);
    });
  }
  test("uses one idempotent server schedule and restores the draft on confirmed undo", async ({
    page,
  }) => {
    let capturedHeaders: Record<string, string> = {};
    let accepted: unknown;
    let cancellations = 0;
    let directSends = 0;
    await setupComposeFixture(page, {
      onSchedule: (headers, body) => {
        capturedHeaders = headers;
        accepted = body;
      },
      onCancel: () => {
        ++cancellations;
      },
      onSend: () => {
        ++directSends;
      },
    });
    await page.goto("/workspace/mail");
    await page.getByTestId("webmail-compose-button").click();
    const to = page.getByTestId("compose-to-input");
    await to.fill("partner@example.test");
    await to.press("Enter");
    await page
      .getByTestId("compose-subject-input")
      .fill("Important Notification");
    await page.getByTestId("compose-send-button").click();
    await expect(page.getByTestId("undo-send-button")).toBeVisible();
    expect(accepted).toMatchObject({
      draft_uid: 888,
      draft_uidvalidity: 1,
      undo_seconds: 5,
    });
    expect(capturedHeaders["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/i);
    await page.getByTestId("undo-send-button").click();
    await expect.poll(() => cancellations).toBe(1);
    await expect(page.getByTestId("undo-send-toast")).toBeHidden();
    await expect(page.getByTestId("compose-subject-input")).toHaveValue(
      "Important Notification",
    );
    expect(directSends).toBe(0);
  });
  test("reconciles a lost scheduling response without another draft or a direct send", async ({
    page,
  }) => {
    let drafts = 0;
    let sends = 0;
    const keys: string[] = [];
    await setupComposeFixture(page, {
      onDraftSave: () => {
        ++drafts;
      },
      onSend: () => {
        ++sends;
      },
    });
    await page.route("**/mailbox/scheduled-sends", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length === 1) return route.abort("failed");
      return route.fulfill({
        json: {
          id: 42,
          status: "pending",
          send_at: new Date(Date.now() + 10000).toISOString(),
        },
      });
    });
    let lookups = 0;
    await page.route("**/mailbox/scheduled-sends?lookup=key", async (route) => {
      expect(route.request().method()).toBe("GET");
      expect(route.request().headers()["idempotency-key"]).toBe(keys[0]);
      lookups++;
      return route.fulfill({
        json: {
          items: [
            {
              id: 42,
              status: "pending",
              draft_uid: 888,
              draft_uidvalidity: 1,
              send_at: new Date(Date.now() + 10000).toISOString(),
            },
          ],
        },
      });
    });
    let cancels = 0;
    await page.route("**/mailbox/scheduled-sends/42", async (route) => {
      ++cancels;
      return cancels === 1
        ? route.abort("failed")
        : route.fulfill({ json: { cancelled: true } });
    });
    await page.goto("/workspace/mail");
    await page.getByTestId("webmail-compose-button").click();
    const to = page.getByTestId("compose-to-input");
    await to.fill("partner@example.test");
    await to.press("Enter");
    await page.getByTestId("compose-send-button").click();
    await page.getByTestId("send-retry-button").click();
    const undo = page.getByTestId("undo-send-button");
    await undo.click();
    await expect(
      page.getByTestId("undo-send-toast").getByRole("alert"),
    ).toBeVisible();
    await undo.click();
    await expect(page.getByTestId("undo-send-toast")).toBeHidden();
    expect(keys).toHaveLength(1);
    expect(lookups).toBe(1);
    expect(drafts).toBe(1);
    expect(sends).toBe(0);
  });
});
