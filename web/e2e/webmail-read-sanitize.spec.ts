import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

test.skip(
  process.env.URMAIL_E2E_NATIVE_FIXTURE !== "1",
  "Requires the isolated local Vite fixture",
);

async function setupReadFixture(
  page: Page,
  initialSettings?: Record<string, unknown>,
) {
  const catalogue = JSON.parse(
    await readFile(
      resolve(process.cwd(), "../internal/i18n/locales/zh-CN.json"),
      "utf8",
    ),
  ) as Record<string, string>;

  let savedSettings = {
    display_name: "Reader",
    signature_text: "",
    signature_html: "",
    preferences: { allow_all_remote_images: false },
    version: 1,
    updated_at: "2026-11-06T12:00:00Z",
    address: "reader@example.test",
    ...initialSettings,
  };

  await page.addInitScript(() => {
    sessionStorage.setItem("urmail.mailbox-token", "fixture-token");
    sessionStorage.setItem("urmail.mailbox-address", "reader@example.test");
    localStorage.setItem("urmail.webmail_version", "next");
  });

  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "tracker.test") return route.abort();
    const path = url.pathname;
    if (!path.startsWith("/api/")) return route.continue();

    let payload: unknown = {};
    if (path.startsWith("/api/v1/i18n/")) payload = catalogue;
    else if (path.endsWith("/branding"))
      payload = { brand: { name: "urMail Next", theme: {} } };
    else if (path.endsWith("/mailbox/status"))
      payload = { native: true, mail_host: "box.example.test" };
    else if (path.endsWith("/mailbox/settings")) {
      if (route.request().method() === "PUT") {
        const body = JSON.parse(route.request().postData() || "{}");
        savedSettings = { ...savedSettings, ...body };
        payload = {
          saved: true,
          version: ((savedSettings.version as number) || 1) + 1,
        };
      } else {
        payload = savedSettings;
      }
    } else if (path.endsWith("/mailbox/rules"))
      payload = { version: "v1", state: "active", rules: { rules: [] } };
    else if (path.endsWith("/mailbox/folders"))
      payload = {
        folders: [
          { name: "INBOX", name_enc: "INBOX", delimiter: "/", flags: [] },
        ],
      };
    else if (path.endsWith("/messages"))
      payload = {
        messages: [
          {
            uid: 301,
            subject: "Security Digest and Remote Image",
            from: [{ name: "Security Team", email: "sec@example.test" }],
            date: "2026-11-06T12:00:00Z",
            flags: ["\\Seen"],
            size: 4096,
          },
        ],
        total: 1,
      };
    else if (path.includes("/messages/301"))
      payload = {
        uid: 301,
        subject: "Security Digest and Remote Image",
        from: [{ name: "Security Team", email: "sec@example.test" }],
        date: "2026-11-06T12:00:00Z",
        flags: ["\\Seen"],
        size: 4096,
        html: "<p>Tracking image <img id='allowed-img' src='https://tracker.test/allowed.png'/><img id='proto-img' src='//tracker.test/proto.png'/><video id='poster-vid' poster='https://tracker.test/poster.jpg'></video><div id='bg-div' background='https://tracker.test/bg.jpg'></div><object id='data-obj' data='https://tracker.test/data.swf'></object><img src='https://tracker.test/pixel.gif' onerror='window.__xssRan=true'/><link rel='stylesheet' href='https://tracker.test/x.css'/><script>window.__scriptRan=true</script></p>",
        notes: ["remote_images_blocked"],
        authentication: {
          status: "pass",
          domain: "example.test",
          reason: "SPF: PASS, DKIM: PASS",
        },
        attachments: [
          {
            part_id: "att-1",
            filename: "audit.pdf",
            content_type: "application/pdf",
            size: 204800,
          },
        ],
      };

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(payload),
    });
  });
}

