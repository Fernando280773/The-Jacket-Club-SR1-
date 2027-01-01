import { describe, expect, it } from "vitest";
import { showHomeBanner } from "./banner";

describe("showHomeBanner", () => {
  it("stays hidden on the live site until it is switched on", () => {
    expect(showHomeBanner({ VERCEL_ENV: "production" })).toBe(false);
    expect(showHomeBanner({ VERCEL_ENV: "production", HOME_BANNER: "on" })).toBe(true);
  });

  it("shows on draft unless it is switched off", () => {
    expect(showHomeBanner({ VERCEL_ENV: "preview" })).toBe(true);
    expect(showHomeBanner({ VERCEL_ENV: "preview", HOME_BANNER: "off" })).toBe(false);
  });
});
