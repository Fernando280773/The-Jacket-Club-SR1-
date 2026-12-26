"use client";

import type { PostHog } from "posthog-js/dist/module.slim.no-external";
import { analyticsKey, cleanEvent, CONSENT_KEY, isAnalyticsPath, parseConsent, POSTHOG_HOST, serialiseConsent, type AnalyticsEvent, type Consent } from "./analytics";

const KEY = analyticsKey(process.env.NEXT_PUBLIC_POSTHOG_KEY, process.env.NEXT_PUBLIC_VERCEL_ENV);
export const analyticsOn = KEY !== null;

const CHANGED = "jc:analytics-choice";
export const SETTINGS_EVENT = "jc:cookie-settings";

let thisVisit: string | null = null; // used when the browser refuses storage (private mode)
let client: Promise<PostHog | null> | null = null;

export function readChoice(): string | null {
  try {
    return window.localStorage.getItem(CONSENT_KEY) ?? thisVisit;
  } catch {
    return thisVisit;
  }
}

export function subscribeToChoice(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

export function saveChoice(choice: Consent) {
  thisVisit = serialiseConsent(choice, new Date());
  try {
    window.localStorage.setItem(CONSENT_KEY, thisVisit);
  } catch {
    // Private mode: the choice lasts until the page is closed.
  }
  window.dispatchEvent(new Event(CHANGED));
  // PostHog can't be unloaded, so a fresh page starts without it.
  if (choice === "reject" && client) window.location.reload();
}

/** Removes what PostHog stored on this device. */
export function clearAnalyticsStorage() {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      const store = window[name];
      for (const key of Object.keys(store)) if (key.startsWith("ph_") || key.startsWith("__ph")) store.removeItem(key);
    } catch {
      // Storage is blocked, so there is nothing to clear.
    }
  }
}

function load(key: string): Promise<PostHog | null> {
  client ??= import("posthog-js/dist/module.slim.no-external")
    .then(({ posthog }) => {
      posthog.init(key, {
        api_host: POSTHOG_HOST,
        persistence: "localStorage",
        person_profiles: "never",
        // Only the events we name are sent: no click tracking, no screen recordings, no extra scripts.
        autocapture: false,
        rageclick: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_performance: false,
        capture_dead_clicks: false,
        capture_heatmaps: false,
        capture_exceptions: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_external_dependency_loading: true,
        advanced_disable_flags: true,
        before_send: (event) => cleanEvent(event, window.location.host),
      });
      return posthog as PostHog;
    })
    .catch(() => null); // Blocked or offline: ordering must never notice.
  return client;
}

/** Counts something, if the visitor accepted and this is a customer page. Never pass personal details. */
export function track(event: AnalyticsEvent, properties?: { item?: string; quantity?: number }) {
  if (!KEY || typeof window === "undefined") return;
  if (parseConsent(readChoice()) !== "accept" || !isAnalyticsPath(window.location.pathname)) return;
  const at = { $current_url: window.location.href, $pathname: window.location.pathname };
  const timestamp = new Date();
  void load(KEY).then((posthog) => posthog?.capture(event, { ...at, ...properties }, { timestamp }));
}