test.describe("Webmail Safe Reading & Image Neutralization", () => {
  test("neutralizes remote images by default, sandboxes iframe, blocks trackers and scripts", async ({
    page,
  }) => {
    const trackerRequests: string[] = [];
    await page.route(/tracker\.test/, async (route) => {
      trackerRequests.push(route.request().url());
      await route.abort();
    });

    await setupReadFixture(page);
    await page.goto("/workspace/mail");

    // Click message to read
    const row = page.getByTestId("mail-row-301");
    await row.click();

    // Verify sandboxed iframe attributes (P0 #2 regression assertion).
    // allow-same-origin (alone, never with allow-scripts) lets the parent
    // measure content height; the injected CSP keeps the doc script-inert.
    const frame = page.getByTestId("mail-html-frame");
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute("sandbox", "allow-same-origin");
    await expect(frame).toHaveAttribute("referrerPolicy", "no-referrer");

    // Allow any async style/image fetches to attempt network contact
    await page.waitForTimeout(300);

    // Assert zero tracking requests leaked
    expect(trackerRequests).toHaveLength(0);

    // Assert zero script / inline event execution
    const scriptsExecuted = await page.evaluate(() => {
      const w = window as unknown as {
        __scriptRan?: boolean;
        __xssRan?: boolean;
      };
      return Boolean(w.__scriptRan || w.__xssRan);
    });
    expect(scriptsExecuted).toBe(false);

    // Verify remote images banner
    await expect(page.getByTestId("remote-images-banner")).toBeVisible();
    await expect(page.getByTestId("show-images-button")).toBeVisible();

    // Verify security badge
    await expect(page.getByTestId("security-badge-button")).toBeVisible();

    // Verify attachment card
    await expect(page.getByTestId("attachment-card-att-1")).toBeVisible();
  });

  test("allows only absolute https:// <img> src on manual consent, stripping protocol-relative, remote poster, background, and data", async ({
    page,
  }) => {
    await setupReadFixture(page);
    await page.goto("/workspace/mail");

    const row = page.getByTestId("mail-row-301");
    await row.click();

    await expect(page.getByTestId("remote-images-banner")).toBeVisible();

    // Grant manual consent by clicking Show Images
    const showBtn = page.getByTestId("show-images-button");
    await showBtn.click();

    // Banner disappears
    await expect(page.getByTestId("remote-images-banner")).toBeHidden();

    // Inspect iframe srcDoc content
    const frame = page.getByTestId("mail-html-frame");
    const srcDoc = (await frame.getAttribute("srcDoc")) || "";

    // 1. Absolute https <img> src IS allowed
    expect(srcDoc).toContain('src="https://tracker.test/allowed.png"');

    // 2. Protocol-relative //... src is stripped
    expect(srcDoc).not.toContain("//tracker.test/proto.png");

    // 3. Remote poster on video is stripped
    expect(srcDoc).not.toContain("https://tracker.test/poster.jpg");

    // 4. Remote background on div is stripped
    expect(srcDoc).not.toContain("https://tracker.test/bg.jpg");

    // 5. Remote data on object is stripped
    expect(srcDoc).not.toContain("https://tracker.test/data.swf");
  });

  test("preserves manual consent for the open copy only when global remote images are disabled", async ({
    page,
  }) => {
    // Start with global setting enabled
    await setupReadFixture(page, {
      preferences: { allow_all_remote_images: true },
    });
    await page.goto("/workspace/mail");

    const row = page.getByTestId("mail-row-301");
    await row.click();

    // With global setting enabled, banner is initially hidden and only
    // absolute https img src survives in the sandboxed document.
    await expect(page.getByTestId("remote-images-banner")).toBeHidden();
    const frame = page.getByTestId("mail-html-frame");
    await expect(frame).toBeVisible();
    const allowedSrc = (await frame.getAttribute("srcDoc")) ?? "";
    expect(allowedSrc).toContain("https://tracker.test/allowed.png");
    expect(allowedSrc).not.toContain("//tracker.test/proto.png");

    // Open workspace privacy settings (settings drawer was removed).
    await page.goto("/workspace/settings?tab=privacy");
    await expect(page.getByTestId("remote-images-section")).toBeVisible();

    // Toggle global setting to OFF
    const toggle = page.getByTestId("switch-allow-remote-images");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");

    // Return to the message
    await page.goto("/workspace/mail");
    await page.getByTestId("mail-row-301").click();

    // Global is now disabled: the absolute remote URL leaves srcDoc and the
    // manual load bar is shown. Protocol-relative URLs stay stripped.
    await expect(page.getByTestId("remote-images-banner")).toBeVisible();
    await expect(page.getByTestId("show-images-button")).toBeVisible();
    await expect(frame).toBeVisible();
    await expect
      .poll(async () => (await frame.getAttribute("srcDoc")) ?? "")
      .not.toContain("https://tracker.test/allowed.png");
    const blockedSrc = (await frame.getAttribute("srcDoc")) ?? "";
    expect(blockedSrc).not.toContain("//tracker.test/proto.png");

    // Now grant manual per-message consent
    await page.getByTestId("show-images-button").click();
    await expect(page.getByTestId("remote-images-banner")).toBeHidden();

    // The global policy may refresh in an open reading pane. This must not revoke
    // a separate explicit grant for the currently displayed copy.
    const settingsReload = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/mailbox/settings") &&
        response.request().method() === "GET",
    );
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("urmail.webmail.remote-images-preference-changed", {
          detail: { allowAll: false },
        }),
      ),
    );
    await settingsReload;
    await expect(page.getByTestId("remote-images-banner")).toBeHidden();
    await expect
      .poll(() => frame.getAttribute("srcDoc"))
      .toContain("https://tracker.test/allowed.png");
    // A newly mounted reading session must request consent again.
    await page.goto("/workspace/settings?tab=privacy");
    await expect(page.getByTestId("remote-images-section")).toBeVisible();
    await page.goto("/workspace/mail");
    await page.getByTestId("mail-row-301").click();

    await expect(page.getByTestId("remote-images-banner")).toBeVisible();
    await expect
      .poll(() => frame.getAttribute("srcDoc"))
      .not.toContain("https://tracker.test/allowed.png");
  });
});

