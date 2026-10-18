import { idSchema, type Snapshot } from "@taskroom/shared";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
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
import { disablePush, syncPush } from "./push";
import {
  isNetworkOnline,
  isReadOnlyAfter,
  refreshFailureMessage,
  retryDelayMs,
  snapshotTimeoutMs,
} from "./refresh-policy";
import { confirmedSessionUserId } from "./session-confirmation";
import {
  clearUserWidgets,
  publishUserWidgets,
  reconcileUserWidgets,
} from "./widgets";
import { widgetDisplayData } from "./widgets-data";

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
  confirmSession: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function WorkspaceProvider({ children }: PropsWithChildren) {
  const notificationResponse = Notifications.useLastNotificationResponse();
  const session = authClient.useSession();
  const authUserId = session.data?.user.id ?? null;
  const userId = confirmedSessionUserId(session.data);
  const network = Network.useNetworkState();
  const online = isNetworkOnline(network);
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [reachable, setReachable] = useState(false);
  const [failing, setFailing] = useState(false);
  const failures = useRef(0);
  const [authInvalid, setAuthInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const refreshing = useRef<{
    generation: number;
    promise: Promise<boolean>;
  } | null>(null);
  const openingNotification = useRef<string | null>(null);
  const handledNotification = useRef<string | null>(null);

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
        Notifications.clearLastNotificationResponse();
        setData(null);
        setReachable(false);
        setAuthInvalid(true);
        setLoading(false);
        const cleanup = await Promise.allSettled([
          clearTaskCache(userId),
          clearUserWidgets(),
        ]);
        if (cleanup.some((result) => result.status === "rejected")) {
          if (generation.current === invalidGeneration)
            setError(
              "アクセス権を確認できず、端末のキャッシュも削除できませんでした。端末のアプリデータを削除してください。",
            );
        } else if (generation.current === invalidGeneration) setError(message);
      };
      const work = (async (): Promise<boolean> => {
        try {
          const next = await api.snapshot(
            {
              platform: "mobile",
              completedHistory: true,
              summaryCardsVersion: 2,
            },
            {
              signal: AbortSignal.timeout(snapshotTimeoutMs(failures.current)),
            },
          );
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
          failures.current = 0;
          setFailing(false);
          setData(next);
          setReachable(true);
          setAuthInvalid(false);
          try {
            const widgets = await api.widgets.read();
            if (currentGeneration === generation.current)
              await publishUserWidgets(
                userId,
                widgetDisplayData(widgets, next.projects),
              );
          } catch {
            if (currentGeneration === generation.current)
              await clearUserWidgets().catch(() => undefined);
          }
          setError(
            cacheError
              ? "オフライン用のタスクを端末に保存できませんでした"
              : null,
          );
          return true;
        } catch (cause) {
          if (currentGeneration !== generation.current) return false;
          if (isUnauthorized(cause)) {
            setReachable(false);
            await invalidate(
              "アクセス権を確認できません。再ログインしてください。",
            );
            return false;
          }
          failures.current += 1;
          setFailing(true);
          if (isReadOnlyAfter(failures.current)) setReachable(false);
          setError(refreshFailureMessage(cause, errorMessage(cause)));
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
    setFailing(false);
    failures.current = 0;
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

  const sessionFailed = Boolean(session.error);
  const confirmedOnline =
    network.isConnected === true && network.isInternetReachable === true;
  useEffect(() => {
    if (session.isPending) return;
    void reconcileUserWidgets(userId, confirmedOnline && !sessionFailed).catch(
      () => {
        setError("ウィジェットの保存データを確認できませんでした");
      },
    );
  }, [userId, confirmedOnline, session.isPending, sessionFailed]);

  useEffect(() => {
    if (!userId || !online) return;
    void refresh();
    void syncPush(userId).catch(() => {
      // Keep the in-app notification path available during transient push failures.
    });
    const timer = setInterval(() => {
      // 失敗中は再試行ループ（バックオフ）だけを唯一のスケジュールにする。
      if (AppState.currentState === "active" && failures.current === 0)
        void refresh();
    }, 60_000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void refresh();
        void syncPush(userId).catch(() => {});
      }
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [online, refresh, userId]);

  useEffect(() => {
    if (!online) setReachable(false);
  }, [online]);

  useEffect(() => {
    if (!userId || !online || (reachable && !failing) || authInvalid) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(async () => {
        try {
          if (AppState.currentState === "active") await refresh();
        } catch {
          // 失敗は refresh 側で状態に反映済み。ループは止めずに次回へ進む。
        } finally {
          if (!cancelled) schedule();
        }
      }, retryDelayMs(failures.current));
    };
    schedule();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [authInvalid, failing, online, reachable, refresh, userId]);

  useEffect(() => {
    const raw =
      notificationResponse?.notification.request.content.data?.notificationId;
    if (raw === undefined || raw === null) {
      handledNotification.current = null;
      return;
    }
    if (
      !data ||
      !userId ||
      !online ||
      authInvalid ||
      !idSchema.safeParse(raw).success ||
      handledNotification.current === raw ||
      openingNotification.current === raw
    )
      return;
    const id = raw as string;
    const requestedGeneration = generation.current;
    openingNotification.current = id;
    void api.notifications
      .get({ id })
      .then(({ notification }) => {
        if (
          generation.current !== requestedGeneration ||
          data.user.id !== userId
        )
          return;
        handledNotification.current = id;
        Notifications.clearLastNotificationResponse();
        if (notification.taskId)
          router.push({
            pathname: "/task/[id]",
            params: { id: notification.taskId },
          });
        else
          router.push({
            pathname: "/",
            params: {
              project: notification.projectId,
              mode: "chat",
              ...(notification.messageId
                ? { message: notification.messageId }
                : {}),
            },
          });
      })
      .catch((cause) => {
        if (generation.current !== requestedGeneration) return;
        const status =
          cause && typeof cause === "object" && "status" in cause
            ? cause.status
            : null;
        if (
          isUnauthorized(cause) ||
          status === 400 ||
          status === 403 ||
          status === 404
        ) {
          handledNotification.current = id;
          Notifications.clearLastNotificationResponse();
        }
      })
      .finally(() => {
        if (openingNotification.current === id)
          openingNotification.current = null;
      });
  }, [authInvalid, data, notificationResponse, online, userId]);

  const logout = useCallback(async () => {
    generation.current += 1;
    Notifications.clearLastNotificationResponse();
    setData(null);
    setReachable(false);
    const cleanup = await Promise.allSettled([
      clearUserWidgets(),
      authUserId ? clearTaskCache(authUserId) : Promise.resolve(),
      authUserId ? disablePush(true) : Promise.resolve(),
    ]);
    const result = await authClient.signOut();
    if (result.error)
      throw new Error("ログアウトできませんでした。再試行してください。");
    if (cleanup.some((item) => item.status === "rejected"))
      throw new Error(
        "ログアウトしましたが、端末内のデータを削除できませんでした。アプリデータを削除してください。",
      );
  }, [authUserId]);

  const confirmSession = useCallback(async () => {
    const result = await authClient.getSession({
      query: { disableCookieCache: true },
    });
    if (result.error || !confirmedSessionUserId(result.data))
      throw new Error(
        "ログイン状態を確認できませんでした。もう一度確認してください。",
      );
    await session.refetch();
    if (userId && !(await refresh(true)))
      throw new Error(
        "ログインは確認できましたが、タスクを読み込めませんでした。もう一度確認してください。",
      );
  }, [session.refetch, refresh, userId]);
  const visibleData = data?.user.id === userId ? data : null;

  return (
    <WorkspaceContext.Provider
      value={{
        data: visibleData,
        userId,
        sessionPending: session.isPending,
        loading,
        online,
        editable: online && reachable && !authInvalid && Boolean(visibleData),
        authInvalid,
        error,
        refresh,
        logout,
        confirmSession,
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
