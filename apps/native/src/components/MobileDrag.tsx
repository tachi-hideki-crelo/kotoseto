import {
  liveDropIndex,
  orderWithItemAt,
  sameMembers,
  sameOrder,
} from "@taskroom/shared";
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  Animated,
  LayoutAnimation,
  PanResponder,
  Pressable,
  type PressableProps,
  ScrollView,
  type ScrollViewInstance,
  type ScrollViewProps,
  StyleSheet,
  Text,
  View,
  type ViewInstance,
  type ViewProps,
} from "react-native";
import {
  type DragItem,
  type DragKind,
  type DragPoint,
  type DragRect,
  type DragTarget,
  dragHoverLabel,
  dragScrollStep,
  dragTargetAt,
  LIVE_MOVE_MS,
  LIVE_REORDER_CHANGED,
  LIVE_REORDER_HALTED,
  type LiftedTouch,
  LONG_PRESS_MS,
  liveReleaseMove,
  liveReleaseOrder,
  measureDragRect,
  movedEnough,
  nearRect,
  nextPageScrollHolds,
  rectAround,
  rectAtScroll,
  twoFingersLifting,
  unionRect,
} from "../lib/mobile-drag";
import { useAppColors } from "../lib/theme";

// A target that reorders (a view panel or a summary card) makes room for the
// dragged item while it moves: the list shows the new order before letting go.
// `grid` is true when the items sit side by side, so left and right count.
export interface DragReorder {
  grid: boolean;
}
export type ReorderCommit = (move: {
  id: string;
  targetId: string;
  placement: "before" | "after";
}) => void;
interface OrderGroup {
  ids: () => readonly string[];
  onCommit: ReorderCommit;
}
interface LiveOrder {
  kind: DragKind;
  scope: string;
  ids: string[];
}
interface TargetRegistration extends Omit<DragTarget, "rect"> {
  node: ViewInstance;
  label?: string;
  reorder?: DragReorder;
  // False when dropping this item here would change nothing.
  accepts?: (item: DragItem) => boolean;
  enabled: () => boolean;
  onDrop?: (item: DragItem, point: DragPoint, target: DragTarget) => void;
}
interface DragHover {
  key: string;
  label: string;
  // Over the place the item already is: letting go changes nothing.
  idle: boolean;
  // A live reorder: the list itself shows where the item goes.
  live?: boolean;
}
interface ScrollControl {
  node: ScrollViewInstance;
  rect: DragRect;
  offset: number;
  max: number;
}
interface DragSession {
  item: DragItem;
  start: DragPoint;
  point: DragPoint;
  targets: DragTarget[];
  ready: boolean;
  // Set for an item whose list reorders while it is dragged.
  live?: {
    base: string[];
    ids: string[];
    // The list is moving to the new order; its places are measured after.
    measuring: boolean;
    // The measure that waits for the list to settle after a move.
    timer?: ReturnType<typeof setTimeout>;
    // Counts the moves: a measure started before a later move is dropped.
    move: number;
    // Where the items were when the drag started, kept in step with
    // scrolling. Outside it the item goes back to where it was. It never
    // moves with the order shown, so the order cannot flip at its edge.
    area?: DragRect;
    // Out of the area for the first time since the finger was last in it:
    // the items are measured again before the order goes back, in case they
    // grew for another reason (tasks loading). "checking" while the measure
    // runs, "checked" once it answered.
    recheck?: "checking" | "checked";
    // An item resized before the drag's first places were in: they are
    // measured once more as soon as they are.
    resizedEarly?: boolean;
  };
}
interface DragContextValue {
  sourceKey: string | null;
  hover: DragHover | null;
  liveOrder: LiveOrder | null;
  registerOrder: (
    kind: DragKind,
    scope: string,
    group: OrderGroup,
  ) => () => void;
  isActive: (key: string) => boolean;
  start: (item: DragItem, point: DragPoint, node: ViewInstance) => void;
  // The dragged item's handle went away.
  lose: () => void;
  abandon: () => void;
  register: (target: TargetRegistration) => () => void;
  scroll: (control: ScrollControl | null) => void;
  scrollOffset: (offset: number) => void;
  // A reordering item changed its size or place (a view resized on another
  // device, tasks loaded into it).
  resized: (key: string) => void;
}
const DragContext = createContext<DragContextValue | null>(null);
// Separate from DragContext, which changes on every hovered target.
const DragActiveContext = createContext(false);
// True while a control inside the page (a view's scroll knob) holds the
// finger, so the page itself must not scroll under it. Each hold(true) must be
// paired with one hold(false).
const PageScrollHeldContext = createContext(false);
const PageScrollHoldContext = createContext<(held: boolean) => void>(() => {});
// A place on screen, or null when it fails to measure or never answers in a
// short wait (a view taken off screen may never answer). A measure that never
// answers is simply left behind: nothing waits on it any more.
async function measureWithin(node: Parameters<typeof measureDragRect>[0]) {
  let wait: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      measureDragRect(node).catch(() => null),
      new Promise<null>((resolve) => {
        wait = setTimeout(() => resolve(null), LIVE_MOVE_MS * 2);
      }),
    ]);
  } finally {
    clearTimeout(wait);
  }
}

