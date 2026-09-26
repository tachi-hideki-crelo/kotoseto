import type { Snapshot } from "@taskroom/shared";
import * as Network from "expo-network";
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import { api, errorMessage, isUnauthorized } from "./api";
import { authClient } from "./auth";
import { clearTaskCache, loadTaskCache, saveTaskCache } from "./cache";

interface WorkspaceState {
  data: Snapshot | null;
  userId: string | null;
  sessionPending: boolean;
  loading: boolean;
  online: boolean;
  editable: boolean;
  authInvalid: boolean;
  error: string | null;
  refresh: (afterWrite?: boolean) => Promise<boolean>;
  logout: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function WorkspaceProvider({ children }: PropsWithChildren) {
  const session = authClient.useSession();
  const userId = session.data?.user.id ?? null;
  const network = Network.useNetworkState();
  const online =
    network.isConnected !== false && network.isInternetReachable !== false;
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [reachable, setReachable] = useState(false);
  const [authInvalid, setAuthInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const refreshing = useRef<{
    generation: number;
    promise: Promise<boolean>;
  } | null>(null);

  const refresh = useCallback(
    async (afterWrite = false): Promise<boolean> => {
      if (!userId || !online) return false;
      const requestedGeneration = generation.current;
      while (refreshing.current?.generation === requestedGeneration) {
        if (!afterWrite) return false;
        await refreshing.current.promise;
        if (generation.current !== requestedGeneration) return false;
      }
      if (generation.current !== requestedGeneration) return false;
      const currentGeneration = requestedGeneration;
      setLoading(true);
      const invalidate = async (message: string): Promise<void> => {
        const invalidGeneration = ++generation.current;
        setData(null);
        setReachable(false);
        setAuthInvalid(true);
        setLoading(false);
        try {
          await clearTaskCache(userId);
          if (generation.current === invalidGeneration) setError(message);
        } catch {
          if (generation.current === invalidGeneration)
            setError(
              "アクセス権を確認できず、端末のキャッシュも削除できませんでした。端末のアプリデータを削除してください。",
            );
        }
      };
      const work = (async (): Promise<boolean> => {
        try {
          const next = await api.snapshot();
          if (currentGeneration !== generation.current) return false;
          if (next.user.id !== userId) {
            await invalidate(
              "ログイン状態を確認できません。再ログインしてください。",
            );
            return false;
          }
          let cacheError = false;
          try {
            await saveTaskCache(next);
          } catch {
            cacheError = true;
          }
          if (currentGeneration !== generation.current) return false;
          setData(next);
          setReachable(true);
          setAuthInvalid(false);
          setError(
            cacheError
              ? "オフライン用のタスクを端末に保存できませんでした"
              : null,
          );
          return true;
        } catch (cause) {
          if (currentGeneration !== generation.current) return false;
          setReachable(false);
          if (isUnauthorized(cause)) {
            await invalidate(
              "アクセス権を確認できません。再ログインしてください。",
            );
            return false;
          }
          setError(errorMessage(cause));
          return false;
        } finally {
          if (currentGeneration === generation.current) setLoading(false);
        }
      })();
      const complete = work.finally(() => {
        if (refreshing.current?.generation === currentGeneration)
          refreshing.current = null;
      });
      refreshing.current = { generation: currentGeneration, promise: complete };
      return complete;
    },
    [online, userId],
  );

  useEffect(() => {
    generation.current += 1;
    setData(null);
    setReachable(false);
    setAuthInvalid(false);
    setError(null);
    setLoading(Boolean(userId));
    if (!userId) return;
    const currentGeneration = generation.current;
    void loadTaskCache(userId)
      .then((cached) => {
        if (currentGeneration === generation.current && cached) setData(cached);
      })
      .catch(() => {
        if (currentGeneration === generation.current)
          setError("端末に保存したタスクを読み込めませんでした");
      })
      .finally(() => {
        if (
          currentGeneration === generation.current &&
          refreshing.current?.generation !== currentGeneration
        )
          setLoading(false);
      });
    return () => {
      generation.current += 1;
    };
  }, [userId]);

  useEffect(() => {
    if (!userId || !online) return;
    void refresh();
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void refresh();
    }, 60_000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [online, refresh, userId]);

  useEffect(() => {
    if (!online) setReachable(false);
  }, [online]);

  const logout = useCallback(async () => {
    generation.current += 1;
    setData(null);
    setReachable(false);
    if (userId) await clearTaskCache(userId);
    const result = await authClient.signOut();
    if (result.error)
      throw new Error("ログアウトできませんでした。再試行してください。");
  }, [userId]);

  return (
    <WorkspaceContext.Provider
      value={{
        data,
        userId,
        sessionPending: session.isPending,
        loading,
        online,
        editable: online && reachable && !authInvalid && Boolean(data),
        authInvalid,
        error,
        refresh,
        logout,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceState {
  const state = useContext(WorkspaceContext);
  if (!state) throw new Error("WorkspaceProvider is required");
  return state;
}
