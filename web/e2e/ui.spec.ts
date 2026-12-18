import { test, expect } from "@playwright/test";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const email = process.env.URMAIL_E2E_EMAIL || "admin@urmail.test";
const password = process.env.URMAIL_E2E_PASSWORD;

test.setTimeout(60_000);

test("console restores the same session after a temporary failure", async ({
  page,
}) => {
  test.skip(
    process.env.URMAIL_E2E_NATIVE_FIXTURE !== "1",
    "Local fixture only",
  );
  const catalogue = JSON.parse(
    await readFile(
      resolve(process.cwd(), "../internal/i18n/locales/en.json"),
      "utf8",
    ),
  );
  await page.goto("/login");
  await page.evaluate(() => localStorage.setItem("urmail.locale", "en"));
  await page.context().addCookies([
    {
      name: "urmail_admin_sid",
      value: "local-fixture",
      httpOnly: true,
      url: new URL("/", page.url()).href,
    },
  ]);
  let unavailable = true;
  await page.route("**/api/v1/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.includes("/i18n/")) return route.fulfill({ json: catalogue });
    if (pathname.endsWith("/auth/me")) {
      const headers = await route.request().allHeaders();
      expect(headers.cookie).toContain("urmail_admin_sid=local-fixture");
      expect(headers.authorization).toBeUndefined();
      return unavailable
        ? route.fulfill({ status: 503, json: { error: { code: "DB_ERROR" } } })
        : route.fulfill({
            json: {
              user: {
                id: 1,
                display_name: "Demo",
                email: "demo@example.test",
                locale: "en",
              },
              is_admin: false,
              tenants: [],
              current_tenant_id: null,
            },
          });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto("/console");
  await expect(page.getByRole("alert")).toHaveText(catalogue["error.DB_ERROR"]);
  await expect(page).toHaveURL(/\/console$/);
  unavailable = false;
  await page.getByRole("button", { name: catalogue["action.retry"] }).click();
  await expect(
    page.getByRole("heading", {
      name: catalogue["page.dashboard.title"],
      exact: true,
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/console$/);
});

test("login and navigate the management pages", async ({ page }) => {
  test.skip(!password, "set URMAIL_E2E_PASSWORD to run the browser e2e suite");
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  // The management stack has no IMAP service. Request the console directly
  // so the default workspace cannot race navigation with an inbox fetch.
  await page.goto("/login?next=/console");
  const emailInput = page.locator('input[type="email"]').first();
  const passwordInput = page.locator('input[type="password"]').first();
  await emailInput.waitFor();
  await passwordInput.waitFor();
  const fixtureKey = process.env.URMAIL_E2E_BRAND174_MFA_KEY;
  await emailInput.fill(fixtureKey ? "admin@brand174.test" : email);
  await passwordInput.fill(fixtureKey ? "b174-synthetic-password" : password);
  await page.locator('button[type="submit"]').click();
  if (fixtureKey) {
    await expect(page.locator("#mfa_code")).toBeVisible();
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
    const digest = createHmac("sha1", Buffer.from(fixtureKey, "hex"))
      .update(counter)
      .digest();
    const offset = digest[digest.length - 1] & 15;
    const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
    await page.locator("#mfa_code").fill(String(code).padStart(6, "0"));
    await page.locator('button[type="submit"]').click();
  }
  await page.waitForURL((url) => url.pathname === "/console", {
    timeout: 20_000,
  });
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();

  let section = "/console";
  const failures: string[] = [];
  page.on("response", (response) => {
    if (response.status() < 500) return;
    const path = new URL(response.url()).pathname;
    const area = path.match(
      /^\/api\/v1\/(auth|audit|domains|mailboxes|system|plugins|platform|backups|i18n|dashboard|notifications|tenants)(?:\/|$)/,
    );
    failures.push(`${section} ${area?.[1] ?? "other"} ${response.status()}`);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  for (const path of [
    "/console/audit",
    "/console/domains",
    "/console/mailboxes",
  ]) {
    section = path;
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  }

  section = "/console/system";
  await page.goto("/console/system");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();

  expect(errors, JSON.stringify(failures)).toEqual([]);
});
