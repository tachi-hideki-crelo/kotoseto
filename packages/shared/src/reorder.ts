// Live reordering while a view panel or summary card is dragged: the other
// items make room under the pointer before it is let go, and letting go keeps
// the order on screen. The web and the phone share these steps.

export interface ReorderRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReorderSlot {
  rect: ReorderRect;
  // A full-width item in a vertical list: its upper half puts the dragged item
  // before it. A side-by-side item uses its left half instead.
  stacked: boolean;
}

// How many of the other items (not the dragged one) come before the pointer,
// in reading order: rows above the pointer, then items to its left in the same
// row. Items shift by the dragged item's place as the order changes, but never
// across the pointer, so the answer stays put while the pointer holds still.
export function liveDropIndex(
  point: { x: number; y: number },
  others: readonly ReorderSlot[],
) {
  let index = 0;
  for (const { rect, stacked } of others) {
    if (point.y > rect.y + rect.height) index++;
    else if (
      point.y >= rect.y &&
      (stacked
        ? point.y > rect.y + rect.height / 2
        : point.x > rect.x + rect.width / 2)
    )
      index++;
  }
  return index;
}

// The order with `id` taken out and put back at `index` among the others.
export function orderWithItemAt(
  ids: readonly string[],
  id: string,
  index: number,
): string[] {
  if (!ids.includes(id)) return [...ids];
  const others = ids.filter((item) => item !== id);
  const at = Math.max(0, Math.min(others.length, index));
  others.splice(at, 0, id);
  return others;
}

export function sameOrder(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

// The same items, in any order: nothing was added or removed.
export function sameMembers(a: readonly string[], b: readonly string[]) {
  return sameOrder([...a].sort(), [...b].sort());
}

// The move that turns `before` into `after` when only `id` changed place,
// named by its new neighbour. Null when nothing moved.
export function reorderMove(
  before: readonly string[],
  after: readonly string[],
  id: string,
): { id: string; targetId: string; placement: "before" | "after" } | null {
  if (sameOrder(before, after)) return null;
  const index = after.indexOf(id);
  if (index < 0 || after.length < 2) return null;
  return index > 0
    ? { id, targetId: after[index - 1] as string, placement: "after" }
    : { id, targetId: after[1] as string, placement: "before" };
}
