import { type RefObject, useEffect, useRef } from "react";
import {
  Keyboard,
  Platform,
  type ScrollView,
  TextInput,
  type View,
} from "react-native";
import type { Edge } from "react-native-safe-area-context";
import { useKeyboardVisible } from "./use-keyboard-visible";

// Space kept between a revealed field and the top of the keyboard.
export const REVEAL_MARGIN = 16;

// On iOS the root KeyboardAvoidingView already lifts the screen above the
// keyboard, so the home indicator inset would leave an empty band over it.
export function keyboardSafeEdges(
  keyboardVisible: boolean,
): Edge[] | undefined {
  return Platform.OS === "ios" && keyboardVisible
    ? ["top", "left", "right"]
    : undefined;
}

export function useKeyboardSafeEdges() {
  return keyboardSafeEdges(useKeyboardVisible());
}

// The same lift would carry the bottom navigation up over the form on iOS.
export function navigationHidden(keyboardVisible: boolean) {
  return Platform.OS === "ios" && keyboardVisible;
}

// A modal covers the status bar on iOS, so a sheet pushed up by the keyboard
// would reach the Dynamic Island. Android starts the modal below it. Without
// the keyboard the sheet keeps the even padding that centres it.
export function sheetTopPadding(insetTop: number, keyboardVisible: boolean) {
  return Platform.OS === "ios" && keyboardVisible ? insetTop + 8 : 16;
}

interface ContentBox {
  contentY: number;
  height: number;
}

// Scroll offset that brings a field (and what follows it, such as a submit
// button, as far as the field stays on screen) into view, or null when no
// scrolling is needed.
export function revealOffset(
  field: ContentBox & { windowBottom: number },
  viewport: { height: number; windowBottom: number },
  follow?: ContentBox,
) {
  const current =
    field.contentY -
    (field.windowBottom - field.height) +
    (viewport.windowBottom - viewport.height);
  const bottom = Math.max(
    field.contentY + field.height,
    follow ? follow.contentY + follow.height : 0,
  );
  const target = Math.min(
    bottom + REVEAL_MARGIN - viewport.height,
    field.contentY - REVEAL_MARGIN,
  );
  return target > current ? target : null;
}

// iOS scrolls a focused field into view before the screen shrinks for the
// keyboard, so a low field ends up under it the first time. Check again once
// the keyboard is up. Pass the returned ref to the ScrollView's innerViewRef.
export function useRevealFocusedInput(
  scroll: RefObject<ScrollView | null>,
  follow?: RefObject<View | null>,
) {
  // ScrollView's innerViewRef type leaves out null, which an unmounted ref holds.
  const contentRef = useRef<View>(null) as RefObject<View>;
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const listener = Keyboard.addListener("keyboardDidShow", () => {
      const view = scroll.current;
      const frame = view?.getNativeScrollRef();
      const content = contentRef.current;
      const input = TextInput.State.currentlyFocusedInput();
      if (
        !view ||
        !frame ||
        !content ||
        typeof input?.measureLayout !== "function" ||
        typeof input.measureInWindow !== "function"
      )
        return;
      const reveal = (after?: ContentBox) =>
        input.measureLayout(
          content,
          (_x, contentY, _width, height) =>
            input.measureInWindow((_fx, fieldY, _fw, fieldHeight) =>
              frame.measureInWindow((_vx, viewY, _vw, viewHeight) => {
                const y = revealOffset(
                  { contentY, height, windowBottom: fieldY + fieldHeight },
                  { height: viewHeight, windowBottom: viewY + viewHeight },
                  after,
                );
                if (y !== null) view.scrollTo({ y, animated: true });
              }),
            ),
          () => {},
        );
      const below = follow?.current;
      if (!below) return reveal();
      below.measureLayout(
        content,
        (_x, contentY, _width, height) => reveal({ contentY, height }),
        () => reveal(),
      );
    });
    return () => listener.remove();
  }, [scroll, follow]);
  return contentRef;
}
