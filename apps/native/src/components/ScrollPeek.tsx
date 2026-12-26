import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  PanResponder,
  StyleSheet,
  View,
  type ViewInstance,
} from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import {
  COLLAPSED_LIMIT,
  canPeekScroll,
  EXPANDED_STEP,
  fillNeedsMore,
  maxScrollOffset,
  nearScrollEnd,
  nextPeekRendered,
  offsetForThumbDrag,
  PEEK_RENDER_STEP,
  peekWindowMeasured,
  thumbHeight,
  thumbOffset,
} from "../lib/view-limit";
import { usePageScrollHold } from "./MobileDrag";

// しまった状態（enabled）のビューの中身を、決まった高さの窓に収める。
// 窓の中身は指でスワイプしてもスクロールしない（ページ全体のスクロールを妨げない）。
// 右側のツマミを押さえて動かしたときだけ、窓の中がスクロールする。
// enabled が切り替わっても children の親は変えない（タスクを作り直さず、状態を保つ）。
// 高さが決まるまで（undefined の間）は窓を固定せず、中身そのままの高さで表示する。
// 読み上げ機能では、続きは「さらに表示」で開いて読む（ツマミは読み上げの対象にしない）。
// fill のときは、親に余った高さまで窓を広げ、より多くのタスクを見せる（タスク 1 件の
// 高さは変えない）。横に並んだビューが同じ行の高さにそろうときに使う。
export function ScrollPeek({
  enabled,
  height,
  fill = false,
  resetKey,
  onNearEnd,
  children,
}: {
  enabled: boolean;
  height: number | undefined;
  fill?: boolean;
  // 変わったら、中身が入れ替わったとみなして先頭へ戻す（タイムラインの月など）。
  resetKey?: string;
  // 続きの終わり近くまでスクロールしたとき。続きを追加で描画するのに使う。
  onNearEnd?: () => void;
  children: ReactNode;
}) {
  const { styles } = useThemedStyles(createStyles);
  const holdPageScroll = usePageScrollHold();
  const [contentHeight, setContentHeight] = useState(0);
  // 中身の高さは常に覚えておき、窓を使うときだけ state に入れて描き直す。
  const measuredContent = useRef(0);
  const [dragging, setDragging] = useState(false);
  const offset = useRef(new Animated.Value(0)).current;
  const current = useRef(0);
  // このツマミがページのスクロールを止めているか。止めた分だけ戻す。
  const holding = useRef(false);
  // 同じ中身の高さで onNearEnd を何度も呼ばないように、呼んだときの高さを覚える。
  const nearEndFor = useRef(-1);
  // 窓の、実際の高さ。窓を付けている間はずっと測るので、広げ直して大きさが変わらない
  // （onLayout が来ない）ときも、今の高さを使える。fill だけが切り替わったときは、
  // 新しい高さが届くまでの 1 フレームだけ、広げていない窓の高さ（= height）を使う。
  // これは広げない窓と同じ高さなので、ツマミが誤って出たり消えたりはしない。
  const [frameHeight, setFrameHeight] = useState<number>();
  const frame = useRef<ViewInstance>(null);
  const fills = fill && enabled && height !== undefined;
  // 窓の高さ。広げる窓を測り終えるまでは、しまった窓の高さ（ツマミは出さない）。
  const windowHeight = enabled
    ? (peekWindowMeasured(height, fills, frameHeight) ?? height ?? 0)
    : 0;
  const latest = useRef({ windowHeight, contentHeight, onNearEnd });
  latest.current = { windowHeight, contentHeight, onNearEnd };
  const scrollTo = useCallback(
    (next: number) => {
      current.current = next;
      offset.setValue(next);
    },
    [offset],
  );
  const max = maxScrollOffset(windowHeight, contentHeight);
  // 広げる窓は、測り終えるまでツマミを出さない（余白だけ取っておく）。
  const scrollable =
    enabled &&
    peekWindowMeasured(height, fills, frameHeight) !== undefined &&
    max > 0;
  // 中身が減ったり窓を外したりしたら、はみ出した位置に残らないように戻す。
  useEffect(() => {
    if (!enabled) scrollTo(0);
    else if (current.current > max) scrollTo(max);
  }, [enabled, max, scrollTo]);
  // 窓を使い始めたら、それまでに測った高さを反映する。
  useEffect(() => {
    if (enabled) setContentHeight(measuredContent.current);
  }, [enabled]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey only signals that the content was replaced.
  useEffect(() => {
    scrollTo(0);
    nearEndFor.current = -1;
  }, [resetKey, scrollTo]);
  const release = useCallback(() => {
    setDragging(false);
    if (!holding.current) return;
    holding.current = false;
    holdPageScroll(false);
  }, [holdPageScroll]);
  // ツマミを押さえている途中で消えたら、止めていたページのスクロールを戻す。
  useEffect(
    () => () => {
      if (!holding.current) return;
      holding.current = false;
      holdPageScroll(false);
    },
    [holdPageScroll],
  );
  // 窓を外したら、押さえていた分も戻す。
  useEffect(() => {
    if (!scrollable) release();
  }, [scrollable, release]);
  // 広げるのをやめたら（fill か窓を外したら）、続きを頼んだ記録を捨てる（次に
  // 広げたときに、同じ中身の高さでも続きを頼めるように）。3 件ぶんの高さを初めて
  // 測るまで（height がまだ無い間）は、やめたとはみなさない。
  const fillWanted = fill && enabled;
  useEffect(() => {
    if (!fillWanted) nearEndFor.current = -1;
  }, [fillWanted]);
  // 窓を外したら、測った高さを捨てる（外している間の高さは中身全体の高さで、窓の
  // 高さではない）。窓を付け直すと高さが変わるので、測り直しが届く（変わらない
  // ときは、中身が窓に収まっていて、ツマミは要らない）。
  useEffect(() => {
    if (!enabled) setFrameHeight(undefined);
  }, [enabled]);
  // 広げる窓の高さがまだ分からないとき（行に余りが無く、大きさが一度も変わらない
  // ので onLayout が来ない場合など）は、自分で一度測る。以後の変化は onLayout が届ける。
  useEffect(() => {
    if (!fills || frameHeight !== undefined) return;
    // 答えが届く前に窓が外れたら、何もしない。窓の ref はエフェクトより先に付くので、
    // ここで null になることはない（なっても、onLayout が高さを届ける）。
    let live = true;
    frame.current?.measure((_x, _y, _width, measured) => {
      if (live && measured > 0) setFrameHeight((known) => known ?? measured);
    });
    return () => {
      live = false;
    };
  }, [fills, frameHeight]);
  // 広げた窓に、描画した分がすべて収まったら、続きを描画して窓を埋める。
  // 続きを頼めるときだけ、頼んだ高さを覚える（全件を描いた後に覚えると、タスクが
  // 増えても同じ高さのままでは二度と頼めなくなる）。
  useEffect(() => {
    const ask = onNearEnd;
    if (
      !ask ||
      !fills ||
      !fillNeedsMore(frameHeight, contentHeight, nearEndFor.current)
    )
      return;
    nearEndFor.current = contentHeight;
    ask();
  }, [fills, frameHeight, contentHeight, onNearEnd]);
  const responder = useMemo(() => {
    // ドラッグの基準。中身が増えたら、その時点の位置と指の位置で取り直す。
    let base = { offset: 0, dy: 0, content: 0 };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        base = {
          offset: current.current,
          dy: 0,
          content: latest.current.contentHeight,
        };
        setDragging(true);
        if (!holding.current) {
          holding.current = true;
          holdPageScroll(true);
        }
      },
      onPanResponderMove: (_event, gesture) => {
        const { windowHeight: window, contentHeight: content } = latest.current;
        if (content !== base.content)
          base = { offset: current.current, dy: gesture.dy, content };
        const next = offsetForThumbDrag(
          base.offset,
          gesture.dy - base.dy,
          window,
          content,
        );
        scrollTo(next);
        // 続きを頼めるときだけ、頼んだ高さを覚える（広げた窓と同じく、全件を
        // 描いた後に覚えると、タスクが増えても二度と頼めなくなる）。
        const ask = latest.current.onNearEnd;
        if (
          ask &&
          nearScrollEnd(next, window, content) &&
          nearEndFor.current !== content
        ) {
          nearEndFor.current = content;
          ask();
        }
      },
      onPanResponderRelease: release,
      onPanResponderTerminate: release,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
    });
  }, [holdPageScroll, release, scrollTo]);
  const thumb = thumbHeight(windowHeight, contentHeight);
  const contentShift = useMemo(() => Animated.multiply(offset, -1), [offset]);
  const thumbShift = useMemo(
    () =>
      max > 0
        ? Animated.multiply(
            offset,
            thumbOffset(max, windowHeight, contentHeight) / max,
          )
        : new Animated.Value(0),
    [offset, max, windowHeight, contentHeight],
  );
  return (
    <View
      style={[
        styles.frame,
        enabled &&
          height !== undefined &&
          (fills
            ? {
                // 3 件ぶんの高さを基準に、余った高さまで伸びる。中身より高くはしない。
                // 基準は flexBasis ではなく height で渡す。行の高さが決まる前に
                // 測るとき（高さの決まらない親の中）、Yoga は flexBasis を使わず
                // 中身全体の高さを測るので、窓がすべてのタスクの高さになり、
                // 行ごと伸びてしまう（隣のビューより高くなり、ツマミも消える）。
                height,
                flexGrow: 1,
                minHeight: height,
                maxHeight: Math.max(height, contentHeight),
              }
            : { height }),
      ]}
      ref={frame}
      testID="scroll-peek-frame"
      // 窓を付けたときから測る（3 件ぶんの高さが決まる前から）。
      onLayout={
        enabled
          ? (event) => setFrameHeight(event.nativeEvent.layout.height)
          : undefined
      }
    >
      <View
        style={[styles.window, enabled && styles.clip]}
        testID="scroll-peek-window"
      >
        <Animated.View
          style={{ transform: [{ translateY: contentShift }] }}
          onLayout={(event) => {
            measuredContent.current = event.nativeEvent.layout.height;
            if (enabled) setContentHeight(measuredContent.current);
          }}
        >
          {children}
        </Animated.View>
      </View>
      {/* しまった状態では最初から余白を取り、測った後に幅が変わって跳ねないようにする。 */}
      {enabled && (
        <View
          {...(scrollable ? responder.panHandlers : {})}
          testID="scroll-peek-knob"
          style={styles.gutter}
          hitSlop={{ left: 8, right: 8 }}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {scrollable && (
            <>
              <View style={styles.track} />
              {/* A raised grip with ridges reads as something to hold and slide. */}
              <Animated.View
                testID="scroll-peek-thumb"
                style={[
                  styles.thumb,
                  dragging && styles.thumbActive,
                  { height: thumb, transform: [{ translateY: thumbShift }] },
                ]}
              >
                <View style={styles.grip}>
                  {GRIP_RIDGES.map((ridge) => (
                    <View
                      key={ridge}
                      style={[styles.ridge, dragging && styles.ridgeActive]}
                    />
                  ))}
                </View>
              </Animated.View>
            </>
          )}
        </View>
      )}
    </View>
  );
}

