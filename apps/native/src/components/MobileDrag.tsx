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
  Animated,
  PanResponder,
  Pressable,
  type PressableProps,
  ScrollView,
  type ScrollViewProps,
  StyleSheet,
  Text,
  View,
  type ViewProps,
} from "react-native";
import {
  type DragItem,
  type DragPlacement,
  type DragPoint,
  type DragRect,
  type DragTarget,
  dragHoverLabel,
  dragScrollStep,
  dragTargetAt,
  dropPlacement,
  LONG_PRESS_MS,
  measureDragRect,
  movedEnough,
  nextPageScrollHolds,
} from "../lib/mobile-drag";
import { useAppColors } from "../lib/theme";

// A target that reorders (a view panel or a summary card) shows where the
// dragged item will land: before or after it, on the axis the layout uses.
export interface DragReorder {
  grid: boolean;
}
interface TargetRegistration extends Omit<DragTarget, "rect"> {
  node: View;
  label?: string;
  reorder?: DragReorder;
  // False when dropping this item here would change nothing.
  accepts?: (item: DragItem) => boolean;
  enabled: () => boolean;
  onDrop: (item: DragItem, point: DragPoint, target: DragTarget) => void;
}
interface DragHover {
  key: string;
  placement: DragPlacement | null;
  grid: boolean;
  label: string;
  // Over the place the item already is: letting go changes nothing.
  idle: boolean;
}
interface ScrollControl {
  node: ScrollView;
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
}
interface DragContextValue {
  sourceKey: string | null;
  hover: DragHover | null;
  isActive: (key: string) => boolean;
  start: (item: DragItem, point: DragPoint, node: View) => void;
  cancel: () => void;
  register: (target: TargetRegistration) => () => void;
  scroll: (control: ScrollControl | null) => void;
  scrollOffset: (offset: number) => void;
}
const DragContext = createContext<DragContextValue | null>(null);
// Separate from DragContext, which changes on every hovered target.
const DragActiveContext = createContext(false);
// True while a control inside the page (a view's scroll knob) holds the
// finger, so the page itself must not scroll under it. Each hold(true) must be
// paired with one hold(false).
const PageScrollHeldContext = createContext(false);
const PageScrollHoldContext = createContext<(held: boolean) => void>(() => {});
export function MobileDragProvider({ children }: PropsWithChildren) {
  const colors = useAppColors();
  const root = useRef<View>(null);
  const targets = useRef(new Map<string, TargetRegistration>());
  const scrollControl = useRef<ScrollControl | null>(null);
  const session = useRef<DragSession | null>(null);
  const offset = useRef(new Animated.ValueXY()).current;
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const [hover, setHover] = useState<DragHover | null>(null);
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
  const updateTarget = useCallback(() => {
    const current = session.current;
    const target = current?.ready ? targetAt(current) : null;
    const registration = target && targets.current.get(target.key);
    if (!current || !target || !registration) {
      setHover((previous) => (previous === null ? previous : null));
      return;
    }
    const next: DragHover = {
      key: target.key,
      placement: registration.reorder
        ? dropPlacement(
            target.kind,
            target.rect,
            current.point,
            registration.reorder.grid,
          )
        : null,
      grid: registration.reorder?.grid ?? false,
      label: registration.label ?? "",
      idle: registration.accepts ? !registration.accepts(current.item) : false,
    };
    // Every finger move lands here: re-render only when the answer changes.
    setHover((previous) =>
      previous &&
      previous.key === next.key &&
      previous.placement === next.placement &&
      previous.grid === next.grid &&
      previous.label === next.label &&
      previous.idle === next.idle
        ? previous
        : next,
    );
  }, [targetAt]);
  const finish = useCallback(
    (commit: boolean) => {
      const current = session.current;
      session.current = null;
      setSourceKey(null);
      setHover(null);
      setPreview(null);
      if (
        !commit ||
        !current?.ready ||
        !movedEnough(current.start, current.point)
      )
        return;
      const target = targetAt(current);
      const registration = target && targets.current.get(target.key);
      if (target && registration?.enabled())
        registration.onDrop(current.item, current.point, target);
    },
    [targetAt],
  );
  const cancel = useCallback(() => finish(false), [finish]);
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
    (item: DragItem, point: DragPoint, node: View) => {
      if (session.current || !root.current) return;
      const current: DragSession = {
        item,
        start: point,
        point,
        targets: [],
        ready: false,
      };
      session.current = current;
      offset.setValue({ x: 0, y: 0 });
      setSourceKey(item.key);
      const registrations = [...targets.current.values()].filter(
        (target) =>
          target.kind === item.kind &&
          target.scope === item.scope &&
          target.enabled(),
      );
      void Promise.all([
        measureDragRect(root.current),
        measureDragRect(node),
        Promise.all(
          registrations.map(async (target) => ({
            key: target.key,
            kind: target.kind,
            scope: target.scope,
            id: target.id,
            rect: await measureDragRect(target.node),
          })),
        ),
      ]).then(([rootRect, sourceRect, measuredTargets]) => {
        if (session.current !== current) return;
        current.targets = measuredTargets;
        current.ready = true;
        setPreview({
          label: item.label,
          x: sourceRect.x - rootRect.x,
          y: sourceRect.y - rootRect.y,
          width: sourceRect.width,
        });
        updateTarget();
      });
    },
    [offset, updateTarget],
  );
  const register = useCallback((target: TargetRegistration) => {
    targets.current.set(target.key, target);
    return () => {
      if (targets.current.get(target.key) === target)
        targets.current.delete(target.key);
    };
  }, []);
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
        updateTarget();
      }
    },
    [updateTarget],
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
        onPanResponderRelease: () => finish(true),
        onPanResponderTerminate: cancel,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => Boolean(session.current),
      }),
    [cancel, finish, move],
  );
  const context = useMemo(
    () => ({
      sourceKey,
      hover,
      isActive,
      start,
      cancel,
      register,
      scroll,
      scrollOffset,
    }),
    [sourceKey, hover, isActive, start, cancel, register, scroll, scrollOffset],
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
              onTouchEnd={() => finish(true)}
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

// True while a task is being dragged, so the screen around it can hold still.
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
  const node = useRef<View>(null);
  const longPressed = useRef(false);
  const isDragging = drag?.sourceKey === item.key;
  const isActive = drag?.isActive;
  const cancel = drag?.cancel;
  useEffect(
    () => () => {
      if (isActive?.(item.key)) cancel?.();
    },
    [item.key, isActive, cancel],
  );
  useEffect(() => {
    if (!enabled && isDragging) drag?.cancel();
  }, [enabled, isDragging, drag?.cancel]);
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
  // Named in the dragged card's hint: "「今日」の下へ移動".
  label?: string;
  reorder?: DragReorder;
  accepts?: TargetRegistration["accepts"];
  enabled: boolean;
  onDrop: TargetRegistration["onDrop"];
}) {
  const drag = useContext(DragContext);
  const colors = useAppColors();
  const node = useRef<View>(null);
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
      onDrop: (...args) => latest.current.onDrop(...args),
    });
  }, [register, key, kind, scope, id, label, grid]);
  const hover =
    drag?.hover?.key === target.key && !drag.hover.idle ? drag.hover : null;
  // The item being moved leaves a dashed outline where it was.
  const isSource = drag?.sourceKey === target.key;
  return (
    <View {...props} ref={node} collapsable={false}>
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
      {hover &&
        (hover.placement ? (
          <DropMarker
            placement={hover.placement}
            grid={hover.grid}
            color={colors.primary}
            textColor={colors.primaryForeground}
          />
        ) : (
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
        ))}
    </View>
  );
}

