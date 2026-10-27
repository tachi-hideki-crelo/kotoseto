import { useCallback, useRef, useState } from "react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from "react-native";
import {
  initialScrollHeader,
  nextScrollHeader,
  replayScrollSample,
  type ScrollSample,
} from "./scroll-header";

// `frozen` keeps the header as it is, for example while a task is dragged and
// the list's position on screen must not move.
export function useScrollHeader(frozen: boolean) {
  const [hidden, setHidden] = useState(false);
  const state = useRef(initialScrollHeader);
  const height = useRef(0);
  // The latest sample and whether the header was hidden when it was taken.
  const last = useRef<{ sample: ScrollSample; hidden: boolean } | null>(null);
  const frozenRef = useRef(frozen);
  frozenRef.current = frozen;
  const update = useCallback((sample: ScrollSample) => {
    last.current = { sample, hidden: state.current.hidden };
    if (frozenRef.current) {
      // Follow the list without changing the header.
      state.current = { hidden: state.current.hidden, anchor: sample.y };
      return;
    }
    const next = nextScrollHeader(state.current, sample, height.current);
    state.current = next;
    setHidden(next.hidden);
  }, []);
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } =
        event.nativeEvent;
      update({
        y: contentOffset.y,
        contentHeight: contentSize.height,
        viewportHeight: layoutMeasurement.height,
      });
    },
    [update],
  );
  // A list that shrinks (a search with few results) may no longer scroll, and
  // so never sends the scroll that would bring a hidden header back.
  const onContentSizeChange = useCallback(
    (_width: number, contentHeight: number) => {
      if (!last.current) return;
      update(
        replayScrollSample(
          last.current.sample,
          last.current.hidden,
          state.current.hidden,
          height.current,
          contentHeight,
        ),
      );
    },
    [update],
  );
  // Measured on the inner view, which keeps its size while the header is hidden.
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    height.current = event.nativeEvent.layout.height;
  }, []);
  const show = useCallback(() => {
    state.current = initialScrollHeader;
    last.current = null;
    setHidden(false);
  }, []);
  return { hidden, onScroll, onContentSizeChange, onLayout, show };
}
