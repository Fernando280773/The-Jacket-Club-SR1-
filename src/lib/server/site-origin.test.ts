import { afterEach, describe, expect, it, vi } from "vitest";
import { siteOrigin, siteOriginFromHeaders } from "./site-origin";

afterEach(() => vi.unstubAllEnvs());

describe("siteOrigin", () => {
  it("prefers canonical APP_ORIGIN even if proxy headers are spoofed", () => {
    vi.stubEnv("APP_ORIGIN", "https://thejacketclubsr1.com/");
    const req = new Request("http://localhost:3011/api/stripe/webhook", {
      headers: { "x-forwarded-host": "evil.example", "x-forwarded-proto": "https", host: "evil.example" },
    });
    expect(siteOrigin(req)).toBe("https://thejacketclubsr1.com");
    expect(siteOriginFromHeaders(req.headers)).toBe("https://thejacketclubsr1.com");
  });

  it("uses the public address from the proxy when APP_ORIGIN is unset", () => {
    vi.stubEnv("APP_ORIGIN", "");
    const req = new Request("https://localhost:3011/api/stripe/webhook", {
      headers: { "x-forwarded-host": "www.thejacketclubsr1.com", "x-forwarded-proto": "https", host: "127.0.0.1:3011" },
    });
    expect(siteOrigin(req)).toBe("https://www.thejacketclubsr1.com");
  });

  it("falls back to the host header and https", () => {
    vi.stubEnv("APP_ORIGIN", "");
    const req = new Request("http://localhost:3011/x", { headers: { host: "www.thejacketclubsr1.com" } });
    expect(siteOrigin(req)).toBe("https://www.thejacketclubsr1.com");
  });

  it("falls back to the request address when there are no headers", () => {
    vi.stubEnv("APP_ORIGIN", "");
    expect(siteOrigin(new Request("https://example.test/x"))).toBe("https://example.test");
  });

  it("ignores a malformed APP_ORIGIN", () => {
    vi.stubEnv("APP_ORIGIN", "not-a-url");
    const req = new Request("http://localhost:3011/x", { headers: { host: "www.thejacketclubsr1.com" } });
    expect(siteOrigin(req)).toBe("https://www.thejacketclubsr1.com");
  });
});
