import { useSyncExternalStore } from "react";

// ログイン画面の表示中は、更新案内などの浮動UIで入力欄やボタンを隠さない。
let visible = false;
const listeners = new Set<() => void>();

export function setLoginScreenVisible(next: boolean) {
  if (visible === next) return;
  visible = next;
  for (const listener of listeners) listener();
}

export function isLoginScreenVisible() {
  return visible;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLoginScreenVisible() {
  return useSyncExternalStore(subscribe, isLoginScreenVisible, () => false);
}
