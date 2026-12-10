/**
 * The public address of this site (for Stripe redirects, email links, and QR labels).
 * Prefers the canonical APP_ORIGIN env var set on the VPS so untrusted Host headers can never
 * poison redirects or email links; falls back to forwarded headers only in local dev / CI.
 */
function canonicalOrigin(): string | null {
  const raw = process.env.APP_ORIGIN?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.origin;
  } catch {
    // Ignore malformed APP_ORIGIN and fall back to headers.
  }
  return null;
}

/** Public origin from a Next.js Headers object (Server Actions & Server Components). */
export function siteOriginFromHeaders(h: Pick<Headers, "get">, fallback?: string): string {
  const canonical = canonicalOrigin();
  if (canonical) return canonical;
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host) return fallback ? new URL(fallback).origin : "https://localhost:3000";
  return `${h.get("x-forwarded-proto") ?? "https"}://${host}`;
}

/** Public origin from a Request (Route Handlers). */
export function siteOrigin(req: Request): string {
  return siteOriginFromHeaders(req.headers, req.url);
}
