import { addRecentEmoji, parseRecentEmojis } from "@taskroom/shared";

// 最近使った絵文字は、この端末の中だけに残す。サーバーには送らない。
const storageKey = (userId: string) => `kotoseto.recent-emojis.${userId}`;

export function recentEmojis(userId: string): string[] {
  try {
    return parseRecentEmojis(localStorage.getItem(storageKey(userId)));
  } catch {
    // Storage is not available: nothing was remembered.
    return [];
  }
}

export function rememberEmoji(userId: string, emoji: string) {
  try {
    localStorage.setItem(
      storageKey(userId),
      JSON.stringify(addRecentEmoji(recentEmojis(userId), emoji)),
    );
  } catch {
    // Private mode or a full disk: picking still works.
  }
}

// 退会のときだけ呼ぶ。ログアウトでは消さない。
export function clearRecentEmojis(userId: string) {
  try {
    localStorage.removeItem(storageKey(userId));
  } catch {
    // Nothing else to do: the list holds only emojis.
  }
}