export function MobileDragProvider({ children }: PropsWithChildren) {
  const colors = useAppColors();
  const root = useRef<ViewInstance>(null);
  const targets = useRef(new Map<string, TargetRegistration>());
  const groups = useRef(new Map<string, OrderGroup>());
  const scrollControl = useRef<ScrollControl | null>(null);
  const session = useRef<DragSession | null>(null);
  const offset = useRef(new Animated.ValueXY()).current;
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const [hover, setHover] = useState<DragHover | null>(null);
  const [liveOrder, setLiveOrder] = useState<LiveOrder | null>(null);
  const updateLater = useRef(() => {});
  // Set below: measures a live reorder's items again (an item drawn since).
  const remeasureLater = useRef(() => {});
  // Ends a live reorder whose list gained or lost items on another device,
  // and says so unless `quiet` (the list went away with its screen).
  const stopChanged = useRef((_quiet: boolean) => {});
  // How the dragged item's list stands against the drag's start: its items
  // added or removed ("changed"), the list itself gone with its screen
  // ("gone"), or neither (null).
  const listChange = useCallback((current: DragSession) => {
    const live = current.live;
    if (!live) return null;
    const group = groups.current.get(
      orderKey(current.item.kind, current.item.scope),
    );
    // A list with no items left went away with what it showed (signed out,
    // the workspace reloading), not changed on another device.
    const ids = group?.ids() ?? [];
    if (!group || !ids.length) return "gone";
    return sameMembers(ids, live.base) ? null : "changed";
  }, []);
  // Several controls may hold the page at once; it scrolls again when all let go.
  const [pageScrollHolds, setPageScrollHolds] = useState(0);
  const holdPageScroll = useCallback(
    (held: boolean) =>
      setPageScrollHolds((count) => nextPageScrollHolds(count, held)),
    [],
  );
  const [preview, setPreview] = useState<{
    label: string;
    x: number;
    y: number;
    width: number;
  } | null>(null);

  const targetAt = useCallback(
    (current: DragSession) =>
      dragTargetAt(
        current.item,
        current.point,
        current.targets,
        scrollControl.current?.rect.y,
      ),
    [],
  );
  // Measures the items of a live reorder where they are now, after `delay`
  // (the list settling after a move), then follows the finger from there.
  // A later move drops it.
  const measureAgain = useCallback(
    (
      current: DragSession,
      live: NonNullable<DragSession["live"]>,
      delay: number,
    ) => {
      // Every measure is a move of its own: one started later (a new order,
      // another measure) makes this one stale.
      live.measuring = true;
      const move = ++live.move;
      const settled = () => session.current === current && live.move === move;
      // A measure still pending for an earlier order is replaced.
      if (live.timer) clearTimeout(live.timer);
      live.timer = setTimeout(() => {
        live.timer = undefined;
        if (!settled()) return;
        // The items of the list as registered now: one that appeared since
        // the drag began takes its place too, one removed has none.
        const { kind, scope } = current.item;
        const registrations = [...targets.current.values()].filter(
          (target) =>
            target.kind === kind && target.scope === scope && target.enabled(),
        );
        void Promise.all(
          registrations.map(async (registration) => {
            const known = current.targets.find(
              (target) => target.key === registration.key,
            );
            // A view taken off screen may never answer: keep the place it
            // had (already kept in step with scrolling) after a short wait.
            const rect = await measureWithin(registration.node);
            // The scroll the answer was measured at: a scroll after it
            // moves the item once more.
            const at = scrollControl.current?.offset ?? 0;
            // On a timeout, a copy of the place as of now: later scrolls
            // move the copy only through the step below, once. A new item
            // that never answered has no place yet.
            const place = rect ?? (known && { ...known.rect });
            if (!place) return [];
            const { key, id } = registration;
            return [{ key, kind, scope, id, rect: place, at }];
          }),
        )
          .then((measured) => {
            if (!settled()) return;
            // None answered (the list turning uneditable as it was measured,
            // which ends the drag next): the places it had stay.
            if (!measured.flat().length) return;
            const offset = scrollControl.current?.offset ?? 0;
            current.targets = measured.flat().map(({ at, ...target }) => ({
              ...target,
              rect: rectAtScroll(target.rect, at, offset),
            }));
            // A grid whose rows change height with the order: the list may
            // now reach further. The area only grows, so its edge cannot
            // flip the order back and forth.
            live.area = unionRect(
              live.area,
              rectAround(current.targets.map((target) => target.rect)),
            );
          })
          // A failed measure keeps the places it had; the drag goes on.
          .catch(() => {})
          .finally(() => {
            if (!settled()) return;
            live.measuring = false;
            if (live.recheck === "checking") live.recheck = "checked";
            updateLater.current();
          });
      }, delay);
    },
    [],
  );
  // The other items of a live reorder where they were last measured. An
  // item removed meanwhile (another device) no longer takes a place.
  const othersOf = useCallback(
    (current: DragSession) =>
      current.targets.flatMap((target) => {
        const registration = targets.current.get(target.key);
        return target.key === current.item.key || !registration
          ? []
          : [{ rect: target.rect, stacked: !registration.reorder?.grid }];
      }),
    [],
  );
  const updateTarget = useCallback(() => {
    const current = session.current;
    if (current?.live) {
      const live = current.live;
      const showHint = () => {
        // Out of the list, letting go puts the item back.
        const idle = sameOrder(
          liveReleaseOrder(live, current.point),
          live.base,
        );
        setHover((previous) =>
          previous?.live && previous.idle === idle
            ? previous
            : { key: "", label: "", idle, live: true },
        );
      };
      // Items added or removed on another device: the list shows as saved,
      // so the drag ends instead of saving an order never on screen. Seen
      // even while the drag's first places are still being measured.
      const change = listChange(current);
      if (change) {
        stopChanged.current(change === "gone");
        return;
      }
      // Still measuring the drag's first places: no preview shows yet, so
      // there is no hint to give.
      if (!current.ready) return;
      // Out of the list, letting go changes nothing: the order goes back,
      // even while the list is still being measured after a move. The first
      // time out, only once the items are measured where they are now.
      const outside = Boolean(live.area && !nearRect(live.area, current.point));
      if (!outside) live.recheck = undefined;
      else if (!live.recheck) {
        // First out of the area: measure the items where they are now first.
        // A measure already under way (after a move) answers for it.
        live.recheck = "checking";
        if (!live.measuring) measureAgain(current, live, 0);
        showHint();
        return;
      }
      // A point under the header over the list keeps the order it has.
      if (
        (live.measuring && (!outside || live.recheck === "checking")) ||
        // Out of the list (under the header too) still puts it back below.
        (!outside &&
          current.point.y <
            (scrollControl.current?.rect.y ?? Number.NEGATIVE_INFINITY))
      ) {
        showHint();
        return;
      }
      // An item removed meanwhile (another device) no longer takes a place.
      const others = othersOf(current);
      const next = outside
        ? live.base
        : orderWithItemAt(
            live.ids,
            current.item.id,
            liveDropIndex(current.point, others),
          );
      if (!sameOrder(next, live.ids)) {
        live.ids = [...next];
        // Measuring from before the new order is drawn, so nothing reads
        // the old places meanwhile.
        live.measuring = true;
        LayoutAnimation.configureNext(
          LayoutAnimation.create(LIVE_MOVE_MS, "easeInEaseOut", "opacity"),
        );
        setLiveOrder({
          kind: current.item.kind,
          scope: current.item.scope,
          ids: next,
        });
        // The items have moved: measure where they are now, then follow the
        // finger again from there.
        measureAgain(current, live, LIVE_MOVE_MS + 40);
      }
      showHint();
      return;
    }
    const target = current?.ready ? targetAt(current) : null;
    const registration = target && targets.current.get(target.key);
    if (!current || !target || !registration) {
      setHover((previous) => (previous === null ? previous : null));
      return;
    }
    const next: DragHover = {
      key: target.key,
      label: registration.label ?? "",
      idle: registration.accepts ? !registration.accepts(current.item) : false,
    };
    // Every finger move lands here: re-render only when the answer changes.
    setHover((previous) =>
      previous &&
      !previous.live &&
      previous.key === next.key &&
      previous.label === next.label &&
      previous.idle === next.idle
        ? previous
        : next,
    );
  }, [targetAt, listChange, measureAgain, othersOf]);
  updateLater.current = updateTarget;
  // `atRelease`: the finger's place as it was let go is known, so the order
  // is read once more there. Without it (a lift that gave no place), the
  // order on screen stands.
  const finish = useCallback(
    (commit: boolean, atRelease = false) => {
      const current = session.current;
      session.current = null;
      setSourceKey(null);
      setHover(null);
      setPreview(null);
      setLiveOrder(null);
      // A measure still waiting for the list to settle has nothing to do.
      if (current?.live?.timer) clearTimeout(current.live.timer);
      // Let go out of the list, even while it was still being measured after
      // a move: the order goes back to where it was.
      const live = current?.live;
      // Over the list where it is let go, the order for that very place, read
      // once more (the last move may not have been followed yet), as on the
      // web. While the list still moves after a move, or under the header,
      // the order on screen stands.
      if (
        atRelease &&
        live &&
        current?.ready &&
        !live.measuring &&
        !(live.area && !nearRect(live.area, current.point)) &&
        current.point.y >=
          (scrollControl.current?.rect.y ?? Number.NEGATIVE_INFINITY)
      )
        live.ids = orderWithItemAt(
          live.ids,
          current.item.id,
          liveDropIndex(current.point, othersOf(current)),
        );
      const liveMove =
        live && current
          ? liveReleaseMove(live, current.point, current.item.id)
          : null;
      if (
        !commit ||
        !current?.ready ||
        // A list scrolled under a still finger has still moved the item.
        (!movedEnough(current.start, current.point) && !liveMove)
      )
        return;
      if (live) {
        const group = groups.current.get(
          orderKey(current.item.kind, current.item.scope),
        );
        // Items added or removed on another device since the drag started:
        // the list shows as saved, so nothing is saved, and it says why,
        // whether or not the order on screen had changed, as on the web. A
        // list gone with its screen has nothing to say.
        const change = listChange(current);
        // listChange already says "gone" for a list without its group; the
        // check on the group is kept only so that it is known to be there
        // below.
        if (change || !group) {
          if (change === "changed")
            Alert.alert(
              LIVE_REORDER_CHANGED.title,
              LIVE_REORDER_CHANGED.message,
            );
          return;
        }
        // Letting go keeps the order on screen. The move is saved in the same
        // update that ends the drag, so the list never jumps back.
        const move = liveMove;
        // The list decides whether it can save now (and says so if not).
        if (move) group.onCommit(move);
        return;
      }
      const target = targetAt(current);
      const registration = target && targets.current.get(target.key);
      if (target && registration?.enabled())
        registration.onDrop?.(current.item, current.point, target);
    },
    [targetAt, listChange, othersOf],
  );
  // Only a drag under way has anything to end (every touch with a second
  // finger reaches here).
  const cancel = useCallback(() => {
    if (session.current) finish(false);
  }, [finish]);
  // Letting go where the finger leaves the screen, which may be past the last
  // move reported (a fast flick out of the list).
  const release = useCallback(
    (touch: LiftedTouch & { pageX?: number; pageY?: number }) => {
      const current = session.current;
      // A plain tap anywhere on the page: no drag to end.
      if (!current) return;
      // A finger lifted while another is still down (it may not be the one
      // dragging, so its place says nothing), or two lifted at once: two
      // fingers end a drag anyway.
      if (twoFingersLifting(touch)) {
        cancel();
        return;
      }
      const placed =
        Number.isFinite(touch.pageX) && Number.isFinite(touch.pageY);
      if (placed)
        current.point = { x: touch.pageX as number, y: touch.pageY as number };
      finish(true, placed);
    },
    [cancel, finish],
  );
  stopChanged.current = (quiet) => {
    finish(false);
    if (!quiet)
      Alert.alert(LIVE_REORDER_CHANGED.title, LIVE_REORDER_CHANGED.message);
  };
  // The dragged item's handle unmounted: the item removed on another device
  // says so like any other change of items; a list closed with its screen,
  // or a plain drag, just ends.
  const lose = useCallback(() => {
    const current = session.current;
    stopChanged.current(!current || listChange(current) !== "changed");
  }, [listChange]);
  // Editing turned off mid-drag (offline, another save): a list already
  // showing a new order says why it went back.
  const abandon = useCallback(() => {
    const live = session.current?.live;
    const moved = Boolean(live && !sameOrder(live.ids, live.base));
    finish(false);
    if (moved)
      Alert.alert(LIVE_REORDER_HALTED.title, LIVE_REORDER_HALTED.message);
  }, [finish]);
  const move = useCallback(
    (point: DragPoint) => {
      const current = session.current;
      if (!current) return;
      current.point = point;
      offset.setValue({
        x: point.x - current.start.x,
        y: point.y - current.start.y,
      });
      updateTarget();
    },
    [offset, updateTarget],
  );
  const start = useCallback(
    (item: DragItem, point: DragPoint, node: ViewInstance) => {
      if (session.current || !root.current) return;
      const current: DragSession = {
        item,
        start: point,
        point,
        targets: [],
        ready: false,
      };
      const group = groups.current.get(orderKey(item.kind, item.scope));
      const ids = group ? [...group.ids()] : [];
      // A list that reorders always registers its order (useDragOrder) with
      // the item in it: its items have no drop of their own, so one picked
      // up without its order would move nothing when let go.
      if (targets.current.get(item.key)?.reorder && ids.includes(item.id))
        current.live = { base: ids, ids: [...ids], measuring: false, move: 0 };
      session.current = current;
      offset.setValue({ x: 0, y: 0 });
      setSourceKey(item.key);
      const registrations = [...targets.current.values()].filter(
        (target) =>
          target.kind === item.kind &&
          target.scope === item.scope &&
          target.enabled(),
      );
      // Each place within a short wait, as when measured again: an item
      // that never answers takes no place, and the drag ends quietly if the
      // page or the dragged item itself never does.
      void Promise.all([
        measureWithin(root.current),
        measureWithin(node),
        Promise.all(
          registrations.map(async (target) => {
            const rect = await measureWithin(target.node);
            if (!rect) return [];
            const { key, kind, scope, id } = target;
            return [{ key, kind, scope, id, rect }];
          }),
        ),
      ]).then(([rootRect, sourceRect, measured]) => {
        if (session.current !== current) return;
        const measuredTargets = measured.flat();
        // The page, the dragged item, or (for a reorder) every item of its
        // list never answered: no place to follow the finger from, so the
        // drag ends quietly rather than save an order it cannot place.
        if (
          !rootRect ||
          !sourceRect ||
          (current.live && !measuredTargets.length)
        ) {
          finish(false);
          return;
        }
        // An item that did not answer in time is looked for once more, so
        // the order does not leave out its place for long.
        const missed = measuredTargets.length < registrations.length;
        current.targets = measuredTargets;
        if (current.live)
          current.live.area = rectAround(
            measuredTargets.map((target) => target.rect),
          );
        current.ready = true;
        if ((missed || current.live?.resizedEarly) && current.live)
          measureAgain(current, current.live, 0);
        setPreview({
          label: item.label,
          x: sourceRect.x - rootRect.x,
          y: sourceRect.y - rootRect.y,
          width: sourceRect.width,
        });
        updateTarget();
      });
    },
    [offset, updateTarget, finish, measureAgain],
  );
  const register = useCallback((target: TargetRegistration) => {
    targets.current.set(target.key, target);
    // An item of the list being reordered, drawn after the drag began.
    const current = session.current;
    const sameList = (drag: DragSession | null) =>
      Boolean(
        drag?.live &&
          target.kind === drag.item.kind &&
          target.scope === drag.item.scope,
      );
    if (current?.live && sameList(current)) {
      // Drawn before the first places are in: the first measure did not
      // ask it, so the items are measured once more as soon as they are.
      if (!current.ready) current.live.resizedEarly = true;
      // Items added on another device are seen at once, even with the
      // finger held still.
      updateLater.current();
      remeasureLater.current();
    }
    return () => {
      if (targets.current.get(target.key) === target)
        targets.current.delete(target.key);
      // An item removed, likewise.
      if (sameList(session.current)) updateLater.current();
    };
  }, []);
  const registerOrder = useCallback(
    (kind: DragKind, scope: string, group: OrderGroup) => {
      const key = orderKey(kind, scope);
      groups.current.set(key, group);
      return () => {
        if (groups.current.get(key) === group) groups.current.delete(key);
      };
    },
    [],
  );
  const isActive = useCallback(
    (key: string) => session.current?.item.key === key,
    [],
  );
  const scroll = useCallback((control: ScrollControl | null) => {
    scrollControl.current = control;
  }, []);
  const scrollOffset = useCallback(
    (nextOffset: number) => {
      const control = scrollControl.current;
      if (!control) return;
      const delta = nextOffset - control.offset;
      control.offset = nextOffset;
      if (session.current) {
        for (const target of session.current.targets) target.rect.y -= delta;
        const area = session.current.live?.area;
        if (area) area.y -= delta;
        updateTarget();
      }
    },
    [updateTarget],
  );
  // An item of a live reorder resized or moved for another reason than the
  // order (a view resized on another device, its tasks loaded): measure the
  // items where they are now, so the finger is not followed from old places.
  // Its own moves are already being measured.
  // Measures the items of a live reorder again, once the list settles.
  const remeasure = useCallback(() => {
    const current = session.current;
    const live = current?.live;
    if (!current?.ready || !live || live.measuring) return;
    // After a settle as long as a move's, in case the change is animated.
    measureAgain(current, live, LIVE_MOVE_MS + 40);
  }, [measureAgain]);
  remeasureLater.current = remeasure;
  const resized = useCallback(
    (key: string) => {
      const current = session.current;
      // Before the first places are in, any item of the list may be one;
      // an item of another list is not.
      if (current?.live && !current.ready) {
        const target = targets.current.get(key);
        if (
          target?.kind === current.item.kind &&
          target.scope === current.item.scope
        )
          current.live.resizedEarly = true;
        return;
      }
      if (!current?.targets.some((target) => target.key === key)) return;
      remeasure();
    },
    [remeasure],
  );
  useEffect(() => {
    if (!sourceKey) return;
    const timer = setInterval(() => {
      const current = session.current;
      const control = scrollControl.current;
      if (!current?.ready || !control) return;
      const step = dragScrollStep(current.point, control.rect);
      const next = Math.max(0, Math.min(control.max, control.offset + step));
      if (next !== control.offset)
        control.node.scrollTo({ y: next, animated: false });
    }, 33);
    return () => clearInterval(timer);
  }, [sourceKey]);
  useEffect(
    () => () => {
      // A measure still waiting has nothing to do once the page is gone.
      const timer = session.current?.live?.timer;
      if (timer) clearTimeout(timer);
      session.current = null;
    },
    [],
  );
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponderCapture: () => Boolean(session.current),
        onPanResponderGrant: (event, gesture) => {
          if (gesture.numberActiveTouches > 1) cancel();
          else move({ x: event.nativeEvent.pageX, y: event.nativeEvent.pageY });
        },
        onPanResponderMove: (_event, gesture) => {
          if (gesture.numberActiveTouches > 1) cancel();
          else move({ x: gesture.moveX, y: gesture.moveY });
        },
        onPanResponderRelease: (event) => release(event.nativeEvent),
        onPanResponderTerminate: cancel,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => Boolean(session.current),
      }),
    [cancel, move, release],
  );
  const context = useMemo(
    () => ({
      sourceKey,
      hover,
      liveOrder,
      registerOrder,
      isActive,
      start,
      lose,
      abandon,
      register,
      scroll,
      scrollOffset,
      resized,
    }),
    [
      sourceKey,
      hover,
      liveOrder,
      registerOrder,
      isActive,
      start,
      lose,
      abandon,
      register,
      scroll,
      scrollOffset,
      resized,
    ],
  );
  return (
    <DragContext.Provider value={context}>
      <DragActiveContext.Provider value={sourceKey !== null}>
        <PageScrollHoldContext.Provider value={holdPageScroll}>
          <PageScrollHeldContext.Provider value={pageScrollHolds > 0}>
            <View
              ref={root}
              style={styles.root}
              {...responder.panHandlers}
              onTouchStart={(event) => {
                if (event.nativeEvent.touches?.length > 1) cancel();
              }}
              // Letting go reaches here and the responder's release both:
              // the first ends the drag, the other finds none to end.
              onTouchEnd={(event) => release(event.nativeEvent)}
              onTouchCancel={cancel}
            >
              {children}
              {preview && (
                <Animated.View
                  pointerEvents="none"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  testID="mobile-drag-preview"
                  style={[
                    styles.preview,
                    {
                      left: preview.x,
                      top: preview.y,
                      width: preview.width,
                      backgroundColor: colors.card,
                      borderColor: colors.primary,
                      transform: offset.getTranslateTransform(),
                    },
                  ]}
                >
                  <Text
                    numberOfLines={2}
                    style={{ color: colors.foreground, fontWeight: "700" }}
                  >
                    {preview.label}
                  </Text>
                  <Text
                    testID="mobile-drag-hint"
                    style={{
                      color: hover ? colors.primary : colors.mutedForeground,
                      fontSize: 12,
                      fontWeight: "700",
                    }}
                  >
                    {dragHoverLabel(hover)}
                  </Text>
                </Animated.View>
              )}
            </View>
          </PageScrollHeldContext.Provider>
        </PageScrollHoldContext.Provider>
      </DragActiveContext.Provider>
    </DragContext.Provider>
  );
}

