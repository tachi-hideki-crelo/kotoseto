import {
  addRecentEmoji,
  EMOJI_GROUPS,
  EMOJIS,
  emojiName,
  parseRecentEmojis,
  projectEmojiSchema,
  RECENT_EMOJI_LIMIT,
  STARTER_EMOJIS,
  searchEmojis,
} from "@taskroom/shared";
import { describe, expect, it } from "vitest";

// What the picker offered before the list grew. Projects already use them.
const FORMER = [..."📁💻🎨📣📝📅✅🚀⭐💡🎯📊📷🎬🎵🏠🏢☕🌿🌸🐱🐶🌈", "🛍️"];

// The last emoji of Unicode 9 in each block that later versions added to.
function newerThanUnicode9(emoji: string) {
  const code = emoji.codePointAt(0) ?? 0;
  const within = (ranges: [number, number][]) =>
    ranges.some(([from, to]) => code >= from && code <= to);
  if (code >= 0x1f900)
    return !within([
      [0x1f910, 0x1f91e],
      [0x1f920, 0x1f927],
      [0x1f930, 0x1f930],
      [0x1f933, 0x1f93e],
      [0x1f940, 0x1f94b],
      [0x1f950, 0x1f95e],
      [0x1f980, 0x1f991],
      [0x1f9c0, 0x1f9c0],
    ]);
  return within([
    [0x1f6d3, 0x1f6df],
    [0x1f6f7, 0x1f8ff],
  ]);
}

describe("the emojis to pick from", () => {
  it("offers over 300, each once and with a name, and keeps the former ones", () => {
    expect(EMOJIS.length).toBeGreaterThanOrEqual(300);
    expect(new Set(EMOJIS).size).toBe(EMOJIS.length);
    expect(EMOJIS.filter((emoji) => !emojiName(emoji))).toEqual([]);
    expect(EMOJI_GROUPS).toHaveLength(8);
    expect([...STARTER_EMOJIS].sort()).toEqual([...FORMER].sort());
    expect(STARTER_EMOJIS.filter((emoji) => !EMOJIS.includes(emoji))).toEqual(
      [],
    );
  });

  it("holds only single emojis that old phones can draw and the database takes", () => {
    for (const emoji of EMOJIS) {
      expect(emoji, emoji).toMatch(/^\p{Extended_Pictographic}️?$/u);
      expect(newerThanUnicode9(emoji), emoji).toBe(false);
      expect([...emoji].length, emoji).toBeLessThanOrEqual(16);
    }
  });

  it("accepts nothing but the list and no emoji", () => {
    expect(projectEmojiSchema.parse("🛒")).toBe("🛒");
    expect(projectEmojiSchema.parse(null)).toBeNull();
    for (const value of [
      "",
      "a",
      "<script>",
      "🛒🛒",
      "👨‍👩‍👧",
      "🇯🇵",
      "👍🏽",
      " 🛒",
    ])
      expect(projectEmojiSchema.safeParse(value).success, value).toBe(false);
  });
});

describe("searching emojis", () => {
  it("finds the same emoji by hiragana, katakana and kanji", () => {
    for (const query of ["かいもの", "カイモノ", "ｶｲﾓﾉ", "買い物", " 買い物 "])
      expect(searchEmojis(query), query).toContain("🛒");
    expect(searchEmojis("ネコ")).toContain("🐱");
    expect(searchEmojis("ok")).toContain("🆗");
    for (const emoji of EMOJIS) {
      expect(searchEmojis(emoji)).toEqual([emoji]);
      expect(searchEmojis(emoji.replace("\uFE0F", ""))).toEqual([emoji]);
    }
  });

  it("needs every word, and finds nothing for a blank or unknown query", () => {
    expect(searchEmojis("くだもの 赤")).toEqual([]);
    expect(searchEmojis("くだもの　りんご")).toEqual(["🍎"]);
    expect(searchEmojis("  ")).toEqual([]);
    expect(searchEmojis("ぞぞぞ")).toEqual([]);
  });
});

describe("recently picked emojis", () => {
  it("puts the newest first, once, up to the limit", () => {
    expect(addRecentEmoji(["🎨", "🛒"], "🛒")).toEqual(["🛒", "🎨"]);
    const many = EMOJIS.slice(0, RECENT_EMOJI_LIMIT + 5).reduce<string[]>(
      addRecentEmoji,
      [],
    );
    expect(many).toHaveLength(RECENT_EMOJI_LIMIT);
    expect(many[0]).toBe(EMOJIS[RECENT_EMOJI_LIMIT + 4]);
  });

  it("drops what is not a picked emoji from storage", () => {
    expect(parseRecentEmojis(null)).toEqual([]);
    expect(parseRecentEmojis("{broken")).toEqual([]);
    expect(parseRecentEmojis('{"a":1}')).toEqual([]);
    expect(parseRecentEmojis('["🎨","<b>",3,null,"🎨","🛒"]')).toEqual([
      "🎨",
      "🛒",
    ]);
    expect(parseRecentEmojis(JSON.stringify(EMOJIS))).toHaveLength(
      RECENT_EMOJI_LIMIT,
    );
  });
});
