import { expect, test } from "@playwright/test";

test("the banner shows, its film loads and Order now goes to the menu", async ({ page }) => {
  await page.goto("/");
  const banner = page.getByTestId("home-banner");
  await expect(banner).toBeVisible();
  await expect(banner.getByTestId("home-banner-film")).toHaveAttribute("src", "/home-banner-v1.mp4");
  const film = await page.request.get("/home-banner-v1.mp4");
  expect(film.status()).toBe(200);
  expect(film.headers()["content-type"]).toContain("video/mp4");

  // No button while the shop has paused online orders.
  if ((await page.getByTestId("paused-banner").count()) === 0) {
    const order = banner.getByRole("link", { name: "Order now" });
    const target = (await order.getAttribute("href")) ?? "";
    expect(target).toMatch(/^#.+/);
    await order.click();
    await expect(page.locator(target)).toBeInViewport();
  }
});

test("visitors who ask for less movement get the still picture only", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/", { waitUntil: "load" });
  await expect(page.getByTestId("home-banner").locator("img")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("home-banner-film")).toHaveCount(0);
});

test("the film starts by itself and can be paused and played again", async ({ page, browserName }) => {
  // The test copy of Safari refuses every film that starts by itself, even on a bare page.
  test.skip(browserName === "webkit", "this test browser never lets a film start by itself");
  await page.goto("/");
  const film = page.getByTestId("home-banner-film");
  await expect(film).toBeAttached();
  const canPlay = await film.evaluate((v: HTMLVideoElement) => v.canPlayType('video/mp4; codecs="avc1.640028"') !== "");
  // Some test browsers on Linux have no H.264 player. Real phones and computers do.
  test.skip(!canPlay, "no H.264 in this test browser");
  await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Pause banner" }).click();
  expect(await film.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await page.getByRole("button", { name: "Play banner" }).click();
  await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
});
