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
  // Signed out: there is nobody to remember it for.
  if (!userId) return;
  try {
    Storage.setItemSync(
      storageKey(userId),
      JSON.stringify(addRecentEmoji(recentEmojis(userId), emoji)),
    );
  } catch {
    // A full or unavailable store: picking still works.
  }
}

// 退会のときだけ呼ぶ。ログアウトでは消さない。
export function clearRecentEmojis(userId: string) {
  try {
    Storage.removeItemSync(storageKey(userId));
  } catch {
    // Nothing else to do: the list holds only emojis.
  }
}