test("reading view uses available pane width and caps the reading column on wide screens", async ({
  page,
}) => {
  await setupReadFixture(page);
  await page.goto("/workspace/mail");
  await page.getByTestId("mail-row-301").click();
  await expect(page.getByTestId("mail-html-frame")).toBeVisible();

  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const pane = page.getByTestId("webmail-reading-pane");
    const card = page.getByTestId("reading-message-card");
    const body = page.getByTestId("mail-body-container");
    const frame = page.getByTestId("mail-html-frame");
    const [paneRect, cardRect, bodyRect, frameRect] = await Promise.all(
      [pane, card, body, frame].map((node) => node.boundingBox()),
    );
    const gapLeft = bodyRect!.x - paneRect!.x;
    const gapRight =
      paneRect!.x + paneRect!.width - bodyRect!.x - bodyRect!.width;
    expect(Math.abs(gapLeft - gapRight)).toBeLessThan(2);
    // The HTML body bucket adds 12px padding on each side.
    expect(bodyRect!.width - frameRect!.width).toBeCloseTo(24, 0);
    if (width === 1280) {
      expect(gapLeft).toBeGreaterThan(0);
      expect(gapLeft).toBeLessThan(60);
      expect(gapRight).toBeLessThan(60);
    } else {
      // The editorial column caps at 820px, including two 28px gutters.
      expect(paneRect!.width).toBeGreaterThan(820);
      expect(cardRect!.width).toBeCloseTo(820 - 56, 0);
    }
  }
});