// A bar on the side of the target where the dragged item will be put, with a
// "ここに移動" tag, so the result can be seen before letting go.
function DropMarker({
  placement,
  grid,
  color,
  textColor,
}: {
  placement: DragPlacement;
  grid: boolean;
  color: string;
  textColor: string;
}) {
  const side = grid
    ? placement === "before"
      ? styles.markerLeft
      : styles.markerRight
    : placement === "before"
      ? styles.markerTop
      : styles.markerBottom;
  return (
    <View
      pointerEvents="none"
      testID={`mobile-drag-marker:${placement}`}
      style={[
        styles.marker,
        grid ? styles.markerColumn : styles.markerRow,
        side,
      ]}
    >
      <View style={[styles.markerDot, { backgroundColor: color }]} />
      <View
        style={[
          grid ? styles.markerLineVertical : styles.markerLineHorizontal,
          { backgroundColor: color },
        ]}
      />
      {/* A side-by-side layout leaves no room for the tag beside a card;
          the dragged card names the place instead. */}
      {!grid && (
        <View style={[styles.markerTag, { backgroundColor: color }]}>
          <Text style={[styles.markerTagText, { color: textColor }]}>
            ここに移動
          </Text>
        </View>
      )}
      <View
        style={[
          grid ? styles.markerLineVertical : styles.markerLineHorizontal,
          { backgroundColor: color },
        ]}
      />
      <View style={[styles.markerDot, { backgroundColor: color }]} />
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
  const node = useRef<ScrollView>(null);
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

// Half the marker's thickness sits in the gap outside the target.
const MARKER_SIZE = 22;
const styles = StyleSheet.create({
  root: { flex: 1 },
  dragging: { opacity: 0.35 },
  source: {
    borderWidth: 2,
    borderStyle: "dashed",
    borderRadius: 18,
    opacity: 0.7,
  },
  marker: {
    position: "absolute",
    zIndex: 10,
    elevation: 10,
    alignItems: "center",
  },
  markerRow: { flexDirection: "row", left: 0, right: 0, height: MARKER_SIZE },
  markerColumn: {
    flexDirection: "column",
    top: 0,
    bottom: 0,
    width: MARKER_SIZE,
  },
  markerTop: { top: -MARKER_SIZE / 2 },
  markerBottom: { bottom: -MARKER_SIZE / 2 },
  markerLeft: { left: -MARKER_SIZE / 2 },
  markerRight: { right: -MARKER_SIZE / 2 },
  markerDot: { width: 10, height: 10, borderRadius: 5 },
  markerLineHorizontal: { flex: 1, height: 4, borderRadius: 2 },
  markerLineVertical: { flex: 1, width: 4, borderRadius: 2 },
  markerTag: {
    borderRadius: 11,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  markerTagText: { fontSize: 11, fontWeight: "700" },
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
