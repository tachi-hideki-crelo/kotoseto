import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  getItemSync: vi.fn<(key: string) => string | null>(),
  setItemSync: vi.fn<(key: string, value: string) => void>(),
}));
vi.mock("expo-sqlite/kv-store", () => ({ default: storage }));

const { recentEmojis, rememberEmoji } = await import(
  "../apps/native/src/lib/recent-emojis"
);

describe("recent emojis on a phone", () => {
  const map = new Map<string, string>();
  beforeEach(() => {
    map.clear();
    storage.getItemSync
      .mockReset()
      .mockImplementation((key) => map.get(key) ?? null);
    storage.setItemSync.mockReset().mockImplementation((key, value) => {
      map.set(key, value);
    });
  });

  it("remembers the newest first, for each person", () => {
    rememberEmoji("u1", "🎨");
    rememberEmoji("u1", "🛒");
    expect(recentEmojis("u1")).toEqual(["🛒", "🎨"]);
    expect(recentEmojis("u2")).toEqual([]);
  });

  it("works with broken and unavailable storage", () => {
    map.set("kotoseto.recent-emojis.u1", "{broken");
    expect(recentEmojis("u1")).toEqual([]);
    rememberEmoji("u1", "🛒");
    expect(recentEmojis("u1")).toEqual(["🛒"]);
    storage.getItemSync.mockImplementation(() => {
      throw new Error("unavailable");
    });
    storage.setItemSync.mockImplementation(() => {
      throw new Error("unavailable");
    });
    expect(recentEmojis("u1")).toEqual([]);
    expect(() => rememberEmoji("u1", "🎨")).not.toThrow();
  });
});
