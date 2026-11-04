import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";

// 通報した投稿は、この端末の中だけで畳む。サーバーには記録しない。
const MAX_REPORTED = 500;
const storageKey = (userId: string) => `kotoseto.reported-messages.${userId}`;
// 読み込み済みの一覧。保存先が使えなくても、アプリを開いている間は覚える。
// 内容が変わるまで同じ配列を返すので、useSyncExternalStore がそのまま使える。
const cache = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();

function readStored(userId: string): string[] {
  try {
    const parsed: unknown = JSON.parse(
      Storage.getItemSync(storageKey(userId)) ?? "[]",
    );
    if (Array.isArray(parsed))
      return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    // Unreadable storage or a corrupted value: start with an empty list.
  }
  return [];
}

export function reportedMessageIds(userId: string): readonly string[] {
  const cached = cache.get(userId);
  if (cached) return cached;
  const ids = readStored(userId);
  cache.set(userId, ids);
  return ids;
}

function notify() {
  for (const listener of listeners) listener();
}

export function rememberReportedMessage(userId: string, messageId: string) {
  const ids = [
    ...reportedMessageIds(userId).filter((id) => id !== messageId),
    messageId,
  ].slice(-MAX_REPORTED);
  cache.set(userId, ids);
  try {
    Storage.setItemSync(storageKey(userId), JSON.stringify(ids));
  } catch {
    // A full or unavailable store: the in-memory list still folds the post.
  }
  notify();
}

// 退会のときだけ呼ぶ。ログアウトでは消さない（消すと、ログインし直したときに
// 通報した投稿が開く）。失敗してもメモリーは消し、例外は投げない。
export function clearReportedMessages(userId: string) {
  cache.set(userId, []);
  try {
    Storage.removeItemSync(storageKey(userId));
  } catch {
    // The in-memory list is already empty; nothing else to do.
  }
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useReportedMessageIds(userId: string): readonly string[] {
  return useSyncExternalStore(
    subscribe,
    () => reportedMessageIds(userId),
    () => reportedMessageIds(userId),
  );
}
