import { readFileSync } from "node:fs";
import { DEFAULT_LAYOUT } from "@taskroom/shared";
import { describe, expect, it } from "vitest";
import {
  applyLayoutMove,
  containsPoint,
  type DragItem,
  type DragTarget,
  dragHoverLabel,
  dragScrollStep,
  dragTargetAt,
  dropPlacement,
  measureDragRect,
  movedEnough,
  nextPageScrollHolds,
  reorderByTarget,
} from "../apps/native/src/lib/mobile-drag";

const item: DragItem = {
  key: "task:1",
  kind: "task",
  scope: "board-1",
  id: "1",
  label: "Task",
};
const rect = { x: 10, y: 20, width: 100, height: 80 };
const target: DragTarget = {
  key: "board-1:done",
  kind: "task",
  scope: "board-1",
  id: "done",
  rect,
};

describe("mobile long-press drag targets", () => {
  it("uses React root page coordinates for a view nested below a native header", async () => {
    const nestedRect = await measureDragRect({
      measure: (callback) => callback(8, 9, 100, 80, 110, 220),
    });
    const nestedTarget = { ...target, rect: nestedRect };
    expect(dragTargetAt(item, { x: 120, y: 240 }, [nestedTarget])).toBe(
      nestedTarget,
    );
    expect(dragTargetAt(item, { x: 20, y: 30 }, [nestedTarget])).toBeNull();
  });
  it("accepts no drop above where the list comes out from under the header", () => {
    expect(dragTargetAt(item, { x: 50, y: 50 }, [target], 40)).toBe(target);
    expect(dragTargetAt(item, { x: 50, y: 30 }, [target], 40)).toBeNull();
  });
  it("drops a task only into a matching board, never into another view or summary card", () => {
    expect(dragTargetAt(item, { x: 50, y: 50 }, [target])).toBe(target);
    expect(
      dragTargetAt(item, { x: 50, y: 50 }, [{ ...target, scope: "board-2" }]),
    ).toBeNull();
    expect(
      dragTargetAt(item, { x: 50, y: 50 }, [{ ...target, kind: "view" }]),
    ).toBeNull();
    expect(
      dragTargetAt(item, { x: 50, y: 50 }, [{ ...target, kind: "summary" }]),
    ).toBeNull();
    expect(dragTargetAt(item, { x: 200, y: 50 }, [target])).toBeNull();
  });
  it("allows a task to remain in its own column but excludes the same item from layout reordering", () => {
    expect(
      dragTargetAt({ ...item, id: "done" }, { x: 50, y: 50 }, [target]),
    ).toBe(target);
    expect(
      dragTargetAt({ ...item, kind: "view", id: "done" }, { x: 50, y: 50 }, [
        { ...target, kind: "view" },
      ]),
    ).toBeNull();
  });
  it.each([
    { x: 10, y: 20 },
    { x: 110, y: 100 },
  ])("accepts the inside edge at %j", (point) => {
    expect(containsPoint(rect, point)).toBe(true);
  });
  it.each([
    { x: 9, y: 20 },
    { x: 10, y: 101 },
    { x: 111, y: 50 },
  ])("rejects the outside edge at %j", (point) => {
    expect(containsPoint(rect, point)).toBe(false);
  });
  it("requires finger travel, so a stationary long press cannot save a change", () => {
    expect(movedEnough({ x: 0, y: 0 }, { x: 0, y: 0 })).toBe(false);
    expect(movedEnough({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(false);
    expect(movedEnough({ x: 0, y: 0 }, { x: 6, y: 0 })).toBe(true);
  });
  it("uses horizontal insertion for summary cards and vertical insertion for view panels", () => {
    expect(dropPlacement("summary", rect, { x: 20, y: 90 })).toBe("before");
    expect(dropPlacement("summary", rect, { x: 100, y: 30 })).toBe("after");
    expect(dropPlacement("view", rect, { x: 100, y: 30 })).toBe("before");
    expect(dropPlacement("view", rect, { x: 20, y: 90 })).toBe("after");
  });
  it("uses horizontal insertion for view panels laid out in two columns", () => {
    expect(dropPlacement("view", rect, { x: 100, y: 30 }, true)).toBe("after");
    expect(dropPlacement("view", rect, { x: 20, y: 90 }, true)).toBe("before");
  });
});

describe("mobile layout insertion and conflict retry", () => {
  it.each([
    ["c", "a", "before", ["c", "a", "b", "d"]],
    ["a", "c", "after", ["b", "c", "a", "d"]],
    ["d", "a", "after", ["a", "d", "b", "c"]],
    ["a", "d", "after", ["b", "c", "d", "a"]],
  ] as const)(
    "moves %s relative to %s (%s) without losing or duplicating cards",
    (id, targetId, placement, expected) => {
      const source = ["a", "b", "c", "d"];
      const next = reorderByTarget(
        source,
        { id, targetId, placement },
        (value) => value,
      );
      expect(next).toEqual(expected);
      expect(source).toEqual(["a", "b", "c", "d"]);
    },
  );
  it.each([
    { id: "a", targetId: "a", placement: "after" },
    { id: "missing", targetId: "b", placement: "before" },
    { id: "a", targetId: "missing", placement: "before" },
    { id: "a", targetId: "b", placement: "before" },
  ] as const)("does not save an invalid or unchanged order %j", (move) => {
    expect(reorderByTarget(["a", "b"], move, (value) => value)).toBeNull();
  });
  it("reapplies against current IDs after another device changes the order", () => {
    const layout = {
      ...DEFAULT_LAYOUT,
      views: [...DEFAULT_LAYOUT.views].reverse(),
    };
    const next = applyLayoutMove(layout, {
      kind: "view",
      id: "view-list",
      targetId: "view-board",
      placement: "before",
    });
    expect(next?.views.map((view) => view.id)).toEqual([
      "view-list",
      "view-board",
      "view-calendar",
    ]);
    expect(next?.summaryCards).toBe(layout.summaryCards);
  });
  it("summary reordering preserves the mobile theme, visibility and view configurations", () => {
    const layout = {
      ...DEFAULT_LAYOUT,
      theme: "dark" as const,
      summaryCards: ["all", "today", "completed"] as const,
    };
    const next = applyLayoutMove(
      { ...layout, summaryCards: [...layout.summaryCards] },
      {
        kind: "summary",
        id: "completed",
        targetId: "all",
        placement: "before",
      },
    );
    expect(next?.summaryCards).toEqual(["completed", "all", "today"]);
    expect(next?.theme).toBe("dark");
    expect(next?.views).toBe(layout.views);
    expect(next?.completedTaskVisibility).toBe(layout.completedTaskVisibility);
  });
});

describe("drag edge scrolling", () => {
  const viewport = { x: 0, y: 100, width: 390, height: 600 };
  it("scrolls near each edge and stays still in the middle", () => {
    expect(dragScrollStep({ x: 200, y: 101 }, viewport)).toBeLessThan(0);
    expect(dragScrollStep({ x: 200, y: 699 }, viewport)).toBeGreaterThan(0);
    expect(dragScrollStep({ x: 200, y: 400 }, viewport)).toBe(0);
  });
  it("does not scroll when the finger is over navigation or outside the page", () => {
    expect(dragScrollStep({ x: 200, y: 701 }, viewport)).toBe(0);
    expect(dragScrollStep({ x: 200, y: 99 }, viewport)).toBe(0);
    expect(dragScrollStep({ x: 400, y: 699 }, viewport)).toBe(0);
  });
});

describe("page scroll holds", () => {
  it("keeps the page still until every knob lets go", () => {
    let count = 0;
    count = nextPageScrollHolds(count, true);
    count = nextPageScrollHolds(count, true);
    expect(count).toBe(2);
    count = nextPageScrollHolds(count, false);
    expect(count > 0).toBe(true);
    count = nextPageScrollHolds(count, false);
    expect(count).toBe(0);
  });
  it("ignores a release without a hold", () => {
    expect(nextPageScrollHolds(0, false)).toBe(0);
  });
});

describe("drop preview while dragging", () => {
  it("says where the item will land before the finger lets go", () => {
    expect(dragHoverLabel(null)).toBe("移動先の上で指を離してください");
    expect(
      dragHoverLabel({ placement: "before", grid: false, label: "今日" }),
    ).toBe("「今日」の上へ移動");
    expect(
      dragHoverLabel({ placement: "after", grid: false, label: "今日" }),
    ).toBe("「今日」の下へ移動");
    expect(
      dragHoverLabel({ placement: "before", grid: true, label: "期限切れ" }),
    ).toBe("「期限切れ」の左へ移動");
    expect(
      dragHoverLabel({ placement: "after", grid: true, label: "期限切れ" }),
    ).toBe("「期限切れ」の右へ移動");
    // A board column takes the task in; there is no before or after.
    expect(
      dragHoverLabel({ placement: null, grid: false, label: "進行中" }),
    ).toBe("「進行中」へ移動");
    // Over the column the task is already in.
    expect(
      dragHoverLabel({
        placement: null,
        grid: false,
        label: "進行中",
        idle: true,
      }),
    ).toBe("元の場所です（離しても移動しません）");
    expect(dragHoverLabel({ placement: null, grid: false, label: "" })).toBe(
      "ここへ移動",
    );
  });

  it("marks the landing side on reordering targets and the empty spot left behind", () => {
    const drag = readFileSync(
      "apps/native/src/components/MobileDrag.tsx",
      "utf8",
    );
    expect(drag).toContain("testID={`mobile-drag-marker:$" + "{placement}`}");
    expect(drag).toContain('testID="mobile-drag-source"');
    expect(drag).toContain('borderStyle: "dashed"');
    expect(drag).toContain("{dragHoverLabel(hover)}");
    const view = readFileSync(
      "apps/native/src/components/TaskView.tsx",
      "utf8",
    );
    expect(view).toContain("reorder={{ grid: columnsForView(view.id) === 2 }}");
    const home = readFileSync("apps/native/src/app/index.tsx", "utf8");
    expect(home).toContain("reorder={{ grid: true }}");
  });
});
