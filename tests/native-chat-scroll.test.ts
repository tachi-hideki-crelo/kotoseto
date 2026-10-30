import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ os: "ios" }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
}));

const { chatEndOffset, shouldPinChatTop } = await import(
  "../apps/native/src/lib/chat-scroll"
);

beforeEach(() => {
  state.os = "ios";
});

describe("native chat top pinning", () => {
  it("returns an iOS list that fits on screen to the top when it was moved down", () => {
    expect(
      shouldPinChatTop({
        contentHeight: 600,
        viewportHeight: 600,
        offsetY: 16,
      }),
    ).toBe(true);
    expect(
      shouldPinChatTop({
        contentHeight: 400,
        viewportHeight: 600,
        offsetY: 16,
      }),
    ).toBe(true);
  });

  it("leaves a list that is longer than the screen or already at the top", () => {
    expect(
      shouldPinChatTop({
        contentHeight: 1800,
        viewportHeight: 600,
        offsetY: 16,
      }),
    ).toBe(false);
    expect(
      shouldPinChatTop({ contentHeight: 600, viewportHeight: 600, offsetY: 0 }),
    ).toBe(false);
    expect(
      shouldPinChatTop({ contentHeight: 600, viewportHeight: 0, offsetY: 16 }),
    ).toBe(false);
  });

  it("never moves the list on Android", () => {
    state.os = "android";
    expect(
      shouldPinChatTop({
        contentHeight: 600,
        viewportHeight: 600,
        offsetY: 16,
      }),
    ).toBe(false);
  });
});

describe("native chat end offset", () => {
  it("scrolls iOS to the end from the measured content height", () => {
    // Reopening a chat lays out the posts before their cells are measured,
    // so scrollToEnd's estimate is 0 and the chat opens at the oldest post.
    expect(chatEndOffset(813, 661)).toBe(152);
    expect(chatEndOffset(500, 661)).toBe(0);
  });

  it("leaves Android and an unmeasured list to scrollToEnd", () => {
    expect(chatEndOffset(813, 0)).toBeNull();
    state.os = "android";
    expect(chatEndOffset(813, 661)).toBeNull();
  });
});
