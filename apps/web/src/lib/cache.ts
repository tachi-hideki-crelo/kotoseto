import { CACHE_TTL, layoutSchema, type Snapshot } from "@taskroom/shared";
import { del, get, keys, set } from "idb-keyval";

const activeKey = "taskroom-active-user";
const generationKey = "taskroom-cache-generation";
let pending: Promise<unknown> = Promise.resolve();
let localGeneration = 0;

export function cacheGeneration() {
  try {
    return `${localGeneration}:${localStorage.getItem(generationKey) ?? ""}`;
  } catch {
    // The subsequent save reports unavailable browser storage without blocking online reads.
    return `${localGeneration}:unavailable`;
  }
}
function locked<T>(work: () => Promise<T>): Promise<T> {
  const result = pending.then(() =>
    navigator.locks ? navigator.locks.request("taskroom-cache", work) : work(),
  );
  pending = result.catch(() => undefined);
  return result;
}
async function erase() {
  localStorage.removeItem(activeKey);
  for (const key of await keys())
    if (typeof key === "string" && key.startsWith("taskroom:")) await del(key);
}
export function saveCache(snapshot: Snapshot, generation = cacheGeneration()) {
  return locked(async () => {
    if (generation !== cacheGeneration()) return;
    const previous = localStorage.getItem(activeKey);
    if (previous && previous !== snapshot.user.id) await erase();
    await set(`taskroom:${snapshot.user.id}`, {
      at: Date.parse(snapshot.serverTime),
      snapshot: {
        ...snapshot,
        messages: [],
        attachments: [],
        notifications: [],
        people: snapshot.people.map((p) => ({ ...p, email: "" })),
      },
    });
    // A logout/revocation in another tab can invalidate an in-flight IDB write.
    if (generation !== cacheGeneration()) await erase();
    else localStorage.setItem(activeKey, snapshot.user.id);
  });
}
export function loadCache(): Promise<Snapshot | null> {
  return locked(async () => {
    const generation = cacheGeneration();
    const userId = localStorage.getItem(activeKey);
    if (!userId) return null;
    const record = await get<{ at: number; snapshot: Snapshot }>(
      `taskroom:${userId}`,
    );
    if (
      !record ||
      !Number.isFinite(record.at) ||
      record.at > Date.now() ||
      Date.now() - record.at >= CACHE_TTL ||
      record.snapshot.user.id !== userId ||
      generation !== cacheGeneration() ||
      localStorage.getItem(activeKey) !== userId
    ) {
      await erase();
      return null;
    }
    return {
      ...record.snapshot,
      layout: layoutSchema.parse(record.snapshot.layout),
    };
  });
}
export function clearCache() {
  // Invalidate before waiting for the lock, including responses that began before logout.
  localGeneration += 1;
  try {
    localStorage.setItem(generationKey, crypto.randomUUID());
  } catch {
    // A full localStorage must not prevent removing private IndexedDB records.
    console.warn("cache_generation_unavailable");
  }
  localStorage.removeItem(activeKey);
  return locked(erase);
}
