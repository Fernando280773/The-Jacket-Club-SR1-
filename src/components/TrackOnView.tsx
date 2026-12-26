"use client";

import { useEffect } from "react";
import type { AnalyticsEvent } from "@/lib/analytics";
import { track } from "@/lib/analytics-client";

/** Counts an event when a server-made page is shown (if the visitor accepted). */
export function TrackOnView({ event }: { event: AnalyticsEvent }) {
  useEffect(() => track(event), [event]);
  return null;
}
