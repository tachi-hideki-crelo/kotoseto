import { type Layout, reorderMove, type SummaryCard } from "@taskroom/shared";

export type DragKind = "summary" | "view" | "task";
export interface DragItem {
  key: string;
  kind: DragKind;
  id: string;
  scope: string;
  label: string;
}
export interface DragPoint {
  x: number;
  y: number;
}
export interface DragRect extends DragPoint {
  width: number;
  height: number;
}
export interface DragTarget {
  key: string;
  kind: DragKind;
  scope: string;
  id: string;
  rect: DragRect;
}
export interface LayoutMove {
  kind: "summary" | "view";
  id: string;
  targetId: string;
  placement: "before" | "after";
}

export const LONG_PRESS_MS = 400;
export const MIN_DRAG_DISTANCE = 6;
// How long the other items take to make room for a dragged view or card.
export const LIVE_MOVE_MS = 160;
// Said when editing is off as a live reorder ends, mid-drag or as it is let
// go: the list is back in the saved order either way.
export const LIVE_REORDER_HALTED = {
  title: "並び替えを取りやめました",
  message:
    "編集できない状態になったため、元の並びに戻しました。編集できるようになってから、もう一度動かしてください。",
};
// Said when items were added or removed on another device during the drag.
export const LIVE_REORDER_CHANGED = {
  title: "並び替えを取りやめました",
  message:
    "ほかの端末で項目が増えたか減ったため、元の並びに戻しました。もう一度動かしてください。",
};

// PressEvent and PanResponder report positions relative to the React root.
// measure()'s page coordinates use the same space, including embedded roots.
export function measureDragRect(node: {
  measure: (
    callback: (
      x: number,
      y: number,
      width: number,
      height: number,
      pageX: number,
      pageY: number,
    ) => void,
  ) => void;
}): Promise<DragRect> {
  return new Promise((resolve) => {
    node.measure((_x, _y, width, height, pageX, pageY) =>
      resolve({ x: pageX, y: pageY, width, height }),
    );
  });
}

