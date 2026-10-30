import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";

// iOS reports the keyboard as it starts to move, matching the root
// KeyboardAvoidingView; Android only reports it once it has settled.
export function keyboardEvents() {
  return Platform.OS === "ios"
    ? ({ show: "keyboardWillShow", hide: "keyboardWillHide" } as const)
    : ({ show: "keyboardDidShow", hide: "keyboardDidHide" } as const);
}

export function useKeyboardVisible() {
  const [visible, setVisible] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const events = keyboardEvents();
    const show = Keyboard.addListener(events.show, () => setVisible(true));
    const hide = Keyboard.addListener(events.hide, () => setVisible(false));
    setVisible(Keyboard.isVisible());
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return visible;
}
