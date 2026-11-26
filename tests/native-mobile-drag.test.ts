import { readFileSync } from "node:fs";
import { DEFAULT_LAYOUT, sameMembers } from "@taskroom/shared";
import { describe, expect, it } from "vitest";
import {
  applyLayoutMove,
  containsPoint,
  type DragItem,
  type DragTarget,
  dragHoverLabel,
  dragScrollStep,
  dragTargetAt,
  liveReleaseMove,
  liveReleaseOrder,
  measureDragRect,
  movedEnough,
  nearRect,
  nextPageScrollHolds,
  rectAround,
  rectAtScroll,
  reorderByTarget,
  twoFingersLifting,
  unionRect,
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
  it("saves nothing when the view or its new neighbour was removed on another device", () => {
    for (const move of [
      { id: "view-list", targetId: "view-gone" },
      { id: "view-gone", targetId: "view-list" },
    ])
      expect(
        applyLayoutMove(DEFAULT_LAYOUT, {
          kind: "view",
          ...move,
          placement: "after",
        }),
      ).toBeNull();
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
  it("says what letting go will do", () => {
    expect(dragHoverLabel(null)).toBe("移動先の上で指を離してください");
    // A board column takes the task in.
    expect(dragHoverLabel({ label: "進行中" })).toBe("「進行中」へ移動");
    // Over the column the task is already in.
    expect(dragHoverLabel({ label: "進行中", idle: true })).toBe(
      "元の場所です（離しても移動しません）",
    );
    expect(dragHoverLabel({ label: "" })).toBe("ここへ移動");
    // A view or a card: the list already shows the new order.
    expect(dragHoverLabel({ label: "", live: true, idle: true })).toBe(
      "置きたい位置まで動かして、指を離してください",
    );
    expect(dragHoverLabel({ label: "", live: true, idle: false })).toBe(
      "指を離すと、この位置に決まります",
    );
  });

  it("reorders views and cards while they are dragged and keeps the spot it will take", () => {
    const drag = readFileSync(
      "apps/native/src/components/MobileDrag.tsx",
      "utf8",
    );
    expect(drag).not.toContain("ここに移動");
    expect(drag).not.toContain("mobile-drag-marker");
    expect(drag).toContain('testID="mobile-drag-source"');
    expect(drag).toContain('borderStyle: "dashed"');
    expect(drag).toContain("{dragHoverLabel(hover)}");
    expect(drag).toContain("liveDropIndex(current.point, others)");
    expect(drag).toContain("group.onCommit(move)");
    // Out of the list the item goes back; losing editing mid-drag says so.
    expect(drag).toContain("!nearRect(live.area, current.point)");
    expect(drag).toContain("drag?.abandon()");
    const view = readFileSync(
      "apps/native/src/components/TaskView.tsx",
      "utf8",
    );
    expect(view).toContain("reorder={{ grid: columnsForView(view.id) === 2 }}");
    const home = readFileSync("apps/native/src/app/index.tsx", "utf8");
    expect(home).toContain("reorder={{ grid: true }}");
    expect(home).toContain('useDragOrder(\n    "view",');
    expect(home).toContain('useDragOrder(\n    "summary",');
  });
});

describe("live reorder area on the phone", () => {
  const area = { x: 0, y: 100, width: 300, height: 400 };

  it("spans the items and only grows", () => {
    expect(rectAround([])).toBeUndefined();
    expect(
      rectAround([
        { x: 0, y: 100, width: 140, height: 80 },
        { x: 160, y: 100, width: 140, height: 120 },
        { x: 0, y: 230, width: 140, height: 80 },
      ]),
    ).toEqual({ x: 0, y: 100, width: 300, height: 210 });
    expect(unionRect(undefined, area)).toEqual(area);
    expect(unionRect(area, undefined)).toEqual(area);
    // A 2-column grid that got taller reaches further; a shorter one keeps
    // the area it had.
    expect(unionRect(area, { x: 0, y: 100, width: 300, height: 450 })).toEqual({
      x: 0,
      y: 100,
      width: 300,
      height: 450,
    });
    expect(unionRect(area, { x: 0, y: 100, width: 300, height: 300 })).toEqual(
      area,
    );
  });

  it("counts a finger just around the list as inside", () => {
    expect(nearRect(area, { x: 150, y: 300 })).toBe(true);
    expect(nearRect(area, { x: -20, y: 80 })).toBe(true);
    expect(nearRect(area, { x: 150, y: 520 })).toBe(true);
    expect(nearRect(area, { x: 150, y: 521 })).toBe(false);
    expect(nearRect(area, { x: 321, y: 300 })).toBe(false);
  });

  it("keeps the order on screen inside the list and the old one outside", () => {
    const live = { base: ["a", "b", "c"], ids: ["b", "a", "c"], area };
    expect(liveReleaseOrder(live, { x: 150, y: 300 })).toEqual(["b", "a", "c"]);
    // Out of the list, even while the list was still being measured.
    expect(liveReleaseOrder(live, { x: 150, y: 700 })).toEqual(["a", "b", "c"]);
    // Not measured yet: the order on screen.
    expect(
      liveReleaseOrder({ base: live.base, ids: live.ids }, { x: 0, y: 9999 }),
    ).toEqual(["b", "a", "c"]);
  });

  it("saves the move on screen only when let go inside the list", () => {
    const live = { base: ["a", "b", "c"], ids: ["b", "a", "c"], area };
    expect(liveReleaseMove(live, { x: 150, y: 300 }, "b")).toEqual({
      id: "b",
      targetId: "a",
      placement: "before",
    });
    expect(liveReleaseMove(live, { x: 150, y: 700 }, "b")).toBeNull();
    expect(
      liveReleaseMove({ ...live, ids: live.base }, { x: 150, y: 300 }, "b"),
    ).toBeNull();
  });

  it("tells when items were added or removed, not just reordered", () => {
    expect(sameMembers(["a", "b", "c"], ["c", "a", "b"])).toBe(true);
    expect(sameMembers(["a", "b", "c"], ["a", "b"])).toBe(false);
    // One gone and another added: the same count, other items.
    expect(sameMembers(["a", "b", "c"], ["a", "b", "d"])).toBe(false);
  });

  it("moves a place measured earlier by the scroll since", () => {
    const rect = { x: 0, y: 200, width: 300, height: 80 };
    expect(rectAtScroll(rect, 40, 40)).toEqual(rect);
    expect(rectAtScroll(rect, 40, 100)).toEqual({ ...rect, y: 140 });
    expect(rectAtScroll(rect, 100, 40)).toEqual({ ...rect, y: 260 });
  });
});

describe("letting go with two fingers on the phone", () => {
  it("ends the drag when one finger lifts and another stays down", () => {
    expect(
      twoFingersLifting({
        identifier: 1,
        touches: [{ identifier: 2 }],
        changedTouches: [{ identifier: 1 }],
      }),
    ).toBe(true);
  });
  it("ends the drag when two fingers lift at once and none is listed as down", () => {
    expect(
      twoFingersLifting({
        identifier: 1,
        touches: [],
        changedTouches: [{ identifier: 1 }, { identifier: 2 }],
      }),
    ).toBe(true);
    // Old Android: no identifiers at all.
    expect(twoFingersLifting({ touches: [], changedTouches: [{}, {}] })).toBe(
      true,
    );
  });
  it("ends the drag on old Android when another finger is still listed as down", () => {
    // The lifted finger still listed, and another one.
    expect(twoFingersLifting({ touches: [{}, {}], changedTouches: [{}] })).toBe(
      true,
    );
    expect(twoFingersLifting({ touches: [{}, {}] })).toBe(true);
  });
  it("sees an unnumbered finger still down when the lifted one is numbered", () => {
    expect(
      twoFingersLifting({ touches: [{}], changedTouches: [{ identifier: 1 }] }),
    ).toBe(true);
    expect(twoFingersLifting({ identifier: 1, touches: [{}] })).toBe(true);
  });
  it("lets go normally with the one finger, listed or not", () => {
    expect(
      twoFingersLifting({
        identifier: 1,
        touches: [{ identifier: 1 }],
        changedTouches: [{ identifier: 1 }],
      }),
    ).toBe(false);
    expect(twoFingersLifting({ identifier: 1, touches: [] })).toBe(false);
    // Old Android, one finger: listed or not, it is the one lifted.
    expect(twoFingersLifting({ touches: [{}], changedTouches: [{}] })).toBe(
      false,
    );
    expect(twoFingersLifting({ touches: [{}] })).toBe(false);
    // Nothing named but the fingers still down, the lifted one among them.
    expect(twoFingersLifting({ touches: [{ identifier: 1 }] })).toBe(false);
    expect(
      twoFingersLifting({ touches: [{ identifier: 1 }], changedTouches: [] }),
    ).toBe(false);
    expect(
      twoFingersLifting({ touches: [{ identifier: 1 }, { identifier: 2 }] }),
    ).toBe(true);
    expect(twoFingersLifting({})).toBe(false);
  });
});
