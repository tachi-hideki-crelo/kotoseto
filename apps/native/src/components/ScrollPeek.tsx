import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Animated, PanResponder, StyleSheet, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import {
  COLLAPSED_LIMIT,
  canPeekScroll,
  maxScrollOffset,
  nearScrollEnd,
  nextPeekRendered,
  offsetForThumbDrag,
  PEEK_RENDER_STEP,
  thumbHeight,
  thumbOffset,
} from "../lib/view-limit";
import { usePageScrollHold } from "./MobileDrag";

// しまった状態のビューの中身を、決まった高さの窓に収める。
// 窓の中身は指でスワイプしてもスクロールしない（ページ全体のスクロールを妨げない）。
// 右側のツマミを押さえて動かしたときだけ、窓の中がスクロールする。
// 高さが決まるまで（undefined の間）は窓を固定せず、中身そのままの高さで表示する。
// 読み上げ機能では、続きは「さらに表示」で開いて読む（ツマミは読み上げの対象にしない）。
export function ScrollPeek({
  height,
  onNearEnd,
  children,
}: {
  height: number | undefined;
  // 続きの終わり近くまでスクロールしたとき。続きを追加で描画するのに使う。
  onNearEnd?: () => void;
  children: ReactNode;
}) {
  const { styles } = useThemedStyles(createStyles);
  const holdPageScroll = usePageScrollHold();
  const [contentHeight, setContentHeight] = useState(0);
  const [dragging, setDragging] = useState(false);
  const offset = useRef(new Animated.Value(0)).current;
  const current = useRef(0);
  // このツマミがページのスクロールを止めているか。止めた分だけ戻す。
  const holding = useRef(false);
  const windowHeight = height ?? 0;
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
  const scrollable = height !== undefined && max > 0;
  // 中身が減ったら、はみ出した位置に残らないように戻す。
  useEffect(() => {
    if (current.current > max) scrollTo(max);
  }, [max, scrollTo]);
  const release = useCallback(() => {
    setDragging(false);
    if (!holding.current) return;
    holding.current = false;
    holdPageScroll(false);
  }, [holdPageScroll]);
  // ツマミを押さえている途中で消えたら、止めていたページのスクロールを戻す。
  useEffect(() => release, [release]);
  const responder = useMemo(() => {
    let start = 0;
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        start = current.current;
        setDragging(true);
        if (!holding.current) {
          holding.current = true;
          holdPageScroll(true);
        }
      },
      onPanResponderMove: (_event, gesture) => {
        const { windowHeight: window, contentHeight: content } = latest.current;
        const next = offsetForThumbDrag(start, gesture.dy, window, content);
        scrollTo(next);
        if (nearScrollEnd(next, window, content)) latest.current.onNearEnd?.();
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
    <View style={[styles.frame, height !== undefined && { height }]}>
      <View style={styles.window}>
        <Animated.View
          style={{ transform: [{ translateY: contentShift }] }}
          onLayout={(event) =>
            setContentHeight(event.nativeEvent.layout.height)
          }
        >
          {children}
        </Animated.View>
      </View>
      {scrollable && (
        <View
          {...responder.panHandlers}
          testID="scroll-peek-knob"
          style={styles.gutter}
          hitSlop={{ left: 8, right: 8 }}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <View style={styles.track} />
          <Animated.View
            style={[
              styles.thumb,
              dragging && styles.thumbActive,
              { height: thumb, transform: [{ translateY: thumbShift }] },
            ]}
          />
        </View>
      )}
    </View>
  );
}

// 窓の外にあるタスクを、読み上げ機能から隠す。
export function HiddenFromScreenReader({ children }: { children: ReactNode }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {children}
    </View>
  );
}

// 続きを少しずつ描画する件数。ツマミで終わり近くまで来たら増やす。
export function usePeekRendered() {
  const [rendered, setRendered] = useState(PEEK_RENDER_STEP);
  const more = useCallback(() => setRendered(nextPeekRendered), []);
  return [rendered, more] as const;
}

// タスクの一覧。しまった状態で 4 件以上あるときは、3 件ぶんの高さの窓に入れ、
// 右側のツマミで続きをスクロールして見られるようにする。
export function PeekTaskList<T extends { id: string }>({
  items,
  limit,
  renderItem,
}: {
  items: T[];
  limit: number;
  renderItem: (item: T) => ReactNode;
}) {
  const [height, setHeight] = useState<number>();
  const [rendered, more] = usePeekRendered();
  if (!canPeekScroll(items.length, limit))
    return (
      <>
        {items.slice(0, limit).map((item) => (
          <View key={item.id}>{renderItem(item)}</View>
        ))}
      </>
    );
  return (
    <ScrollPeek height={height} onNearEnd={more}>
      {/* 最初の 3 件の高さを、そのまま窓の高さにする。 */}
      <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
        {items.slice(0, COLLAPSED_LIMIT).map((item) => (
          <View key={item.id}>{renderItem(item)}</View>
        ))}
      </View>
      {/* 高さが決まるまでは続きを出さない（3 件ぶんより高く表示されて跳ねないように）。 */}
      {height !== undefined && (
        <HiddenFromScreenReader>
          {items.slice(COLLAPSED_LIMIT, rendered).map((item) => (
            <View key={item.id}>{renderItem(item)}</View>
          ))}
        </HiddenFromScreenReader>
      )}
    </ScrollPeek>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    frame: { flexDirection: "row" },
    window: { flex: 1, overflow: "hidden" },
    gutter: { width: 22, marginLeft: 4, alignItems: "center" },
    track: {
      position: "absolute",
      top: 0,
      bottom: 0,
      width: 2,
      borderRadius: 1,
      backgroundColor: colors.border,
    },
    thumb: {
      position: "absolute",
      top: 0,
      width: 8,
      borderRadius: 4,
      backgroundColor: colors.primary,
      opacity: 0.55,
    },
    thumbActive: { width: 12, borderRadius: 6, opacity: 1 },
  });
