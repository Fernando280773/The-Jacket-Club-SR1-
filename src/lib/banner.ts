/**
 * The moving banner at the top of the menu page (Step 31).
 * Shown on draft and in tests. Hidden on the live site until HOME_BANNER=on is set there.
 * HOME_BANNER=off hides it anywhere.
 */
export function showHomeBanner(env: Record<string, string | undefined>): boolean {
  if (env.HOME_BANNER === "on") return true;
  if (env.HOME_BANNER === "off") return false;
  return env.VERCEL_ENV !== "production";
}
