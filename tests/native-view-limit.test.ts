import { describe, expect, it } from "vitest";
import {
  COLLAPSED_LIMIT,
  canPeekScroll,
  isExpanded,
  MIN_THUMB_HEIGHT,
  maxScrollOffset,
  nearScrollEnd,
  nextLimit,
  nextPeekRendered,
  offsetForThumbDrag,
  PEEK_RENDER_STEP,
  remainingCount,
  thumbHeight,
  thumbOffset,
} from "../apps/native/src/lib/view-limit";

describe("mobile view task limit", () => {
  it("shows three tasks first and expands in steps", () => {
    expect(COLLAPSED_LIMIT).toBe(3);
    expect(isExpanded(COLLAPSED_LIMIT)).toBe(false);
    expect(nextLimit(COLLAPSED_LIMIT)).toBe(40);
    expect(isExpanded(40)).toBe(true);
    expect(nextLimit(40)).toBe(80);
  });
  it("counts only the tasks that are still hidden", () => {
    expect(remainingCount(10, COLLAPSED_LIMIT)).toBe(7);
    expect(remainingCount(3, COLLAPSED_LIMIT)).toBe(0);
    expect(remainingCount(2, COLLAPSED_LIMIT)).toBe(0);
    expect(remainingCount(100, 40)).toBe(60);
  });
  it("lets the knob scroll only collapsed views with hidden tasks", () => {
    expect(canPeekScroll(4, COLLAPSED_LIMIT)).toBe(true);
    expect(canPeekScroll(3, COLLAPSED_LIMIT)).toBe(false);
    expect(canPeekScroll(50, 40)).toBe(false);
  });
});

describe("view scroll knob", () => {
  it("sizes the knob by the visible share, within limits", () => {
    expect(thumbHeight(200, 400)).toBe(100);
    expect(thumbHeight(200, 4000)).toBe(MIN_THUMB_HEIGHT);
    expect(thumbHeight(200, 150)).toBe(200);
    expect(thumbHeight(0, 400)).toBe(0);
  });
  it("moves the content so the knob follows the finger", () => {
    // 窓 200・中身 400: ツマミ 100、動ける幅 100、スクロール幅 200。
    expect(maxScrollOffset(200, 400)).toBe(200);
    expect(offsetForThumbDrag(0, 50, 200, 400)).toBe(100);
    expect(offsetForThumbDrag(0, 100, 200, 400)).toBe(200);
    expect(offsetForThumbDrag(0, 500, 200, 400)).toBe(200);
    expect(offsetForThumbDrag(100, -500, 200, 400)).toBe(0);
    expect(thumbOffset(100, 200, 400)).toBe(50);
    expect(thumbOffset(200, 200, 400)).toBe(100);
  });
  it("does not scroll when everything already fits", () => {
    expect(offsetForThumbDrag(0, 80, 200, 150)).toBe(0);
    expect(thumbOffset(50, 200, 150)).toBe(0);
  });
  it("renders the hidden tasks a few at a time as the knob nears the end", () => {
    expect(PEEK_RENDER_STEP).toBe(10);
    expect(nextPeekRendered(10)).toBe(20);
    expect(nextPeekRendered(35)).toBe(40);
    expect(nextPeekRendered(40)).toBe(40);
    // 窓 200・中身 700: スクロール幅 500。残り 200 以下で終わり近く。
    expect(nearScrollEnd(250, 200, 700)).toBe(false);
    expect(nearScrollEnd(300, 200, 700)).toBe(true);
    expect(nearScrollEnd(0, 200, 300)).toBe(true);
  });
});
