import type { Snapshot } from "@taskroom/shared";

// Search parameters that open a task, project, chat message, tab or setting
// when the app loads (see App.tsx). The welcome guide waits for another visit
// rather than covering them.
const DEEP_LINK_PARAMS = ["task", "project", "settings", "message", "tab"];

/**
 * Whether the welcome guide opens on its own for this load: only for someone
 * who has not closed it on the web, with live data (not an offline cache),
 * and on a URL that does not already open something else.
 */
export function shouldOpenWelcome(input: {
  snapshot: Snapshot | null;
  online: boolean;
  fromCache: boolean;
  href: string;
}): boolean {
  if (input.snapshot?.guides?.welcome !== false) return false;
  if (!input.online || input.fromCache) return false;
  const url = new URL(input.href);
  if (url.hash.startsWith("#invite=")) return false;
  if (url.pathname === "/reset-password") return false;
  return !DEEP_LINK_PARAMS.some((name) => url.searchParams.has(name));
}
