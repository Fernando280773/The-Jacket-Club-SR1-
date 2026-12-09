import { afterEach, describe, expect, it } from "vitest";
import { clientIpFromHeaders, resetRateLimits, takeRateLimit } from "./rate-limit";

afterEach(() => resetRateLimits());

describe("takeRateLimit", () => {
  it("allows up to the limit and blocks the next request in the same window", () => {
    const opts = { limit: 3, windowMs: 60_000, now: 1_000 };
    expect(takeRateLimit("checkout", "1.2.3.4", opts)).toBe(true);
    expect(takeRateLimit("checkout", "1.2.3.4", { ...opts, now: 2_000 })).toBe(true);
    expect(takeRateLimit("checkout", "1.2.3.4", { ...opts, now: 3_000 })).toBe(true);
    expect(takeRateLimit("checkout", "1.2.3.4", { ...opts, now: 4_000 })).toBe(false);
  });

  it("allows again once the sliding window moves past old timestamps", () => {
    expect(takeRateLimit("booking", "5.6.7.8", { limit: 2, windowMs: 10_000, now: 1_000 })).toBe(true);
    expect(takeRateLimit("booking", "5.6.7.8", { limit: 2, windowMs: 10_000, now: 5_000 })).toBe(true);
    expect(takeRateLimit("booking", "5.6.7.8", { limit: 2, windowMs: 10_000, now: 9_000 })).toBe(false);
    // At t=11_000 the first hit (1_000) has expired.
    expect(takeRateLimit("booking", "5.6.7.8", { limit: 2, windowMs: 10_000, now: 11_000 })).toBe(true);
  });

  it("isolates limits across IPs and buckets", () => {
    const opts = { limit: 1, windowMs: 60_000, now: 1_000 };
    expect(takeRateLimit("mapbox", "1.1.1.1", opts)).toBe(true);
    expect(takeRateLimit("mapbox", "1.1.1.1", opts)).toBe(false);
    expect(takeRateLimit("mapbox", "2.2.2.2", opts)).toBe(true);
    expect(takeRateLimit("checkout", "1.1.1.1", opts)).toBe(true);
  });
});

describe("clientIpFromHeaders", () => {
  it("prefers x-real-ip, then first x-forwarded-for hop, then unknown", () => {
    expect(clientIpFromHeaders(new Headers({ "x-real-ip": "9.8.7.6", "x-forwarded-for": "1.1.1.1, 2.2.2.2" }))).toBe("9.8.7.6");
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": " 1.1.1.1 , 2.2.2.2 " }))).toBe("1.1.1.1");
    expect(clientIpFromHeaders(new Headers())).toBe("unknown");
  });
});
