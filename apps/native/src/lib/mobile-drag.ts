import type { Layout, SummaryCard } from "@taskroom/shared";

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

export type DragPlacement = "before" | "after";

export function dropPlacement(
  kind: DragKind,
  rect: DragRect,
  point: DragPoint,
  grid = kind === "summary",
): DragPlacement {
  // Summary cards always form a grid; view panels form a vertical list unless
  // a wide screen lays them out in two columns.
  const after = grid
    ? point.x >= rect.x + rect.width / 2
    : point.y >= rect.y + rect.height / 2;
  return after ? "after" : "before";
}

// The hint on the dragged card: what letting go here will do.
export function dragHoverLabel(
  hover: {
    placement: DragPlacement | null;
    grid: boolean;
    label: string;
    idle?: boolean;
  } | null,
) {
  if (!hover) return "移動先の上で指を離してください";
  if (hover.idle) return "元の場所です（離しても移動しません）";
  const name = hover.label ? `「${hover.label}」` : "ここ";
  if (!hover.placement) return `${name}へ移動`;
  const side = hover.grid
    ? hover.placement === "before"
      ? "左"
      : "右"
    : hover.placement === "before"
      ? "上"
      : "下";
  return `${name}の${side}へ移動`;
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
