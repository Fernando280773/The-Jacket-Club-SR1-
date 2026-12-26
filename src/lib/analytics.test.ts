import { describe, expect, it } from "vitest";
import { analyticsKey, cleanEvent, isAnalyticsPath, parseConsent, serialiseConsent } from "./analytics";

const HOST = "www.thejacketclubsr1.com";
const SITE = `https://${HOST}`;

describe("analytics", () => {
  it("is on for the live site only, and a setting can change or stop it", () => {
    for (const env of [undefined, "", "preview"]) expect(analyticsKey(undefined, env)).toBeNull();
    expect(analyticsKey(undefined, "production")).toMatch(/^phc_/);
    expect(analyticsKey("", "production")).toMatch(/^phc_/);
    expect(analyticsKey("off", "production")).toBeNull();
    // A private personal key must never reach the browser.
    expect(analyticsKey("phx_abcdefghijklmnopqrstuvwxyz", "production")).toBeNull();
    expect(analyticsKey(" phc_abcdefghijklmnopqrstuvwxyz ", undefined)).toBe("phc_abcdefghijklmnopqrstuvwxyz");
  });

  it("covers customer pages, never staff, account or private-link pages", () => {
    for (const p of ["/", "/basket", "/checkout", "/order/confirmed?session_id=cs_1", "/book/", "/book/confirmed", "/cookies"]) expect(isAnalyticsPath(p), p).toBe(true);
    for (const p of ["/admin", "/kitchen", "/driver", "/account", "/order/0123456789abcdef", "/booking/abc", "/t/abc", "/api/print/sample"]) expect(isAnalyticsPath(p), p).toBe(false);
  });

  it("removes payment references and private tokens from every address", () => {
    const sent = cleanEvent(
      {
        event: "$pageview",
        properties: {
          $current_url: `${SITE}/order/confirmed?session_id=cs_live_secret`,
          $referrer: `${SITE}/order/secret-token`,
          $prev_pageview_pathname: "/booking/secret-token",
          $session_entry_referrer: "https://checkout.stripe.com/c/pay/cs_live_secret",
          quantity: 2,
        },
        $set_once: { $initial_current_url: `${SITE}/t/secret-token#x` },
      },
      HOST,
    );
    expect(JSON.stringify(sent)).not.toContain("secret");
    expect(sent?.properties).toEqual({
      $current_url: `${SITE}/order/confirmed`,
      $referrer: `${SITE}/private`,
      $prev_pageview_pathname: "/private",
      $session_entry_referrer: "https://checkout.stripe.com/",
      quantity: 2,
    });
  });

  it("drops any event that isn't on the list", () => {
    expect(cleanEvent({ event: "$autocapture" }, HOST)).toBeNull();
    expect(cleanEvent(null, HOST)).toBeNull();
    expect(cleanEvent({ event: "add_to_basket" }, HOST)).toEqual({ event: "add_to_basket" });
  });

  it("remembers a choice and treats anything unreadable as not asked yet", () => {
    const now = new Date("2026-12-26T12:00:00Z");
    expect(parseConsent(serialiseConsent("accept", now))).toBe("accept");
    expect(parseConsent(serialiseConsent("reject", now))).toBe("reject");
    for (const bad of [null, "", "nope", "null", '{"v":0,"choice":"accept"}', '{"v":1,"choice":"maybe"}']) expect(parseConsent(bad)).toBeNull();
  });
});
