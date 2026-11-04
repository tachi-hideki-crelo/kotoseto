import { useSyncExternalStore } from "react";

// 通報した投稿は、この端末の中だけで畳む。サーバーには記録しない。
const MAX_REPORTED = 500;
const storageKey = (userId: string) => `kotoseto.reported-messages.${userId}`;
// 読み込み済みの一覧。localStorage が使えなくても、ページを開いている間は覚える。
const cache = new Map<string, string[]>();
const listeners = new Set<() => void>();

function readStored(userId: string) {
  let ids: string[] = [];
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(storageKey(userId)) ?? "[]",
    );
    if (Array.isArray(parsed))
      ids = parsed.filter((id): id is string => typeof id === "string");
  } catch {
    // Unreadable storage or a corrupted value: start with an empty list.
  }
  return ids;
}

function load(userId: string) {
  const cached = cache.get(userId);
  if (cached) return cached;
  const ids = readStored(userId);
  cache.set(userId, ids);
  return ids;
}

export function isReportedMessage(userId: string, messageId: string) {
  return load(userId).includes(messageId);
}

export function rememberReportedMessage(userId: string, messageId: string) {
  // Another tab may have stored a report since this tab first read.
  const merged = [...new Set([...readStored(userId), ...load(userId)])];
  const ids = [...merged.filter((id) => id !== messageId), messageId];
  const newest = ids.slice(-MAX_REPORTED);
  cache.set(userId, newest);
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(newest));
  } catch {
    // Private mode or a full disk: the in-memory list still folds the post.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useReportedMessage(userId: string, messageId: string) {
  return useSyncExternalStore(
    subscribe,
    () => isReportedMessage(userId, messageId),
    () => false,
  );
}

export { messageFoldLabel } from "@taskroom/shared";
