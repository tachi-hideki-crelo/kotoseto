import { useEffect, useRef } from "react";

/**
 * Focuses an element once it is there and enabled, for one that the same
 * update brings back. Nothing else may have taken the focus until then.
 */
export function useFocusAfter() {
  const pending = useRef<(() => HTMLElement | null | undefined) | null>(null);
  useEffect(() => {
    const element = pending.current?.();
    if (!element || element.matches(":disabled")) return;
    pending.current = null;
    const active = document.activeElement;
    if (!active || active.matches("body, dialog, :disabled")) element.focus();
  });
  return (find: () => HTMLElement | null | undefined) => {
    pending.current = find;
  };
}
