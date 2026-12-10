import "server-only";
import { headers } from "next/headers";

type RateLimitOptions = {
  /** Maximum requests allowed inside the sliding window. */
  limit: number;
  /** Sliding window length in milliseconds. */
  windowMs: number;
  /** Override current timestamp (for unit tests). */
  now?: number;
};

const buckets = new Map<string, number[]>();
const MAX_KEYS = 2_000;
let warnedNoIp = false;

/** Extracts the client IP set by nginx (x-real-ip or first x-forwarded-for hop). */
export function clientIpFromHeaders(h: Pick<Headers, "get">): string {
  const real = h.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 64);
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded.slice(0, 64);
  return "unknown";
}

function prune(now: number, maxAgeMs: number) {
  for (const [k, times] of buckets) {
    const fresh = times.filter((t) => now - t < maxAgeMs);
    if (fresh.length === 0) buckets.delete(k);
    else buckets.set(k, fresh);
  }
}

/**
 * In-memory sliding-window rate limiter (fits single-VPS Next.js hosting with zero external infra).
 * Returns true if the request is allowed, or false if the caller has exceeded the limit.
 */
export function takeRateLimit(bucket: string, key: string, opts: RateLimitOptions): boolean {
  const now = opts.now ?? Date.now();
  const id = `${bucket}:${key}`;
  const existing = buckets.get(id) ?? [];
  const recent = existing.filter((t) => now - t < opts.windowMs);

  if (recent.length >= opts.limit) {
    buckets.set(id, recent);
    return false;
  }

  recent.push(now);
  buckets.set(id, recent);

  if (buckets.size > MAX_KEYS) prune(now, Math.max(opts.windowMs, 10 * 60_000));
  return true;
}

/** Convenience helper for Next.js Server Actions: rate-limits by caller IP from request headers. */
export async function allowServerAction(bucket: string, opts: Omit<RateLimitOptions, "now">): Promise<boolean> {
  let ip = "unknown";
  try {
    ip = clientIpFromHeaders(await headers());
  } catch {
    // Outside a request context (e.g. direct unit test call): allow.
    return true;
  }
  // No address from nginx: counting every visitor as one caller would lock real customers out,
  // so let the request through and say so in the server log.
  if (ip === "unknown") {
    if (!warnedNoIp) {
      warnedNoIp = true;
      console.warn("Rate limit skipped: no x-real-ip or x-forwarded-for header. Check the nginx proxy settings.");
    }
    return true;
  }
  return takeRateLimit(bucket, ip, opts);
}

/** Clears all rate-limit buckets (for unit tests). */
export function resetRateLimits() {
  buckets.clear();
}
