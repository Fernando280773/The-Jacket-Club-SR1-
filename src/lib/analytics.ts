/**
 * Visitor analytics (PostHog, EU region): which pages may be counted, what may be sent, and the visitor's choice.
 *
 * Rules:
 * - Nothing loads and nothing is sent until the visitor presses Accept (UK PECR / UK GDPR).
 * - Customer pages only: never staff screens, accounts, or pages whose address holds a private token.
 * - Only the events listed here are sent, and never a name, phone number, email, address or order number.
 * - On for the live site only. NEXT_PUBLIC_POSTHOG_KEY=off (needs a rebuild) turns it off, with the cookie question.
 *
 * Pure module: used by the browser code and the tests.
 */
export const POSTHOG_HOST = "https://eu.i.posthog.com";

// The live PostHog project key. A public value: it only lets a browser send events, like the Sentry DSN.
const LIVE_KEY = "phc_CKUwHoGRfS6md4vqFRWz6f7uewwJ3ctahANR7K4845rY";

/** The project key to use, or null for off. A setting wins over the live key; anything that isn't a project key means off. */
export function analyticsKey(setting: string | undefined, env: string | undefined): string | null {
  const key = (setting ?? "").trim() || (env === "production" ? LIVE_KEY : "");
  return /^phc_[A-Za-z0-9]{20,80}$/.test(key) ? key : null;
}

const PAGES = new Set(["/", "/basket", "/checkout", "/order/confirmed", "/book", "/book/confirmed", "/terms", "/refunds", "/privacy", "/cookies", "/allergens"]);

const tidy = (path: string) => (path.split(/[?#]/)[0] ?? "").replace(/\/+$/, "") || "/";

export function isAnalyticsPath(path: string): boolean {
  return PAGES.has(tidy(path));
}

export const ANALYTICS_EVENTS = ["$pageview", "add_to_basket", "order_completed", "booking_completed"] as const;
export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];

/** Addresses lose everything after "?", and private pages (order, booking and table links) lose their token. */
function cleanValue(value: unknown, host: string): unknown {
  if (Array.isArray(value)) return value.map((v) => cleanValue(v, host));
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanValue(v, host)]));
  }
  if (typeof value !== "string") return value;
  const safePath = (path: string) => (isAnalyticsPath(path) ? tidy(path) : "/private");
  if (value.startsWith("/")) return safePath(value);
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const url = new URL(value);
    return url.host === host ? url.origin + safePath(url.pathname) : `${url.origin}/`;
  } catch {
    return "";
  }
}

/** Last stop before anything leaves the browser: drops events we didn't list and cleans every address. */
export function cleanEvent<T extends { event: string }>(event: T | null, host: string): T | null {
  if (!event || !(ANALYTICS_EVENTS as readonly string[]).includes(event.event)) return null;
  return cleanValue(event, host) as T;
}

export const CONSENT_KEY = "jc-analytics-choice";
/** Raise this when the tool or what it receives changes, so visitors are asked again. */
const CONSENT_VERSION = 1;
export type Consent = "accept" | "reject";

export const serialiseConsent = (choice: Consent, now: Date) => JSON.stringify({ v: CONSENT_VERSION, choice, at: now.toISOString() });

export function parseConsent(raw: string | null | undefined): Consent | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as { v?: unknown; choice?: unknown } | null;
    if (data?.v !== CONSENT_VERSION) return null;
    return data.choice === "accept" || data.choice === "reject" ? data.choice : null;
  } catch {
    return null;
  }
}
