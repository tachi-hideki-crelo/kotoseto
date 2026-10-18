import { useRegisterSW } from "virtual:pwa-register/react";
import { useLoginScreenVisible } from "../lib/login-screen";
import { Button } from "./common";
export default function UpdateNotice() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  // ログイン画面では出さない。ログイン後に、更新が待機中なら案内する。
  const onLoginScreen = useLoginScreenVisible();
  if (!needRefresh || onLoginScreen) return null;
  return (
    <div className="pwa-update" role="status">
      <span>新しいバージョンを利用できます。</span>
      <Button
        size="sm"
        className="primary-button"
        onClick={() => {
          if (
            window.confirm(
              "再読み込みします。入力中の内容がある場合は先に保存してください。",
            )
          )
            void updateServiceWorker(true);
        }}
      >
        更新する
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setNeedRefresh(false)}>
        あとで
      </Button>
    </div>
  );
}
