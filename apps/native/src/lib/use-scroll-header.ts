import { useCallback, useLayoutEffect, useState } from "react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from "react-native";
import { createScrollHeader } from "./scroll-header";

// `frozen` keeps the header as it is, for example while a task is dragged and
// the list's position on screen must not move.
export function useScrollHeader(frozen: boolean) {
  const [hidden, setHidden] = useState(false);
  const [header] = useState(() => createScrollHeader(setHidden));
  useLayoutEffect(() => header.freeze(frozen), [header, frozen]);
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
  // Measured on the inner view, which keeps its size while the header is hidden.
  const onLayout = useCallback(
    (event: LayoutChangeEvent) =>
      header.measure(event.nativeEvent.layout.height),
    [header],
  );
  const show = useCallback(() => header.show(), [header]);
  return { hidden, onScroll, onContentSizeChange, onLayout, show };
}
