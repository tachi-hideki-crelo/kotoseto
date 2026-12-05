import type { GuideName, LayoutPlatform, Snapshot } from "@taskroom/shared";
import type { NotificationResponse } from "expo-notifications";

// Accounts whose welcome guide was opened or closed during this app session,
// so a refreshed snapshot (or the home screen remounting) never opens it
// again before the server has recorded it.
const handled = new Set<string>();

export function markWelcomeDismissed(userId: string): void {
  handled.add(userId);
}
export function welcomeDismissed(userId: string): boolean {
  return handled.has(userId);
}

/**
 * Whether the home screen opens the welcome guide: only for someone who has
 * not closed it on mobile, while the app can write (not offline / read-only),
 * once per session, and not when a widget or notification link opened a
 * specific screen.
 */
export function shouldShowWelcome(input: {
  snapshot: Snapshot | null;
  editable: boolean;
  dismissed: boolean;
  deepLink: boolean;
}): boolean {
  return (
    input.snapshot?.guides?.welcome === false &&
    input.editable &&
    !input.dismissed &&
    !input.deepLink
  );
}

/**
 * Records that the guide was closed. A failed request is ignored: the guide
 * may then open again in a later session, which is the correct outcome while
 * the server has no record. Reopening from the settings records nothing on
 * the server.
 */
export async function finishWelcome(input: {
  userId: string;
  replay: boolean;
  dismiss: (input: {
    guide: GuideName;
    platform: LayoutPlatform;
  }) => Promise<unknown>;
  refresh: () => Promise<unknown>;
}): Promise<void> {
  // Seen in this session either way, so it does not also open on its own.
  markWelcomeDismissed(input.userId);
  if (input.replay) return;
  await input.dismiss({ guide: "welcome", platform: "mobile" }).catch(() => {});
  // A failed refresh leaves the next one to catch up; closing still works.
  await input.refresh().catch(() => {});
}

// The home screen's link parameters (widget, notification and app links).
const HOME_LINK_PARAMS = [
  "project",
  "mode",
  "message",
  "note",
  "widget",
  "month",
] as const;

/**
 * Whether the home screen opened with a link's parameters (a widget, a
 * notification or an app link). The home judges this once, when it opens:
 * it clears the parameters after opening the link, and the app's own screens
 * later return to "/" with mode and project, which are not a link.
 */
export function launchedByLink(
  params: Partial<Record<(typeof HOME_LINK_PARAMS)[number], string>>,
): boolean {
  return HOME_LINK_PARAMS.some((name) => params[name] !== undefined);
}

// A horizontal swipe longer than this pages the cards.
const SWIPE = 48;

/**
 * Which way a touch pages the cards: 1 (next) for a swipe left, -1 (back) for
 * a swipe right, 0 for a short or mostly vertical move (a scroll, not a page).
 */
export function swipeStep(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE || Math.abs(dx) <= Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

// Set when a push notification opened (or is opening) a screen in this app
// session. A task notification goes straight to /task/[id], so the home never
// sees link parameters; the guide waits for the next launch. Kept for the
// whole app session on purpose, whoever signs in next: the guide then opens
// on the next launch instead.
let notificationOpened = false;

export function markOpenedByNotification(): void {
  notificationOpened = true;
}
export function openedByNotification(): boolean {
  return notificationOpened;
}

/** Whether a tapped notification opens a screen (it carries a notification id). */
export function notificationLaunch(
  response: NotificationResponse | null | undefined,
): boolean {
  const id = response?.notification.request.content.data?.notificationId;
  return id !== undefined && id !== null;
}
