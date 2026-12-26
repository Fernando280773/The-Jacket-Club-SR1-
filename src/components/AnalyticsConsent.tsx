"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { isAnalyticsPath, parseConsent, type Consent } from "@/lib/analytics";
import { analyticsOn, clearAnalyticsStorage, readChoice, saveChoice, SETTINGS_EVENT, subscribeToChoice, track } from "@/lib/analytics-client";

const ON_SERVER = "server";

/** Asks before counting visits, then counts page views. Sits at the top of the page so it never covers the basket bar. */
export function AnalyticsConsent() {
  return analyticsOn ? <Banner /> : null;
}

function Banner() {
  const path = usePathname() ?? "/";
  const stored = useSyncExternalStore(subscribeToChoice, readChoice, () => ON_SERVER);
  const choice = parseConsent(stored);
  const [reopened, setReopened] = useState(false);

  useEffect(() => {
    const reopen = () => {
      setReopened(true);
      window.scrollTo({ top: 0 });
    };
    window.addEventListener(SETTINGS_EVENT, reopen);
    return () => window.removeEventListener(SETTINGS_EVENT, reopen);
  }, []);

  useEffect(() => {
    if (choice === "accept") track("$pageview");
    if (choice === "reject") clearAnalyticsStorage();
  }, [choice, path]);

  if (stored === ON_SERVER || !isAnalyticsPath(path) || (choice !== null && !reopened)) return null;

  const decide = (next: Consent) => {
    setReopened(false);
    saveChoice(next);
  };
  const button = "min-h-11 flex-1 rounded-2xl border-2 border-club-green bg-club-paper px-4 py-2 font-bold text-club-green";
  return (
    <section aria-label="Cookie choice" data-testid="cookie-choice" className="bg-club-cream px-4 py-3 text-sm text-club-ink">
      <div className="mx-auto flex max-w-xl flex-col gap-3">
        <p>
          Can we count visits with PostHog to see what works on our site? It&apos;s optional, and we never send your name or contact details.{" "}
          <Link href="/cookies" className="font-bold text-club-green underline">
            More about cookies
          </Link>
        </p>
        <div className="flex gap-3">
          <button type="button" data-testid="cookies-reject" className={button} onClick={() => decide("reject")}>
            Reject
          </button>
          <button type="button" data-testid="cookies-accept" className={button} onClick={() => decide("accept")}>
            Accept
          </button>
        </div>
      </div>
    </section>
  );
}

/** Footer button to change the choice later. */
export function CookieSettingsButton() {
  const path = usePathname() ?? "/";
  if (!analyticsOn || !isAnalyticsPath(path)) return null;
  return (
    <button type="button" data-testid="cookie-settings" className="font-bold text-club-green underline" onClick={() => window.dispatchEvent(new Event(SETTINGS_EVENT))}>
      Cookie settings
    </button>
  );
}
