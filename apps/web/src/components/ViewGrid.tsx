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
import { getEventCoordinates } from "@dnd-kit/utilities";
import {
  liveDropIndex,
  orderWithItemAt,
  reorderMove,
  sameMembers,
  sameOrder,
  type ViewConfig,
} from "@taskroom/shared";
import { GripVertical } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useRowFill } from "../lib/view-row-fill";
import { TaskCalendarDragProvider } from "./TaskCalendarDrag";

// The hint on the dragged panel. While it is dragged with the pointer, the
// other panels make room for it, so the page already shows the new order.
export function viewDragHint(
  keyboard: boolean,
  moved: boolean,
  disabled = false,
) {
  if (disabled) return "いまは並び替えできません。離すと元の並びのままです";
  if (keyboard) return "矢印キーで移動先を選び、Enter で確定";
  return moved
    ? "離すと、この位置に決まります"
    : "置きたい位置まで動かして、離してください";
}

interface LiveDrag {
  id: string;
  base: string[];
  ids: string[];
  point: { x: number; y: number };
  // The new order is being drawn; the panels are read again after.
  rendering: boolean;
  // The panels' height in the order the drag started from. The edge that
  // counts as "outside" never moves with the order shown, so the order
  // cannot flip back and forth at it.
  height: number;
  // Editing turned off during the drag: the saved order stays on screen.
  halted?: boolean;
}

const CHANGED_MESSAGE =
  "ほかの端末でビューが増えたか減ったため、並び替えを取りやめました。もう一度動かしてください。";

// Also said by the page when editing turns off between letting go and saving.
export const HALTED_MESSAGE =
  "編集できない状態になったため、元の並びに戻しました。編集できるようになってから、もう一度動かしてください。";

// Out of the panels, with some room around them. The bottom is the lowest
// the panels have reached during the drag, so a new order that makes them
// taller can still be reached, and one that makes them shorter does not move
// the edge under a still pointer. Panels that grow for another reason, such
// as tasks loading mid-drag, widen it as soon as they are seen.
function outsidePanels(
  point: { x: number; y: number },
  bounds: DOMRect,
  height: number,
) {
  return (
    point.x < bounds.left - 20 ||
    point.x > bounds.right + 20 ||
    point.y < bounds.top - 20 ||
    point.y > bounds.top + height + 20
  );
}

