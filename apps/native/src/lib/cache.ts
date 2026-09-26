import type { Snapshot } from "@taskroom/shared";
import Storage from "expo-sqlite/kv-store";
import { parseTaskCache, serializeTaskCache } from "./cache-data";

let pending: Promise<unknown> = Promise.resolve();
function ordered<T>(action: () => Promise<T>): Promise<T> {
  const next = pending.then(action, action);
  pending = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}
const key = (userId: string) => `kotoseto.tasks.${userId}`;

export async function loadTaskCache(userId: string): Promise<Snapshot | null> {
  return ordered(async () => {
    const raw = await Storage.getItem(key(userId));
    const data = parseTaskCache(raw, userId, Date.now());
    if (raw && !data) await Storage.removeItem(key(userId));
    return data;
  });
}

export async function saveTaskCache(snapshot: Snapshot): Promise<void> {
  await ordered(() =>
    Storage.setItem(
      key(snapshot.user.id),
      serializeTaskCache(snapshot, Date.now()),
    ),
  );
}

export async function clearTaskCache(userId: string): Promise<void> {
  await ordered(() => Storage.removeItem(key(userId)));
}
