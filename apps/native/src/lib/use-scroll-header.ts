import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import {
  Animated,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { createScrollHeader } from "./scroll-header";

// `frozen` keeps the header as it is, for example while a task is dragged and
// the list's position on screen must not move.
export function useScrollHeader(frozen: boolean) {
  const [hidden, setHidden] = useState(false);
  const [header] = useState(() => createScrollHeader(setHidden));
  // Height of the part that slides away, and of everything laid over the list.
  const [height, setHeight] = useState(0);
  const [inset, setInset] = useState(0);
  const [offset] = useState(() => new Animated.Value(0));
  useLayoutEffect(() => header.freeze(frozen), [header, frozen]);
  useEffect(() => {
    const slide = Animated.timing(offset, {
      toValue: hidden ? -height : 0,
      duration: 160,
      useNativeDriver: true,
    });
    slide.start();
    return () => slide.stop();
  }, [offset, hidden, height]);
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } =
        event.nativeEvent;
      header.scroll({
        y: contentOffset.y,
        contentHeight: contentSize.height,
        viewportHeight: layoutMeasurement.height,
      });
    },
    [header],
  );
  const onContentSizeChange = useCallback(
    (_width: number, contentHeight: number) =>
      header.contentHeight(contentHeight),
    [header],
  );
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const measured = event.nativeEvent.layout.height;
      header.measure(measured);
      if (measured > 0) setHeight(measured);
    },
    [header],
  );
  const onOverlayLayout = useCallback((event: LayoutChangeEvent) => {
    // Ignore a zero from a passing layout, which would drop the list's room.
    const measured = event.nativeEvent.layout.height;
    if (measured > 0) setInset(measured);
  }, []);
  const show = useCallback(() => header.show(), [header]);
  return {
    hidden,
    offset,
    inset,
    // The part of `inset` that covers the list at the moment.
    covered: Math.max(0, inset - (hidden ? height : 0)),
    onScroll,
    onContentSizeChange,
    onLayout,
    onOverlayLayout,
    show,
  };
}