export function containsPoint(rect: DragRect, point: DragPoint) {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

// `visibleTop` is where the list comes out from under a header laid over it.
// Targets above it cannot be seen, so a point there accepts no drop.
export function dragTargetAt(
  item: DragItem,
  point: DragPoint,
  targets: readonly DragTarget[],
  visibleTop = Number.NEGATIVE_INFINITY,
): DragTarget | null {
  if (point.y < visibleTop) return null;
  return (
    targets.find(
      (target) =>
        target.kind === item.kind &&
        target.scope === item.scope &&
        (item.kind === "task" || target.id !== item.id) &&
        containsPoint(target.rect, point),
    ) ?? null
  );
}

// The hint on the dragged card: what letting go here will do.
export function dragHoverLabel(
  hover: { label: string; idle?: boolean; live?: boolean } | null,
) {
  if (hover?.live)
    return hover.idle
      ? "置きたい位置まで動かして、指を離してください"
      : "指を離すと、この位置に決まります";
  if (!hover) return "移動先の上で指を離してください";
  if (hover.idle) return "元の場所です（離しても移動しません）";
  return `${hover.label ? `「${hover.label}」` : "ここ"}へ移動`;
}

export function reorderByTarget<T>(
  items: readonly T[],
  move: Omit<LayoutMove, "kind">,
  idOf: (item: T) => string,
): T[] | null {
  if (move.id === move.targetId) return null;
  const source = items.find((item) => idOf(item) === move.id);
  if (!source || !items.some((item) => idOf(item) === move.targetId))
    return null;
  const next = items.filter((item) => idOf(item) !== move.id);
  const targetIndex = next.findIndex((item) => idOf(item) === move.targetId);
  next.splice(targetIndex + (move.placement === "after" ? 1 : 0), 0, source);
  return next.every((item, index) => item === items[index]) ? null : next;
}

export function applyLayoutMove(
  layout: Layout,
  move: LayoutMove,
): Layout | null {
  if (move.kind === "view") {
    const views = reorderByTarget(layout.views, move, (item) => item.id);
    return views ? { ...layout, views } : null;
  }
  const summaryCards = reorderByTarget<SummaryCard>(
    layout.summaryCards,
    move,
    (item) => item,
  );
  return summaryCards ? { ...layout, summaryCards } : null;
}

export function movedEnough(start: DragPoint, point: DragPoint) {
  return Math.hypot(point.x - start.x, point.y - start.y) >= MIN_DRAG_DISTANCE;
}

export interface LiftedTouch {
  identifier?: unknown;
  touches?: readonly { identifier?: unknown }[];
  changedTouches?: readonly { identifier?: unknown }[];
}

// Whether two fingers were down as one was lifted: another still down, or
// two lifted at once. The lifted finger itself never counts, whether or not
// the platform still lists it, and whether it names it as the event or among
// the fingers that changed.
// React Native always gives `touches` and `changedTouches` with a lifted
// finger; an event with neither says nothing of other fingers and counts as
// the one finger let go.
export function twoFingersLifting(touch: LiftedTouch) {
  const changed = touch.changedTouches ?? [];
  if (changed.length > 1) return true;
  const touches = touch.touches ?? [];
  // Neither the lifted finger nor the changed ones named: only a count of
  // more than one still listed says another is down.
  if (touch.identifier === undefined && !touch.changedTouches?.length)
    return touches.length > 1;
  // Fingers the platform gives no number (old Android): more listed as down
  // than were lifted means another is still down, whether or not the lifted
  // one is still listed.
  if (
    touches.some((other) => other.identifier === undefined) &&
    touches.length > Math.max(1, changed.length)
  )
    return true;
  // The lifted finger by its number. Only when no number is given at all is
  // an unnumbered finger the lifted one: with the lifted one numbered, a
  // finger still down without a number is another.
  const named = [
    touch.identifier,
    ...changed.map((item) => item.identifier),
  ].filter((id) => id !== undefined);
  const lifted = new Set(named.length ? named : [undefined]);
  return touches.some((other) => !lifted.has(other.identifier));
}

export function dragScrollStep(point: DragPoint, viewport: DragRect) {
  if (!containsPoint(viewport, point)) return 0;
  const edge = Math.min(64, viewport.height / 4);
  const topDistance = point.y - viewport.y;
  const bottomDistance = viewport.y + viewport.height - point.y;
  if (topDistance < edge) return -Math.ceil(18 * (1 - topDistance / edge));
  if (bottomDistance < edge) return Math.ceil(18 * (1 - bottomDistance / edge));
  return 0;
}

// How many controls (view scroll knobs) are holding the page still. Each hold
// is paired with one release; a stray release never goes below zero.
export function nextPageScrollHolds(count: number, held: boolean) {
  return Math.max(0, count + (held ? 1 : -1));
}

// The rectangle around all the given rectangles.
export function rectAround(rects: readonly DragRect[]): DragRect | undefined {
  if (!rects.length) return undefined;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function unionRect(
  a: DragRect | undefined,
  b: DragRect | undefined,
): DragRect | undefined {
  if (!a || !b) return a ?? b;
  return rectAround([a, b]);
}

// Within the list, with some room around it for a finger.
export function nearRect(rect: DragRect, point: DragPoint, margin = 20) {
  return (
    point.x >= rect.x - margin &&
    point.x <= rect.x + rect.width + margin &&
    point.y >= rect.y - margin &&
    point.y <= rect.y + rect.height + margin
  );
}

// The order a live reorder keeps when let go at `point`: out of the list's
// area the item goes back to where it was.
export function liveReleaseOrder(
  live: { base: readonly string[]; ids: readonly string[]; area?: DragRect },
  point: DragPoint,
): readonly string[] {
  return live.area && !nearRect(live.area, point) ? live.base : live.ids;
}

// A place measured at scroll offset `at`, moved to where it is at `offset`.
export function rectAtScroll(rect: DragRect, at: number, offset: number) {
  return { ...rect, y: rect.y - (offset - at) };
}

// The move to save when a live reorder is let go at `point`, or null when it
// leaves the order as it was (nothing moved, or let go out of the list).
export function liveReleaseMove(
  live: { base: readonly string[]; ids: readonly string[]; area?: DragRect },
  point: DragPoint,
  id: string,
) {
  return reorderMove(live.base, liveReleaseOrder(live, point), id);
}
