import * as Network from "expo-network";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

const OFFLINE_RECHECK_MS = 10_000;

// expo-network の useNetworkState は OS からの通知だけで状態を更新する。Android では
// バックグラウンドで通信を止められている間に「切断」が届き、復帰後に「接続」が届かない
// ことがあり、アプリを再起動するまで閲覧のみのまま残っていた。そのため、画面に戻った
// ときと、切断と判定している間は定期的に、OS に現在の状態を問い合わせ直す。
export function useNetworkState(): Network.NetworkState {
  const [state, setState] = useState<Network.NetworkState>({});
  const mounted = useRef(true);

  const check = useCallback(() => {
    Network.getNetworkStateAsync()
      .then((next) => {
        if (mounted.current) setState(next);
      })
      .catch(() => {
        // 問い合わせに失敗したときは、今の状態と OS からの通知を使い続ける。
      });
  }, []);

  useEffect(() => {
    mounted.current = true;
    check();
    const listener = Network.addNetworkStateListener(setState);
    const subscription = AppState.addEventListener("change", (appState) => {
      if (appState === "active") check();
    });
    return () => {
      mounted.current = false;
      listener.remove();
      subscription.remove();
    };
  }, [check]);

  const disconnected = state.isConnected === false;
  useEffect(() => {
    if (!disconnected) return;
    const timer = setInterval(() => {
      if (AppState.currentState === "active") check();
    }, OFFLINE_RECHECK_MS);
    return () => clearInterval(timer);
  }, [check, disconnected]);

  return state;
}
