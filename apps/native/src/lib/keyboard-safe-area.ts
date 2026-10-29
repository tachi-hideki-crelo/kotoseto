import { type RefObject, useEffect } from "react";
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
// would reach the Dynamic Island. Android starts the modal below it.
export function sheetTopPadding(insetTop: number) {
  return Platform.OS === "ios" ? insetTop + 8 : 16;
}

// Scroll offset that brings a field's bottom into view, or null when it shows.
export function revealOffset(
  field: { contentY: number; height: number; windowBottom: number },
  viewport: { height: number; windowBottom: number },
) {
  if (field.windowBottom + REVEAL_MARGIN <= viewport.windowBottom) return null;
  return field.contentY + field.height + REVEAL_MARGIN - viewport.height;
}

// iOS scrolls a focused field into view before the screen shrinks for the
// keyboard, so a low field ends up under it the first time. Check again once
// the keyboard is up.
export function useRevealFocusedInput(scroll: RefObject<ScrollView | null>) {
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const listener = Keyboard.addListener("keyboardDidShow", () => {
      // getInnerViewRef is public at runtime but missing from the types.
      const view = scroll.current as
        | (ScrollView & { getInnerViewRef?: () => View | null })
        | null;
      const frame = view?.getNativeScrollRef();
      const content = view?.getInnerViewRef?.();
      const input = TextInput.State.currentlyFocusedInput();
      if (!view || !frame || !content || !input) return;
      input.measureLayout(
        content,
        (_x, contentY, _width, height) =>
          input.measureInWindow((_fx, fieldY, _fw, fieldHeight) =>
            frame.measureInWindow((_vx, viewY, _vw, viewHeight) => {
              const y = revealOffset(
                { contentY, height, windowBottom: fieldY + fieldHeight },
                { height: viewHeight, windowBottom: viewY + viewHeight },
              );
              if (y !== null) view.scrollTo({ y, animated: true });
            }),
          ),
        () => {},
      );
    });
    return () => listener.remove();
  }, [scroll]);
}