// つまみの中央に並べる、指を掛ける溝の数。
const GRIP_RIDGES = [0, 1, 2] as const;

// 読み上げ機能から隠す（窓の外にあるタスク用）。
export const hiddenFromScreenReader = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

// 続きを少しずつ描画する件数。ツマミで終わり近くまで来たら増やす。
// resetKey が変わったら（タイムラインの月など）、最初の件数に戻す。
export function usePeekRendered(resetKey?: string) {
  const [state, setState] = useState({
    key: resetKey,
    rendered: PEEK_RENDER_STEP,
  });
  const rendered = state.key === resetKey ? state.rendered : PEEK_RENDER_STEP;
  const more = useCallback(
    () =>
      setState((prev) => ({
        key: resetKey,
        rendered: nextPeekRendered(
          prev.key === resetKey ? prev.rendered : PEEK_RENDER_STEP,
        ),
      })),
    [resetKey],
  );
  return [rendered, more] as const;
}

// タスクの一覧。しまった状態で 4 件以上あるときは、3 件ぶんの高さの窓に入れ、
// 右側のツマミで続きをスクロールして見られるようにする。
export function PeekTaskList<T extends { id: string }>({
  items,
  limit,
  fill,
  renderItem,
}: {
  items: T[];
  limit: number;
  // 余った高さまで窓を広げる（ScrollPeek の fill）。
  fill?: boolean;
  renderItem: (item: T) => ReactNode;
}) {
  const [height, setHeight] = useState<number>();
  const [rendered, more] = usePeekRendered();
  const peek = canPeekScroll(items.length, limit);
  // 高さが決まるまでは 3 件だけ出す（3 件ぶんより高く表示されて跳ねないように）。
  const count = !peek
    ? limit
    : height === undefined
      ? COLLAPSED_LIMIT
      : rendered;
  return (
    <ScrollPeek
      enabled={peek}
      height={height}
      fill={fill}
      // Everything drawn already, or as much as is ever drawn at once: no
      // more to ask for.
      onNearEnd={
        rendered < items.length && rendered < EXPANDED_STEP ? more : undefined
      }
    >
      {items.slice(0, count).map((item, index) => (
        <View
          key={item.id}
          {...(peek && index >= COLLAPSED_LIMIT ? hiddenFromScreenReader : {})}
          onLayout={
            // 3 件目の下端までを窓の高さにすると、ちょうど 3 件が見える。
            index === COLLAPSED_LIMIT - 1
              ? (event) => {
                  const { y, height: itemHeight } = event.nativeEvent.layout;
                  setHeight(y + itemHeight);
                }
              : undefined
          }
        >
          {renderItem(item)}
        </View>
      ))}
    </ScrollPeek>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    frame: { flexDirection: "row" },
    // The width beside the knob, whatever the tasks' own width (`flex: 1`
    // does not shrink in React Native).
    window: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    clip: { overflow: "hidden" },
    gutter: { width: 26, marginLeft: 4, alignItems: "center" },
    track: {
      position: "absolute",
      top: 0,
      bottom: 0,
      width: 6,
      borderRadius: 3,
      backgroundColor: colors.muted,
      borderWidth: 1,
      borderColor: colors.border,
    },
    thumb: {
      position: "absolute",
      top: 0,
      width: 22,
      borderRadius: 11,
      backgroundColor: colors.primary,
      borderWidth: 2,
      borderColor: colors.card,
      alignItems: "center",
      justifyContent: "center",
      shadowColor: "#000",
      shadowOpacity: 0.22,
      shadowRadius: 4,
      shadowOffset: { width: 0, height: 2 },
      elevation: 3,
    },
    thumbActive: {
      width: 26,
      borderRadius: 13,
      shadowOpacity: 0.32,
      shadowRadius: 7,
      elevation: 6,
    },
    grip: { gap: 3, alignItems: "center" },
    ridge: {
      width: 10,
      height: 2,
      borderRadius: 1,
      backgroundColor: colors.primaryForeground,
      opacity: 0.85,
    },
    ridgeActive: { width: 12, opacity: 1 },
  });