test("dark-themed HTML mail keeps background and text colors after sanitization", async ({
  page,
}) => {
  await setupReadFixture(page);
  // Prod Infura dark mail shape: white text over a dark canvas. The sanitizer
  // must keep the color pair (plus table bgcolor) or it collapses into
  // white-on-white.
  await page.goto("/workspace/mail");
  const result = await page.evaluate(async () => {
    const modulePath = "/src/features/mailbox/sanitize-html-mail.ts";
    const { sanitizeHtmlMail } = await import(/* @vite-ignore */ modulePath);
    const html =
      '<body style="background-color:#0b0b0f;color:#ffffff"><div style="background-color:#1a1a22;color:#f5f5f5">Weekly usage</div><table><td bgcolor="#101018" style="color:#e5e5e5">Cell copy</td></table></body>';
    return sanitizeHtmlMail(html);
  });
  expect(result).toMatch(/background-color:\s*#0b0b0f/i);
  expect(result).toMatch(/color:\s*#ffffff/i);
  expect(result).toContain('bgcolor="#101018"');
  expect(result).toContain("Weekly usage");
});

test("tall dark MJML mail renders without clipping — frame height tracks content", async ({
  page,
}) => {
  await setupReadFixture(page);
  // Prod Infura shape: dark canvas painted via the background shorthand,
  // white text, many stacked sections. Tall enough to overflow 420px.
  const sections = Array.from(
    { length: 24 },
    (_, i) =>
      `<div style="background:#121212;color:#ffffff;padding:24px 32px"><h2 style="color:#ffffff">Section ${i + 1}</h2><p style="color:#e5e5e5;margin:0 0 16px">Quarterly usage digest paragraph with enough copy to occupy real vertical space in the reading pane.</p></div>`,
  ).join("");
  const longDarkHtml = `<body style="background:#121212;color:#ffffff"><div style="background:#121212;color:#ffffff">${sections}<div id="upgrade-block" style="padding:32px"><a href="https://example.test/upgrade" style="color:#f59e0b">Upgrade plan</a></div></div></body>`;

  await page.route("**/api/v1/mailbox/**/messages/301*", async (route) => {
    const payload = {
      uid: 301,
      subject: "Infura quarterly digest",
      from: [{ name: "Infura", email: "no-reply@example.test" }],
      date: "2026-11-08T10:00:00Z",
      flags: ["\\Seen"],
      size: 40960,
      html: longDarkHtml,
      notes: [],
      authentication: {
        status: "pass",
        domain: "example.test",
        reason: "DKIM",
      },
      attachments: [],
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(payload),
    });
  });

  await page.goto("/workspace/mail");
  await page.getByTestId("mail-row-301").click();
  const frame = page.getByTestId("mail-html-frame");
  await expect(frame).toBeVisible();
  // Wait for the load-driven measurement to settle.
  await page.waitForFunction(
    () => {
      const el = document.querySelector<HTMLElement>(
        "[data-testid=mail-html-frame]",
      );
      return el != null && parseInt(el.style.height || "0", 10) > 420;
    },
    undefined,
    { timeout: 5000 },
  );

  const metrics = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>(
      "[data-testid=mail-html-frame]",
    )!;
    const doc = (el as HTMLIFrameElement).contentDocument!;
    const tail = doc.querySelector("#upgrade-block")!.getBoundingClientRect();
    return {
      frameHeight: parseInt(el.style.height, 10),
      contentHeight: Math.max(
        doc.body.scrollHeight,
        doc.documentElement.scrollHeight,
      ),
      tailBottomInFrame: tail.bottom,
      frameViewportHeight: (el as HTMLIFrameElement).clientHeight,
      sandbox: el.getAttribute("sandbox"),
    };
  });
  expect(metrics.sandbox).toBe("allow-same-origin");
  // No clipping: the styled height covers the whole content.
  expect(metrics.frameHeight).toBeGreaterThanOrEqual(metrics.contentHeight);
  // The last block (Upgrade) sits fully inside the visible frame viewport.
  expect(metrics.tailBottomInFrame).toBeLessThanOrEqual(
    metrics.frameViewportHeight + 1,
  );
  // Sanity: content actually exceeds the old fixed height, so this test
  // exercises the defect scenario.
  expect(metrics.contentHeight).toBeGreaterThan(420);
});