function orderKey(kind: DragKind, scope: string) {
  return `${kind}:${scope}`;
}

// The order to show for a list that reorders while one of its items is
// dragged: the live order during that drag, the saved one otherwise. Letting
// go calls onCommit with the move that gives the order on screen.
export function useDragOrder<T extends string>(
  kind: DragKind,
  scope: string,
  ids: readonly T[],
  onCommit: ReorderCommit,
): readonly T[] {
  const drag = useContext(DragContext);
  const latest = useRef({ ids, onCommit });
  latest.current = { ids, onCommit };
  const registerOrder = drag?.registerOrder;
  useEffect(
    () =>
      registerOrder?.(kind, scope, {
        ids: () => latest.current.ids,
        onCommit: (move) => latest.current.onCommit(move),
      }),
    [registerOrder, kind, scope],
  );
  const live = drag?.liveOrder;
  // A list whose items were added or removed on another device mid-drag
  // shows as saved. One only reordered there keeps the live order; letting go
  // then saves the move against the latest order.
  return live &&
    live.kind === kind &&
    live.scope === scope &&
    sameMembers(live.ids, ids)
    ? // The list's own ids, in the live order (the same ones, so none is
      // dropped).
      live.ids.flatMap((id) => ids.filter((item) => item === id))
    : ids;
}