// Where the panels are now, with the lowest they have reached kept for the
// drag (see outsidePanels).
function reachPanels(current: LiveDrag, section: HTMLElement) {
  const bounds = section.getBoundingClientRect();
  current.height = Math.max(current.height, bounds.height);
  return bounds;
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
  children: (view: ViewConfig) => ReactNode;
}) {
  const [active, setActive] = useState<ViewConfig | null>(null);
  // Keyboard moves pick a panel with the arrow keys, not the pointer.
  const [keyboard, setKeyboard] = useState(false);
  // A pointer drag: the order it started from and the order shown now.
  const [base, setBase] = useState<string[] | null>(null);
  const [order, setOrder] = useState<string[] | null>(null);
  // The drag no longer reorders (editing turned off, or the views changed).
  const [halted, setHalted] = useState(false);
  const live = useRef<LiveDrag | null>(null);
  // The views as a keyboard move began, to tell whether another device
  // changed them before it was confirmed.
  const keyboardBase = useRef<string[] | null>(null);
  const grid = useRef<HTMLElement>(null);
  // Panels keep their heights while one is dragged.
  useRowFill(grid, active !== null);
  const viewsRef = useRef(views);
  viewsRef.current = views;
  const stopTracking = useRef<(() => void) | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 350, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  // Only keyboard moves pick a target panel; a pointer drag reorders live.
  const collision: CollisionDetection = (context) => {
    // A pointer drag without a starting point (none in practice) falls back
    // to picking a panel, so it still moves the view.
    if (context.pointerCoordinates && live.current) return [];
    // Keyboard coordinates select an actual panel, independent of its size.
    let best = Infinity,
      id: string | null = null;
    for (const container of context.droppableContainers) {
      // A panel that takes no drop is never picked.
      if (container.disabled) continue;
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
  };
  // The order with the dragged panel where the pointer is among the others,
  // read from where they are on screen now. The others keep their order
  // among themselves whatever the dragged one does, so the panels as last
  // drawn answer it even while a newer order is still being drawn.
  const orderAtPointer = (current: LiveDrag, section: HTMLElement) => {
    const { point } = current;
    // The columns as laid out now: the window may have been resized since
    // the drag began.
    const columns =
      getComputedStyle(section).gridTemplateColumns.split(" ").length;
    const others = [
      ...section.querySelectorAll<HTMLElement>(":scope > [data-view-id]"),
    ]
      // Only the panels of this drag's order: one added on another device
      // meanwhile takes no place in it.
      .filter(
        (panel) =>
          panel.dataset.viewId !== current.id &&
          current.ids.includes(panel.dataset.viewId ?? ""),
      )
      .map((panel) => {
        const rect = panel.getBoundingClientRect();
        // The width the panel is drawn at (one being resized shows its new
        // width before it is saved), else the saved one.
        const width =
          Number(panel.dataset.width) ||
          viewsRef.current.find((item) => item.id === panel.dataset.viewId)
            ?.width;
        return {
          rect: {
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
          },
          stacked: columns === 1 || !width || width >= columns,
        };
      });
    return orderWithItemAt(
      current.ids,
      current.id,
      liveDropIndex(point, others),
    );
  };
  // Puts the dragged panel where the pointer is among the others.
  const follow = () => {
    const current = live.current;
    const section = grid.current;
    if (!current || current.rendering || current.halted || !section) return;
    if (
      outsidePanels(
        current.point,
        reachPanels(current, section),
        current.height,
      )
    ) {
      // Outside the panels the drag puts the view back where it was, so
      // letting go there changes nothing.
      if (sameOrder(current.ids, current.base)) return;
      current.ids = [...current.base];
      current.rendering = true;
      setOrder(current.ids);
      return;
    }
    const next = orderAtPointer(current, section);
    if (sameOrder(next, current.ids)) return;
    current.ids = next;
    current.rendering = true;
    setOrder(next);
  };
  const followRef = useRef(follow);
  followRef.current = follow;
  // The panels have moved to the new order: follow the pointer from there.
  // On the next frame, never inside this update, so a change of order can
  // never chain into another one within the same render.
  useLayoutEffect(() => {
    if (!live.current?.rendering) return;
    live.current.rendering = false;
    // Panels grown taller by the new order widen the area that counts as
    // over them; it never shrinks during the drag.
    const height = grid.current?.getBoundingClientRect().height ?? 0;
    live.current.height = Math.max(live.current.height, height);
    const frame = requestAnimationFrame(() => followRef.current());
    return () => cancelAnimationFrame(frame);
  }, [order]);
  // Leaving the page mid-drag still takes the pointer listeners away.
  useEffect(() => () => stopTracking.current?.(), []);
  // Editing turned off mid-drag (offline, another save): the panels go back
  // to the saved order at once, as on the phone, and letting go saves nothing.
  useEffect(() => {
    const current = live.current;
    if (!disabled || !current || current.halted) return;
    current.halted = true;
    const moved = !sameOrder(current.ids, current.base);
    current.ids = [...current.base];
    setOrder(null);
    setHalted(true);
    if (moved) toast.error(HALTED_MESSAGE);
  }, [disabled]);
  // A view added or removed on another device mid-drag: the order being
  // dragged no longer covers the page, so the drag stops and says why.
  useEffect(() => {
    const current = live.current;
    if (!current || current.halted) return;
    if (
      sameMembers(
        views.map((view) => view.id),
        current.base,
      )
    )
      return;
    current.halted = true;
    current.ids = [...current.base];
    setOrder(null);
    setHalted(true);
    // Said even before the view moved: the drag itself stops, and the
    // preview says no reorder can be made now.
    toast.error(CHANGED_MESSAGE);
  }, [views]);
  const clear = () => {
    stopTracking.current?.();
    stopTracking.current = null;
    live.current = null;
    setActive(null);
    setBase(null);
    setOrder(null);
    setHalted(false);
  };
  const shown = order
    ? order.flatMap((id) => views.filter((view) => view.id === id))
    : views;
  // A view added or removed by another device mid-drag shows the saved order,
  // even when one went and another came.
  const sameViews = Boolean(
    order &&
      sameMembers(
        order,
        views.map((view) => view.id),
      ),
  );
  const displayed = sameViews ? shown : views;
  const moved = Boolean(
    sameViews && base && !halted && order && !sameOrder(order, base),
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={({ active, activatorEvent }) => {
        // Nothing from an earlier drag carries over, whatever ended it: its
        // state and its pointer listeners.
        stopTracking.current?.();
        stopTracking.current = null;
        live.current = null;
        setOrder(null);
        setHalted(false);
        setBase(null);
        const byKeyboard = activatorEvent instanceof KeyboardEvent;
        setKeyboard(byKeyboard);
        keyboardBase.current = byKeyboard ? views.map((view) => view.id) : null;
        setActive(views.find((view) => view.id === active.id) ?? null);
        const start = byKeyboard ? null : getEventCoordinates(activatorEvent);
        if (!start) return;
        const ids = views.map((view) => view.id);
        const section = grid.current;
        live.current = {
          id: String(active.id),
          base: ids,
          ids: [...ids],
          point: start,
          rendering: false,
          // A drag cannot start while editing is off; if one does, it keeps
          // the saved order.
          halted: disabled,
          height: section?.getBoundingClientRect().height ?? 0,
        };
        setBase(ids);
        // Follows the pointer itself, and page scrolling during the drag,
        // once per frame however often they fire.
        let frame = 0;
        const later = () => {
          if (frame) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            followRef.current();
          });
        };
        // A second finger on the page stops the reorder at once, as on the
        // phone: the views go back and letting go saves nothing.
        const stopTwoFingers = () => {
          if (!live.current || live.current.halted) return;
          live.current.halted = true;
          live.current.ids = [...live.current.base];
          setOrder(null);
          setHalted(true);
        };
        // Only the kind of input that started the drag moves it: a mouse on
        // a touch screen laptop does not move a touch drag, nor the reverse.
        const isTouch = (event: Event): event is TouchEvent =>
          typeof TouchEvent !== "undefined" && event instanceof TouchEvent;
        const byTouch = isTouch(activatorEvent);
        // The finger that started the drag: another one put down meanwhile
        // does not move the order.
        const finger = isTouch(activatorEvent)
          ? activatorEvent.changedTouches[0]?.identifier
          : undefined;
        // Two fingers already down when the drag began, or put down since
        // (seen as it moves or as it touches): the reorder stops, as on the
        // phone. Only a touch drag counts its fingers.
        const twoFingers = (event: MouseEvent | TouchEvent) => {
          if (!byTouch || !isTouch(event) || event.touches.length < 2)
            return false;
          stopTwoFingers();
          return true;
        };
        const track = (event: MouseEvent | TouchEvent) => {
          if (isTouch(event) !== byTouch) return;
          if (twoFingers(event)) return;
          const touch =
            finger === undefined || !isTouch(event)
              ? undefined
              : Array.from(event.touches).find(
                  (item) => item.identifier === finger,
                );
          if (finger !== undefined && !touch) return;
          const point = touch
            ? { x: touch.clientX, y: touch.clientY }
            : getEventCoordinates(event);
          if (!point || !live.current) return;
          live.current.point = point;
          later();
        };
        const scrolled = later;
        const touched = (event: TouchEvent) => {
          twoFingers(event);
        };
        // Where the pointer is let go, read before the drag ends (capture on
        // the window runs ahead of the drag library's own listeners), so a
        // fast flick out of the panels still counts as outside.
        const release = (event: MouseEvent | TouchEvent) => {
          if (!live.current || isTouch(event) !== byTouch) return;
          // Only the main button lets go of a mouse drag.
          if (!isTouch(event) && event.button !== 0) return;
          // A finger lifted while another is still down: whichever it was,
          // two fingers were down, so the drag saves nothing.
          // Two fingers lifted at once say so too.
          // The lifted finger itself never counts, should a browser still
          // list it as down.
          const lifted = isTouch(event)
            ? new Set(
                Array.from(event.changedTouches).map(
                  (touch) => touch.identifier,
                ),
              )
            : new Set<number>();
          if (
            isTouch(event) &&
            (Array.from(event.touches).some(
              (touch) => !lifted.has(touch.identifier),
            ) ||
              event.changedTouches.length > 1)
          ) {
            stopTwoFingers();
            return;
          }
          const point = getEventCoordinates(event);
          if (point) live.current.point = point;
        };
        window.addEventListener("mousemove", track);
        window.addEventListener("touchmove", track, { passive: true });
        window.addEventListener("scroll", scrolled, true);
        window.addEventListener("mouseup", release, true);
        window.addEventListener("touchend", release, true);
        window.addEventListener("touchstart", touched, true);
        stopTracking.current = () => {
          window.removeEventListener("mousemove", track);
          window.removeEventListener("touchmove", track);
          window.removeEventListener("scroll", scrolled, true);
          window.removeEventListener("mouseup", release, true);
          window.removeEventListener("touchend", release, true);
          window.removeEventListener("touchstart", touched, true);
          if (frame) cancelAnimationFrame(frame);
        };
      }}
      onDragCancel={clear}
      onDragEnd={({ active, over }) => {
        const current = live.current;
        // Where it was let go: out of the panels the view goes back where it
        // was; over them it takes the place under the pointer, read once
        // more there, even on the frame a new order is still being drawn.
        // Read before clear() takes the grid's drag state away.
        const section = grid.current;
        // The grid is always on the page while a drag goes on; without it
        // (never in practice) there is nothing to read the pointer against,
        // so the view stays where it was, as when let go out of the panels.
        const ids =
          !current || current.halted
            ? null
            : !section ||
                // reachPanels runs before current.height is read (arguments
                // go left to right), so the height judged by is the tallest
                // the grid has been, as while it was dragged.
                outsidePanels(
                  current.point,
                  reachPanels(current, section),
                  current.height,
                )
              ? current.base
              : orderAtPointer(current, section);
        clear();
        if (current?.halted) return;
        // Views added or removed on another device just before it was let go,
        // before the page could stop the drag for it: nothing is saved, and
        // it says why, as when they change mid-drag.
        if (
          current &&
          !sameMembers(
            views.map((view) => view.id),
            current.base,
          )
        ) {
          toast.error(CHANGED_MESSAGE);
          return;
        }
        if (disabled) {
          // Editing turned off as it was let go: a page that was about to
          // keep a new order says why it went back.
          // A keyboard move that picked another panel is stopped too, and
          // says so.
          if (
            (current && ids && !sameOrder(ids, current.base)) ||
            (!current && over && active.id !== over.id)
          )
            toast.error(HALTED_MESSAGE);
          return;
        }
        // A pointer drag saves the order on screen; a keyboard move (no
        // live order) saves the panel it picked, below.
        if (current && ids) {
          // Saved in the same update that ends the drag, so the panels stay
          // where they are on screen.
          const move = reorderMove(current.base, ids, current.id);
          // The view or its neighbour removed on another device meanwhile:
          // nothing to send.
          if (
            move &&
            views.some((view) => view.id === move.id) &&
            views.some((view) => view.id === move.targetId)
          )
            void onMove(move.id, move.targetId, move.placement).catch(
              () => undefined,
            );
          return;
        }
        if (!over || active.id === over.id) return;
        // A keyboard move whose views changed on another device meanwhile:
        // nothing is saved, and it says why, as for a pointer drag.
        const startedWith = keyboardBase.current;
        keyboardBase.current = null;
        if (
          startedWith &&
          !sameMembers(
            views.map((view) => view.id),
            startedWith,
          )
        ) {
          toast.error(CHANGED_MESSAGE);
          return;
        }
        void onMove(String(active.id), String(over.id)).catch(() => undefined);
      }}
    >
      <SortableContext
        items={displayed.map((view) => view.id)}
        strategy={() => null}
      >
        <TaskCalendarDragProvider>
          <section
            ref={grid}
            className="views-grid"
            aria-label="ビューの配置"
            aria-busy={saving}
          >
            {displayed.map((view) => children(view))}
          </section>
        </TaskCalendarDragProvider>
      </SortableContext>
      {createPortal(
        <DragOverlay zIndex={45} dropAnimation={null}>
          {active && (
            <div className="view-drag-preview">
              <GripVertical size={16} />
              <strong>{active.title}</strong>
              <span className={moved ? "view-drag-target-hint" : undefined}>
                {viewDragHint(keyboard, moved, disabled || halted)}
              </span>
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
