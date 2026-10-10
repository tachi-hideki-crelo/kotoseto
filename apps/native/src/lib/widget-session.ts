import * as SecureStore from "expo-secure-store";
import type { WidgetRead } from "./widgets-data";

const ownerKey = "kotoseto.widget.owner";
const lifetimeMs = 24 * 3600_000;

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
          JSON.stringify({ userId, expiresAt: Date.now() + lifetimeMs }),
        );
      });
    },
    clear() {
      return ordered(clearStored);
    },
    reconcile(userId: string | null, signedOutConfirmed: boolean) {
      return ordered(async () => {
        const raw = await SecureStore.getItemAsync(ownerKey);
        const marker = readMarker(raw);
        if (
          !marker ||
          marker.expiresAt <= Date.now() ||
          (userId !== null && marker.userId !== userId) ||
          (userId === null && signedOutConfirmed)
        )
          await clearStored();
      });
    },
  };
}