// True while anything is being dragged (a task, a view or a summary card), so
// the screen around it can hold still.
export function useDragActive() {
  return useContext(DragActiveContext);
}

// Stops the page from scrolling while a control inside it follows the finger.
export function usePageScrollHold() {
  return useContext(PageScrollHoldContext);
}

export function DragHandle({
  item,
  enabled,
  onPress,
  style,
  ...props
}: PressableProps & { item: DragItem; enabled: boolean }) {
  const drag = useContext(DragContext);
  const node = useRef<ViewInstance>(null);
  const longPressed = useRef(false);
  const isDragging = drag?.sourceKey === item.key;
  const isActive = drag?.isActive;
  const lose = drag?.lose;
  useEffect(
    () => () => {
      if (isActive?.(item.key)) lose?.();
    },
    [item.key, isActive, lose],
  );
  useEffect(() => {
    if (!enabled && isDragging) drag?.abandon();
  }, [enabled, isDragging, drag?.abandon]);
  return (
    <Pressable
      {...props}
      ref={node}
      style={(state) => [
        typeof style === "function" ? style(state) : style,
        isDragging && styles.dragging,
      ]}
      delayLongPress={LONG_PRESS_MS}
      onPressIn={() => {
        longPressed.current = false;
      }}
      onLongPress={
        enabled && drag
          ? (event) => {
              if (!node.current) return;
              if (
                !Number.isFinite(event.nativeEvent.pageX) ||
                !Number.isFinite(event.nativeEvent.pageY)
              )
                return;
              longPressed.current = true;
              drag.start(
                item,
                { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY },
                node.current,
              );
            }
          : undefined
      }
      onPress={(event) => {
        if (!longPressed.current) onPress?.(event);
      }}
      accessibilityHint={
        enabled
          ? "長押ししてドラッグすると移動できます"
          : props.accessibilityHint
      }
    />
  );
}

