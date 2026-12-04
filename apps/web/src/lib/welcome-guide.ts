import type { Snapshot } from "@taskroom/shared";

// Search parameters that open a task, project, chat message, tab or setting
// when the app loads (see App.tsx). The welcome guide waits for another visit
// rather than covering them.
const DEEP_LINK_PARAMS = ["task", "project", "settings", "message", "tab"];

/**
 * Whether the welcome guide opens on its own for this load: only for someone
 * who has not closed it on the web, with live data (not an offline cache),
 * on a URL that does not already open something else, and not while an
 * invitation kept from before signing in (Google or Apple sign-in returns to a
 * plain "/") is waiting to be accepted.
 */
export function shouldOpenWelcome(input: {
  snapshot: Snapshot | null;
  online: boolean;
  fromCache: boolean;
  href: string;
  pendingInvite?: boolean;
}): boolean {
  if (input.snapshot?.guides?.welcome !== false) return false;
  if (input.pendingInvite) return false;
  if (!input.online || input.fromCache) return false;
  const url = new URL(input.href);
  if (url.hash.startsWith("#invite=")) return false;
  if (url.pathname === "/reset-password") return false;
  return !DEEP_LINK_PARAMS.some((name) => url.searchParams.has(name));
}

/** The cached snapshot after the welcome guide is closed; other guides stay. */
export function markWelcomeSeen(data: Snapshot | null): Snapshot | null {
  return data ? { ...data, guides: { ...data.guides, welcome: true } } : data;
}

type GuideStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const GUIDE_REQUEST_KEY = "taskroom-guide";

/**
 * Whether the help page's link asked for the welcome guide (/?guide=welcome).
 * Kept in sessionStorage, like an invitation, because signing in with Google
 * or Apple returns to a plain "/".
 */
export function rememberGuideRequest(
  href: string,
  storage: GuideStorage,
): boolean {
  if (new URL(href).searchParams.get("guide") === "welcome")
    storage.setItem(GUIDE_REQUEST_KEY, "welcome");
  return storage.getItem(GUIDE_REQUEST_KEY) === "welcome";
}
export function forgetGuideRequest(storage: GuideStorage): void {
  storage.removeItem(GUIDE_REQUEST_KEY);
}
