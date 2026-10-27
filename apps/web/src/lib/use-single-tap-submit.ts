import type { MouseEvent, PointerEvent } from "react";
import { useRef } from "react";

// 入力中でも、送信ボタン（type="submit"）を1回押せば送信できるようにする。
// 返したイベントを、そのボタンにそのまま渡す。
export function useSingleTapSubmit() {
  const releasedAt = useRef(0),
    submittedOnPress = useRef(false);
  return {
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      // 入力欄からフォーカスを外さずに押させる。スマホではフォーカスが外れると
      // キーボードが閉じて画面が動き、最初のタップがボタンに届かないため。
      event.preventDefault();
      submittedOnPress.current = false;
      // MacのSafariは日本語入力中にトラックパッドのタップで押すと、
      // pointerup が pointerdown より先に届き click が起きない（WebKit bug 219670）。
      // 離した直後に押下が届いたら、その場で送信する。
      if (
        event.isPrimary &&
        event.button === 0 &&
        releasedAt.current > 0 &&
        performance.now() - releasedAt.current < 1000
      ) {
        releasedAt.current = 0;
        const button = event.currentTarget;
        // 入力エラーで送信されないときは、次の送信操作を止めない。
        submittedOnPress.current = !!button.form?.checkValidity();
        button.form?.requestSubmit(button);
      }
    },
    onPointerUp(event: PointerEvent<HTMLButtonElement>) {
      if (event.isPrimary && event.button === 0)
        releasedAt.current = performance.now();
    },
    onClick(event: MouseEvent<HTMLButtonElement>) {
      releasedAt.current = 0;
      // 押下で送信済みなら、同じ操作で遅れて届いた click で二重に送信しない。
      // キーボードでの操作（detail が 0）は別の操作なので止めない。
      if (submittedOnPress.current && event.detail > 0) event.preventDefault();
      submittedOnPress.current = false;
    },
  };
}
