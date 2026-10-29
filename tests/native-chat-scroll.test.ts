import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ os: "ios" }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
}));

const { chatVisiblePosition } = await import(
  "../apps/native/src/lib/chat-scroll"
);

beforeEach(() => {
  state.os = "ios";
});

describe("native chat visible position", () => {
  it("keeps the position on iOS only while older posts remain or load", () => {
    expect(chatVisiblePosition(false)).toBeUndefined();
    expect(chatVisiblePosition(true)).toEqual({ minIndexForVisible: 0 });
  });

  it("always keeps the position on Android", () => {
    state.os = "android";
    expect(chatVisiblePosition(false)).toEqual({ minIndexForVisible: 0 });
    expect(chatVisiblePosition(true)).toEqual({ minIndexForVisible: 0 });
  });
});
