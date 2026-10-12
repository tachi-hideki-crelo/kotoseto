import { CACHE_TTL, layoutSchema, type Snapshot } from "@taskroom/shared";

interface CacheRecord {
  layoutPlatform: "mobile";
  savedAt: number;
  snapshot: Snapshot;
}

export function serializeTaskCache(
  snapshot: Snapshot,
  savedAt: number,
): string {
  const record: CacheRecord = {
    layoutPlatform: "mobile",
    savedAt,
    snapshot: {
      ...snapshot,
      messages: [],
      attachments: [],
      notifications: [],
    },
  };
  return JSON.stringify(record);
}

export function parseTaskCache(
  raw: string | null,
  userId: string,
  now: number,
): Snapshot | null {
  if (!raw) return null;
  try {
    const record = JSON.parse(raw) as CacheRecord;
    if (
      record?.layoutPlatform !== "mobile" ||
      !Number.isFinite(record.savedAt) ||
      record.savedAt > now ||
      now - record.savedAt >= CACHE_TTL ||
      record.snapshot?.user?.id !== userId ||
      !Array.isArray(record.snapshot.projects) ||
      !Array.isArray(record.snapshot.tasks)
    )
      return null;
    return {
      ...record.snapshot,
      layout: layoutSchema.parse(record.snapshot.layout),
    };
  } catch {
    return null;
  }
}