export function DragTargetView({
  target,
  label,
  reorder,
  accepts,
  enabled,
  onDrop,
  children,
  ...props
}: ViewProps & {
  target: Omit<DragTarget, "rect">;
  // Named in the dragged card's hint: "「進行中」へ移動".
  label?: string;
  reorder?: DragReorder;
  accepts?: TargetRegistration["accepts"];
  enabled: boolean;
  // Not needed by a reordering target: its list takes the move (useDragOrder).
  onDrop?: TargetRegistration["onDrop"];
}) {
  const drag = useContext(DragContext);
  const colors = useAppColors();
  const node = useRef<ViewInstance>(null);
  const latest = useRef({ enabled, onDrop, accepts });
  latest.current = { enabled, onDrop, accepts };
  const register = drag?.register;
  const { key, kind, scope, id } = target;
  const grid = reorder?.grid;
  useEffect(() => {
    if (!node.current || !register) return;
    return register({
      key,
      kind,
      scope,
      id,
      label,
      reorder: grid === undefined ? undefined : { grid },
      accepts: (item) => latest.current.accepts?.(item) ?? true,
      node: node.current,
      enabled: () => latest.current.enabled,
      onDrop: (...args) => latest.current.onDrop?.(...args),
    });
  }, [register, key, kind, scope, id, label, grid]);
  const hover =
    drag?.hover?.key === target.key && !drag.hover.idle ? drag.hover : null;
  // The item being moved shows as a dashed outline: where it was, or, in a
  // list reordered as it is dragged, the spot it will take when let go.
  const isSource = drag?.sourceKey === target.key;
  const resized = drag?.resized;
  return (
    <View
      {...props}
      ref={node}
      collapsable={false}
      onLayout={
        reorder
          ? (event) => {
              resized?.(key);
              props.onLayout?.(event);
            }
          : props.onLayout
      }
    >
      {children}
      {isSource && (
        <View
          pointerEvents="none"
          testID="mobile-drag-source"
          style={[
            StyleSheet.absoluteFill,
            styles.source,
            {
              borderColor: colors.mutedForeground,
              backgroundColor: colors.background,
            },
          ]}
        />
      )}
      {hover && (
        <View
          pointerEvents="none"
          testID="mobile-drag-target"
          style={[
            StyleSheet.absoluteFill,
            {
              borderColor: colors.primary,
              borderWidth: 2,
              borderRadius: 18,
              backgroundColor: `${colors.primary}14`,
            },
          ]}
        />
      )}
    </View>
  );
}

