import { gunzipSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";

// Runs only when the site was built with a (made-up) PostHog key, as in the GitHub checks. Nothing reaches PostHog.
test.skip(!process.env.NEXT_PUBLIC_POSTHOG_KEY, "built without an analytics key");

async function watch(page: Page) {
  const sent: string[] = [];
  // PostHog ignores automated browsers; look like a normal one.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
    // Headless Chrome also names itself here, whatever the user agent says.
    if ("userAgentData" in Navigator.prototype) Object.defineProperty(Navigator.prototype, "userAgentData", { get: () => undefined });
  });
  await page.route(/posthog\.com/, async (route) => {
    const body = route.request().postDataBuffer();
    if (body) sent.push(body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body).toString() : body.toString());
    else sent.push(route.request().url());
    await route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: '{"status":1}' });
  });
  return sent;
}
const stored = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ph_")));

test("nothing is stored or sent before a choice, or after Reject", async ({ page }) => {
  const sent = await watch(page);
  await page.goto("/terms");
  await expect(page.getByTestId("cookie-choice")).toBeVisible();
  await page.getByTestId("cookies-reject").click();
  await expect(page.getByTestId("cookie-choice")).toHaveCount(0);
  await page.goto("/privacy");
  await expect(page.getByTestId("site-footer")).toBeVisible();
  await expect(page.getByTestId("cookie-choice")).toHaveCount(0);
  await page.waitForTimeout(4000);
  expect(sent).toEqual([]);
  expect(await stored(page)).toEqual([]);
});

test("Accept counts the page without its private parts, and the choice can be withdrawn", async ({ page }) => {
  const sent = await watch(page);
  await page.goto("/order/confirmed?ref=secret-reference");
  await page.getByTestId("cookies-accept").click();
  await expect.poll(() => sent.join(), { timeout: 15_000 }).toContain("$pageview");
  expect(sent.join()).toContain("/order/confirmed");
  expect(sent.join()).not.toContain("secret-reference");

  await page.getByTestId("cookie-settings").click();
  await page.getByTestId("cookies-reject").click();
  await expect(page.getByTestId("cookie-choice")).toHaveCount(0);
  await expect.poll(() => stored(page).catch(() => ["reloading"])).toEqual([]);
});

test("staff and private-link pages never ask or load analytics, even after Accept", async ({ page }) => {
  const sent = await watch(page);
  await page.goto("/terms");
  await page.getByTestId("cookies-accept").click();
  await expect.poll(() => sent.length, { timeout: 15_000 }).toBeGreaterThan(0);
  await page.goto("/admin");
  await page.waitForTimeout(500);
  sent.length = 0;
  for (const path of ["/admin", "/account", "/order/0123456789abcdef0123456789abcdef"]) {
    await page.goto(path);
    await expect(page.getByTestId("cookie-choice")).toHaveCount(0);
  }
  await page.waitForTimeout(4000);
  expect(sent).toEqual([]);
});
