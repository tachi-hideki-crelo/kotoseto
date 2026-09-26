import { useRegisterSW } from "virtual:pwa-register/react";
import { Button } from "./common";
export default function UpdateNotice() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  if (!needRefresh) return null;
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