// `insetTop` is the height of a header laid over the top of the list, which
// hides that part of it while a task is dragged.
export function DragScrollView({
  insetTop = 0,
  ...props
}: ScrollViewProps & { insetTop?: number }) {
  const drag = useContext(DragContext);
  const pageScrollHeld = useContext(PageScrollHeldContext);
  const inset = useRef(insetTop);
  inset.current = insetTop;
  const node = useRef<ScrollViewInstance>(null);
  const control = useRef<ScrollControl | null>(null);
  const contentHeight = useRef(0);
  const offset = useRef(0);
  const scroll = drag?.scroll;
  const update = useCallback(() => {
    if (!node.current) return;
    const currentNode = node.current;
    const nativeNode = currentNode.getNativeScrollRef();
    if (!nativeNode) return;
    void measureDragRect(nativeNode).then((rect) => {
      if (node.current !== currentNode) return;
      const top = Math.max(0, Math.min(inset.current, rect.height));
      control.current = {
        node: currentNode,
        rect: { ...rect, y: rect.y + top, height: rect.height - top },
        offset: offset.current,
        max: Math.max(0, contentHeight.current - rect.height),
      };
      scroll?.(control.current);
    });
  }, [scroll]);
  useEffect(() => () => scroll?.(null), [scroll]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the visible top moves when the header over the list changes height.
  useEffect(() => update(), [update, insetTop]);
  return (
    <ScrollView
      {...props}
      testID={props.testID ?? "mobile-drag-scroll"}
      ref={node}
      scrollEnabled={
        !drag?.sourceKey && !pageScrollHeld && props.scrollEnabled !== false
      }
      removeClippedSubviews={false}
      scrollEventThrottle={16}
      onLayout={(event) => {
        update();
        props.onLayout?.(event);
      }}
      onContentSizeChange={(width, height) => {
        contentHeight.current = height;
        update();
        props.onContentSizeChange?.(width, height);
      }}
      onScroll={(event) => {
        offset.current = event.nativeEvent.contentOffset.y;
        drag?.scrollOffset(offset.current);
        props.onScroll?.(event);
      }}
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  dragging: { opacity: 0.35 },
  source: {
    borderWidth: 2,
    borderStyle: "dashed",
    borderRadius: 18,
    opacity: 0.7,
  },
  preview: {
    position: "absolute",
    zIndex: 1000,
    elevation: 40,
    borderWidth: 2,
    borderRadius: 16,
    padding: 14,
    gap: 5,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
});
