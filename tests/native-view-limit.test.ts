import { describe, expect, it } from "vitest";
import {
  boardColumnWidth,
  COLLAPSED_LIMIT,
  canPeekScroll,
  EXPANDED_STEP,
  fillNeedsMore,
  isExpanded,
  MIN_THUMB_HEIGHT,
  maxScrollOffset,
  nearScrollEnd,
  nextLimit,
  nextPeekRendered,
  offsetForThumbDrag,
  PEEK_RENDER_STEP,
  peekWindowMeasured,
  remainingCount,
  roomiestStatus,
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

describe("a collapsed window grown into its row's spare height", () => {
  it("asks for more tasks only while everything drawn fits", () => {
    // Not measured yet, or nothing drawn: nothing to ask.
    expect(fillNeedsMore(undefined, 300, -1)).toBe(false);
    expect(fillNeedsMore(400, 0, -1)).toBe(false);
    // The drawn tasks fit (within a pixel): draw more.
    expect(fillNeedsMore(400, 300, -1)).toBe(true);
    expect(fillNeedsMore(299.5, 300, -1)).toBe(true);
    // Tasks hidden below the window: the knob scrolls to them instead.
    expect(fillNeedsMore(250, 300, -1)).toBe(false);
  });

  it("stops once more drawing no longer adds height", () => {
    // Asked at this height already: the list had nothing more to draw (all
    // tasks shown, or rows with no height), so it is not asked again.
    expect(fillNeedsMore(400, 300, 300)).toBe(false);
    // The drawn count itself stops at the expanded step.
    let rendered = PEEK_RENDER_STEP;
    for (let step = 0; step < 20; step++) rendered = nextPeekRendered(rendered);
    expect(rendered).toBe(EXPANDED_STEP);
  });
});

describe("a window that fills its row shows its knob once measured", () => {
  it("has no height to scroll in until it is laid out", () => {
    expect(peekWindowMeasured(120, true, undefined)).toBeUndefined();
    expect(peekWindowMeasured(120, true, 400)).toBe(400);
  });
  it("uses its own height when it does not fill", () => {
    expect(peekWindowMeasured(120, false, undefined)).toBe(120);
    expect(peekWindowMeasured(120, false, 400)).toBe(120);
    expect(peekWindowMeasured(undefined, false, undefined)).toBeUndefined();
  });
});

describe("the stacked board column that takes a row's room", () => {
  const tasks = (statuses: string[]) => statuses.map((status) => ({ status }));
  it("is the one with the most tasks", () => {
    expect(
      roomiestStatus(
        ["todo", "doing", "done"],
        tasks(["todo", "doing", "doing", "done"]),
      ),
    ).toBe("doing");
  });
  it("is the first of them on a tie, and the first with none at all", () => {
    expect(roomiestStatus(["todo", "doing"], tasks(["todo", "doing"]))).toBe(
      "todo",
    );
    expect(roomiestStatus(["todo", "doing"], [])).toBe("todo");
    expect(roomiestStatus([], tasks(["todo"]))).toBeUndefined();
  });
});

describe("board columns side by side", () => {
  it("splits the board's width equally between its columns", () => {
    // 3 columns with 10 between them: (700 - 20) / 3, rounded down.
    expect(boardColumnWidth(700, 3, 10)).toBe(226);
    expect(boardColumnWidth(700, 3, 10) * 3 + 20).toBeLessThanOrEqual(700);
    expect(boardColumnWidth(400, 1, 10)).toBe(400);
  });
  it("gives no width until the board is measured", () => {
    expect(boardColumnWidth(0, 3, 10)).toBe(0);
    expect(boardColumnWidth(500, 0, 10)).toBe(0);
    expect(boardColumnWidth(10, 3, 10)).toBe(0);
  });
});
