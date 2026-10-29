import { Platform } from "react-native";

// iOS moves the list by the size change above the first visible post even when
// the posts fit on screen, hiding the first one under the header after opening
// a chat or closing a thread. There it is kept only while older posts remain or
// load, which also means the list is longer than the screen.
export function chatVisiblePosition(olderPosts: boolean) {
  return Platform.OS !== "ios" || olderPosts
    ? { minIndexForVisible: 0 }
    : undefined;
}
