import { useRegisterSW } from "virtual:pwa-register/react";
import { useLoginScreenVisible } from "../lib/login-screen";
import { confirmReload } from "../lib/reload";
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
          if (confirmReload()) void updateServiceWorker(true);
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
