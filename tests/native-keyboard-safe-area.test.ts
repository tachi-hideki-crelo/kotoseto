import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ os: "ios" }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
  Keyboard: { addListener: () => ({ remove() {} }), isVisible: () => false },
  TextInput: { State: { currentlyFocusedInput: () => null } },
}));

const { keyboardSafeEdges, navigationHidden, revealOffset, sheetTopPadding } =
  await import("../apps/native/src/lib/keyboard-safe-area");

beforeEach(() => {
  state.os = "ios";
});

describe("native keyboard safe area", () => {
  it("drops the bottom inset on iOS only while the keyboard is up", () => {
    expect(keyboardSafeEdges(true)).toEqual(["top", "left", "right"]);
    expect(keyboardSafeEdges(false)).toBeUndefined();
  });

  it("keeps every inset on Android", () => {
    state.os = "android";
    expect(keyboardSafeEdges(true)).toBeUndefined();
    expect(keyboardSafeEdges(false)).toBeUndefined();
  });

  it("hides the bottom navigation over the keyboard on iOS only", () => {
    expect(navigationHidden(true)).toBe(true);
    expect(navigationHidden(false)).toBe(false);
    state.os = "android";
    expect(navigationHidden(true)).toBe(false);
  });

  it("keeps a lifted sheet below the status bar on iOS only", () => {
    expect(sheetTopPadding(62, true)).toBe(70);
    // Without the keyboard the sheet stays centred, as before.
    expect(sheetTopPadding(62, false)).toBe(16);
    state.os = "android";
    expect(sheetTopPadding(24, true)).toBe(16);
  });

  it("scrolls a field hidden below the visible area just into view", () => {
    // Viewport 500pt tall ending at 600 in the window; the field's bottom is at
    // 640, so it needs to come up by 40pt plus the margin.
    expect(
      revealOffset(
        { contentY: 900, height: 48, windowBottom: 640 },
        { height: 500, windowBottom: 600 },
      ),
    ).toBe(900 + 48 + 16 - 500);
  });

  it("also brings up what follows the field while the field stays visible", () => {
    // The field shows (offset 48); the login button below it ends at 750.
    const field = { contentY: 300, height: 48, windowBottom: 400 };
    const viewport = { height: 500, windowBottom: 600 };
    expect(revealOffset(field, viewport, { contentY: 700, height: 50 })).toBe(
      750 + 16 - 500,
    );
    // Too far below: stop where the field reaches the top.
    expect(revealOffset(field, viewport, { contentY: 900, height: 50 })).toBe(
      300 - 16,
    );
  });

  it("leaves a visible field where it is", () => {
    expect(
      revealOffset(
        { contentY: 300, height: 48, windowBottom: 400 },
        { height: 500, windowBottom: 600 },
      ),
    ).toBeNull();
  });
});
