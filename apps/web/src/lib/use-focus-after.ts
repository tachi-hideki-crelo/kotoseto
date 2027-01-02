import { useEffect, useRef } from "react";

// Later than this, moving the focus would only surprise.
const PATIENCE_MS = 3000;

/**
 * Focuses an element once it is there and enabled, for one that the same
 * update brings back. Nothing else may have taken the focus until then.
 */
export function useFocusAfter() {
  const pending = useRef<{
    find: () => HTMLElement | null | undefined;
    until: number;
  } | null>(null);
  useEffect(() => {
    if (pending.current && Date.now() > pending.current.until)
      pending.current = null;
    const element = pending.current?.find();
    if (!element || element.matches(":disabled")) return;
    pending.current = null;
    const active = document.activeElement;
    if (!active || active.matches("body, dialog, :disabled")) element.focus();
  });
  return (find: () => HTMLElement | null | undefined) => {
    pending.current = { find, until: Date.now() + PATIENCE_MS };
  };
}
