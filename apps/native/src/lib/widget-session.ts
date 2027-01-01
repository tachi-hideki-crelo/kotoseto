import * as SecureStore from "expo-secure-store";
import { type WidgetRead, widgetLifetimeMs } from "./widgets-data";

const ownerKey = "kotoseto.widget.owner";
// The widget hides expired content on its own; this only says when to erase
// what is left. A widget that refreshes itself keeps its content for longer.
const markerLifetimeMs = widgetLifetimeMs;

interface OwnerMarker {
  userId: string;
  expiresAt: number;
}

function readMarker(raw: string | null): OwnerMarker | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      typeof value === "object" &&
      value !== null &&
      "userId" in value &&
      "expiresAt" in value &&
      typeof value.userId === "string" &&
      typeof value.expiresAt === "number"
    )
      return { userId: value.userId, expiresAt: value.expiresAt };
  } catch {
    // An unverifiable snapshot must be removed before it is shown again.
  }
  return null;
}

export function createWidgetSession(
  publishSnapshot: (data: WidgetRead, userId?: string) => Promise<void>,
  clearSnapshot: () => Promise<void>,
  // Whether the widget can go on without the app's login, with its own key.
  keepsItself: () => Promise<boolean> = async () => false,
) {
  let pending: Promise<void> = Promise.resolve();
  function ordered<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation, operation);
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  // If the device cannot say, nothing vouches for the content.
  const keeps = () => keepsItself().catch(() => false);
  async function clearStored() {
    await clearSnapshot();
    await SecureStore.deleteItemAsync(ownerKey);
  }
  return {
    publish(userId: string, data: WidgetRead) {
      return ordered(async () => {
        const previous = readMarker(await SecureStore.getItemAsync(ownerKey));
        if (!previous || previous.userId !== userId) await clearSnapshot();
        await publishSnapshot(data, userId);
        await SecureStore.setItemAsync(
          ownerKey,
          JSON.stringify({ userId, expiresAt: Date.now() + markerLifetimeMs }),
        );
      });
    },
    clear() {
      return ordered(clearStored);
    },
    // The login may have run out or been ended; the app cannot tell which.
    loseLogin() {
      return ordered(async () => {
        if (!(await keeps())) await clearStored();
      });
    },
    reconcile(userId: string | null, signedOutConfirmed: boolean) {
      return ordered(async () => {
        const raw = await SecureStore.getItemAsync(ownerKey);
        const marker = readMarker(raw);
        if (!marker || (userId !== null && marker.userId !== userId))
          await clearStored();
        else if (
          (marker.expiresAt <= Date.now() ||
            (userId === null && signedOutConfirmed)) &&
          !(await keeps())
        )
          await clearStored();
      });
    },
  };
}
