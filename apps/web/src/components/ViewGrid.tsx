import {
  type CollisionDetection,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import type { ViewConfig } from "@taskroom/shared";
import { GripVertical } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRowFill } from "../lib/view-row-fill";
import { TaskCalendarDragProvider } from "./TaskCalendarDrag";

type Side = "before" | "after";
// "row" when the panels sit side by side, so before/after means left/right.
type Axis = "column" | "row";
type Target = { id: string; side: Side; axis: Axis };
// The hint on the dragged panel: what letting go will do.
export function viewDropLabel(target: Target | null, title?: string) {
  if (!target || !title) return "移動先のビューに重ねてください";
  const side =
    target.axis === "row"
      ? target.side === "before"
        ? "左"
        : "右"
      : target.side === "before"
        ? "上"
        : "下";
  return `「${title}」の${side}へ移動`;
}
export default function ViewGrid({
  views,
  disabled,
  saving,
  onMove,
  children,
}: {
  views: ViewConfig[];
  disabled: boolean;
  saving: boolean;
  onMove: (
    active: string,
    target: string,
    side?: "before" | "after",
  ) => Promise<void>;
  children: (view: ViewConfig, side?: Side, axis?: Axis) => ReactNode;
}) {
  const [active, setActive] = useState<ViewConfig | null>(null);
  // Keyboard moves pick a panel with the arrow keys, not the pointer.
  const [keyboard, setKeyboard] = useState(false);
  const grid = useRef<HTMLElement>(null);
  // Panels keep their heights while one is dragged.
  useRowFill(grid, active !== null);
  const [target, setTarget] = useState<Target | null>(null);
  const targetRef = useRef<Target | null>(null);
  const initialGrid = useRef<{ left: number; top: number } | null>(null);
  const originalRects = useRef(
    new Map<
      string,
      {
        left: number;
        top: number;
        right: number;
        bottom: number;
        width: number;
        height: number;
      }
    >(),
  );
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 350, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const collision: CollisionDetection = (context) => {
    if (!context.pointerCoordinates) {
      // Keyboard coordinates select an actual panel, independent of its size.
      let best = Infinity,
        id: string | null = null;
      for (const container of context.droppableContainers) {
        const rect = context.droppableRects.get(container.id);
        if (!rect) continue;
        const distance = Math.hypot(
          rect.left - context.collisionRect.left,
          rect.top - context.collisionRect.top,
        );
        if (distance < best) {
          best = distance;
          id = String(container.id);
        }
      }
      return id ? [{ id }] : [];
    }
    if (!originalRects.current.size) {
      for (const [id, rect] of context.droppableRects)
        originalRects.current.set(String(id), {
          ...rect,
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        });
    }
    const point = context.pointerCoordinates;
    const grid = context.droppableContainers.find(
      (container) => container.id === context.active.id,
    )?.node.current?.parentElement;
    const bounds = grid?.getBoundingClientRect();
    if (
      !bounds ||
      point.x < bounds.left - 20 ||
      point.x > bounds.right + 20 ||
      point.y < bounds.top - 20 ||
      point.y > bounds.bottom + 20
    ) {
      targetRef.current = null;
      return [];
    }
    initialGrid.current ??= { left: bounds.left, top: bounds.top };
    const dx = bounds.left - initialGrid.current.left,
      dy = bounds.top - initialGrid.current.top;
    const source = originalRects.current.get(String(context.active.id));
    if (
      source &&
      point.x >= source.left + dx &&
      point.x <= source.right + dx &&
      point.y >= source.top + dy &&
      point.y <= source.bottom + dy
    ) {
      targetRef.current = null;
      return [{ id: context.active.id }];
    }
    let best = Infinity,
      selected: Target | null = null;
    for (const container of context.droppableContainers) {
      if (container.id === context.active.id || container.disabled) continue;
      const original = originalRects.current.get(String(container.id));
      if (!original) continue;
      const rect = {
        ...original,
        left: original.left + dx,
        right: original.right + dx,
        top: original.top + dy,
        bottom: original.bottom + dy,
      };
      const distance = Math.hypot(
        Math.max(rect.left - point.x, 0, point.x - rect.right),
        Math.max(rect.top - point.y, 0, point.y - rect.bottom),
      );
      if (distance >= best) continue;
      best = distance;
      const parent = container.node.current?.parentElement;
      const columns = parent
        ? getComputedStyle(parent).gridTemplateColumns.split(" ").length
        : 1;
      const item = views.find((view) => view.id === container.id);
      const vertical = columns === 1 || (item && item.width >= columns);
      const before =
        point.y < rect.top ||
        (point.y <= rect.bottom &&
          (vertical
            ? point.y < rect.top + rect.height / 2
            : point.x < rect.left + rect.width / 2));
      selected = {
        id: String(container.id),
        side: before ? "before" : "after",
        axis: vertical ? "column" : "row",
      };
    }
    targetRef.current = selected;
    return selected ? [{ id: selected.id }] : [];
  };
  const clear = () => {
    setActive(null);
    setTarget(null);
    targetRef.current = null;
    originalRects.current.clear();
    initialGrid.current = null;
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={({ active, activatorEvent }) => {
        setKeyboard(activatorEvent instanceof KeyboardEvent);
        originalRects.current.clear();
        initialGrid.current = null;
        setActive(views.find((view) => view.id === active.id) ?? null);
      }}
      onDragMove={() => {
        const next = targetRef.current;
        setTarget((current) =>
          current?.id === next?.id &&
          current?.side === next?.side &&
          current?.axis === next?.axis
            ? current
            : next,
        );
      }}
      onDragCancel={clear}
      onDragEnd={({ active, over, activatorEvent }) => {
        const destination = targetRef.current;
        clear();
        if (disabled || !over || active.id === over.id) return;
        void onMove(
          String(active.id),
          String(over.id),
          "clientX" in activatorEvent || "touches" in activatorEvent
            ? destination?.side
            : undefined,
        ).catch(() => undefined);
      }}
    >
      <SortableContext
        items={views.map((view) => view.id)}
        strategy={() => null}
      >
        <TaskCalendarDragProvider>
          <section
            ref={grid}
            className="views-grid"
            aria-label="ビューの配置"
            aria-busy={saving}
          >
            {views.map((view) =>
              target?.id === view.id
                ? children(view, target.side, target.axis)
                : children(view),
            )}
          </section>
        </TaskCalendarDragProvider>
      </SortableContext>
      {createPortal(
        <DragOverlay zIndex={45} dropAnimation={null}>
          {active && (
            <div className="view-drag-preview">
              <GripVertical size={16} />
              <strong>{active.title}</strong>
              <span className={target ? "view-drag-target-hint" : undefined}>
                {keyboard
                  ? "矢印キーで移動先を選び、Enter で確定"
                  : viewDropLabel(
                      target,
                      views.find((view) => view.id === target?.id)?.title,
                    )}
              </span>
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
