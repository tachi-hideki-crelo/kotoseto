import { Platform, type ViewStyle } from "react-native";

export function onIpad() {
  return Platform.OS === "ios" && Platform.isPad;
}

// Forms, lists and chats stretched across a whole iPad are hard to read, so
// they keep a readable width there, centered. Phones and Android are unchanged.
export function ipadContentWidth(maxWidth: number): ViewStyle | null {
  return onIpad() ? { width: "100%", maxWidth, alignSelf: "center" } : null;
}
