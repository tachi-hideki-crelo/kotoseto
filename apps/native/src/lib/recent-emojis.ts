import { addRecentEmoji, parseRecentEmojis } from "@taskroom/shared";
import Storage from "expo-sqlite/kv-store";

// 最近使った絵文字は、この端末の中だけに残す。サーバーには送らない。
const storageKey = (userId: string) => `kotoseto.recent-emojis.${userId}`;

export function recentEmojis(userId: string): string[] {
  try {
    return parseRecentEmojis(Storage.getItemSync(storageKey(userId)));
  } catch {
    // Unreadable storage: nothing was remembered.
    return [];
  }
}

export function rememberEmoji(userId: string, emoji: string) {
  try {
    Storage.setItemSync(
      storageKey(userId),
      JSON.stringify(addRecentEmoji(recentEmojis(userId), emoji)),
    );
  } catch {
    // A full or unavailable store: picking still works.
  }
}
