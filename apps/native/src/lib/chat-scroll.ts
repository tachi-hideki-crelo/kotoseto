import { Platform } from "react-native";

// iOS's maintainVisibleContentPosition shifts the list by the size change above
// the first visible post even when every post fits on screen, which hides the
// first post under the header after opening a chat or closing a thread. When
// everything fits there is nothing to scroll, so such an offset is always wrong.
export function shouldPinChatTop({
  contentHeight,
  viewportHeight,
  offsetY,
}: {
  contentHeight: number;
  viewportHeight: number;
  offsetY: number;
}) {
  return (
    Platform.OS === "ios" &&
    viewportHeight > 0 &&
    contentHeight <= viewportHeight + 0.5 &&
    offsetY > 0
  );
}

// scrollToEnd estimates the end from cell measurements, which are still missing
// when a reopened chat lays out its posts on iOS, so it lands on the oldest
// post. The content height passed to onContentSizeChange is already exact.
export function chatEndOffset(contentHeight: number, viewportHeight: number) {
  if (Platform.OS !== "ios" || viewportHeight <= 0) return null;
  return Math.max(0, contentHeight - viewportHeight);
}
