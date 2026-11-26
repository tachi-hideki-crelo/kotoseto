import {
  liveDropIndex,
  orderWithItemAt,
  type ReorderSlot,
  reorderMove,
  sameOrder,
} from "@taskroom/shared";
import { describe, expect, it } from "vitest";

// Panels in a vertical list, laid out from `top` with the given heights.
function column(heights: number[], top = 0, gap = 10) {
  const slots: ReorderSlot[] = [];
  let y = top;
  for (const height of heights) {
    slots.push({ rect: { x: 0, y, width: 300, height }, stacked: true });
    y += height + gap;
  }
  return slots;
}

describe("live reorder while dragging", () => {
  it("counts the items above the pointer in a vertical list", () => {
    const others = column([100, 300, 50]);
    expect(liveDropIndex({ x: 10, y: -20 }, others)).toBe(0);
    expect(liveDropIndex({ x: 10, y: 40 }, others)).toBe(0);
    expect(liveDropIndex({ x: 10, y: 60 }, others)).toBe(1);
    // Upper half of the tall panel: before it.
    expect(liveDropIndex({ x: 10, y: 200 }, others)).toBe(1);
    expect(liveDropIndex({ x: 10, y: 300 }, others)).toBe(2);
    expect(liveDropIndex({ x: 10, y: 900 }, others)).toBe(3);
  });

  it("uses left and right for items side by side", () => {
    const row = (y: number): ReorderSlot[] => [
      { rect: { x: 0, y, width: 100, height: 80 }, stacked: false },
      { rect: { x: 110, y, width: 100, height: 80 }, stacked: false },
    ];
    const others = [...row(0), ...row(90)];
    expect(liveDropIndex({ x: 30, y: 40 }, others)).toBe(0);
    expect(liveDropIndex({ x: 70, y: 40 }, others)).toBe(1);
    expect(liveDropIndex({ x: 190, y: 40 }, others)).toBe(2);
    expect(liveDropIndex({ x: 30, y: 120 }, others)).toBe(2);
    expect(liveDropIndex({ x: 190, y: 120 }, others)).toBe(4);
  });

  it("stays put once the others have made room, so the order does not flip back", () => {
    // Views a (100), b (300), c (50); dragging c (50 high) up over b.
    let order = ["a", "b", "c"];
    const point = { x: 10, y: 150 };
    const layout = (ids: string[]) => {
      const heights: Record<string, number> = { a: 100, b: 300, c: 50 };
      return column(ids.map((id) => heights[id] as number));
    };
    const others = (ids: string[]) =>
      layout(ids).filter((_slot, index) => ids[index] !== "c");
    order = orderWithItemAt(order, "c", liveDropIndex(point, others(order)));
    expect(order).toEqual(["a", "c", "b"]);
    // Measured again after b moved down by c's height: still before b.
    expect(
      orderWithItemAt(order, "c", liveDropIndex(point, others(order))),
    ).toEqual(["a", "c", "b"]);
  });

  it("puts the item back at its place among the others", () => {
    expect(orderWithItemAt(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(orderWithItemAt(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
    expect(orderWithItemAt(["a", "b", "c"], "a", 9)).toEqual(["b", "c", "a"]);
    expect(orderWithItemAt(["a", "b"], "x", 0)).toEqual(["a", "b"]);
    expect(sameOrder(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameOrder(["a", "b"], ["b", "a"])).toBe(false);
  });

  it("names the move by the new neighbour, or none when nothing moved", () => {
    expect(reorderMove(["a", "b", "c"], ["a", "b", "c"], "a")).toBeNull();
    expect(reorderMove(["a", "b", "c"], ["a", "c", "b"], "c")).toEqual({
      id: "c",
      targetId: "a",
      placement: "after",
    });
    // An id that is not in the list, or a list of one, has no neighbour.
    expect(reorderMove(["a", "b"], ["b", "a"], "x")).toBeNull();
    expect(reorderMove(["a"], ["b"], "b")).toBeNull();
    expect(reorderMove(["a", "b", "c"], ["c", "a", "b"], "c")).toEqual({
      id: "c",
      targetId: "a",
      placement: "before",
    });
  });
});
