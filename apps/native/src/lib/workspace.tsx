import {
  idSchema,
  type Snapshot,
  type TaskCategory,
  withCategory,
} from "@taskroom/shared";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import * as SecureStore from "expo-secure-store";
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
import {
  localCleanupFailed,
  loggedOutButLocalDataKept,
} from "./account-deletion";
import { api, errorMessage, isUnauthorized } from "./api";
import { API_ORIGIN, AUTH_STORAGE_PREFIX, authClient } from "./auth";
import { clearTaskCache, loadTaskCache, saveTaskCache } from "./cache";
import { useNetworkState } from "./network-state";
import { disablePush, syncPush } from "./push";
import { clearRecentEmojis } from "./recent-emojis";
import {
  isForegroundState,
  isNetworkOnline,
  isReadOnlyAfter,
  refreshFailureMessage,
  retryDelayMs,
  snapshotTimeoutMs,
} from "./refresh-policy";
import { clearReportedMessages } from "./reported-messages";
import { confirmedSessionUserId } from "./session-confirmation";
import { resetStoredSession } from "./session-storage";
import { createSignOutGate } from "./sign-out-gate";
import {
  REFRESH_DEBOUNCE_MS,
  reconnectDelayMs,
  shouldRefreshOnMessage,
  syncScopes,
  syncSocketUrl,
} from "./sync-socket";
import { markOpenedByNotification, notificationLaunch } from "./welcome-guide";
import { syncWidgets } from "./widget-sync";
import {
  clearUserWidgets,
  loseUserWidgetsLogin,
  publishUserWidgets,
  reconcileUserWidgets,
  renewWidgetKey,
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
  // Shows a saved category at once, before the next refresh brings it.
  rememberCategory: (saved: TaskCategory) => void;
  logout: () => Promise<void>;
  // While true, nothing may be saved on the device for this user.
  isSigningOut: () => boolean;
  // Resolves to false when some local data could not be cleared.
  forgetAccount: () => Promise<boolean>;
  confirmSession: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function WorkspaceProvider({ children }: PropsWithChildren) {
  const notificationResponse = Notifications.useLastNotificationResponse();
  // Marked while rendering, before any screen's effects run, so the home's
  // welcome guide never opens ahead of the screen this notification opens.
  if (notificationLaunch(notificationResponse)) markOpenedByNotification();
  const session = authClient.useSession();
  const authUserId = session.data?.user.id ?? null;
  const userId = confirmedSessionUserId(session.data);
  const loginId = session.data?.session.id;
  const network = useNetworkState();
  const online = isNetworkOnline(network);
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [reachable, setReachable] = useState(false);
  const [failing, setFailing] = useState(false);
  const failures = useRef(0);
  const [authInvalid, setAuthInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [foreground, setForeground] = useState(() =>
    isForegroundState(AppState.currentState),
  );
  const wasBackground = useRef(!isForegroundState(AppState.currentState));
  const generation = useRef(0);
  const refreshing = useRef<{
    generation: number;
    promise: Promise<boolean>;
    controller: AbortController;
    superseded: boolean;
  } | null>(null);
  const [signOutGate] = useState(createSignOutGate);
  const openingNotification = useRef<string | null>(null);
  const handledNotification = useRef<string | null>(null);

  const refresh = useCallback(
    async (afterWrite = false): Promise<boolean> => {
      if (
        !userId ||
        !online ||
        signOutGate.isClosed() ||
        !isForegroundState(AppState.currentState)
      )
        return false;
      const requestedGeneration = generation.current;
      while (refreshing.current?.generation === requestedGeneration) {
        if (!afterWrite) return false;
        await refreshing.current.promise;
        if (generation.current !== requestedGeneration) return false;
      }
      if (generation.current !== requestedGeneration) return false;
      const currentGeneration = requestedGeneration;
      setLoading(true);
      const invalidate = async (
        message: string,
        clearWidgets: () => Promise<void>,
      ): Promise<void> => {
        const invalidGeneration = ++generation.current;
        Notifications.clearLastNotificationResponse();
        setData(null);
        setReachable(false);
        setAuthInvalid(true);
        setLoading(false);
        const cleanup = await Promise.allSettled([
          clearTaskCache(userId),
          clearWidgets(),
        ]);
        if (cleanup.some((result) => result.status === "rejected")) {
          if (generation.current === invalidGeneration)
            setError(
              "アクセス権を確認できず、端末のキャッシュも削除できませんでした。端末のアプリデータを削除してください。",
            );
        } else if (generation.current === invalidGeneration) setError(message);
      };
      const controller = new AbortController();
      const entry = {
        generation: currentGeneration,
        promise: Promise.resolve(false),
        controller,
        superseded: false,
      };
      const timeout = setTimeout(
        () =>
          controller.abort(
            Object.assign(new Error("通信がタイムアウトしました"), {
              name: "TimeoutError",
            }),
          ),
        snapshotTimeoutMs(failures.current),
      );
      const work = (async (): Promise<boolean> => {
        try {
          const next = await api.snapshot(
            {
              platform: "mobile",
              completedHistory: true,
              summaryCardsVersion: 2,
            },
            { signal: controller.signal },
          );
          if (currentGeneration !== generation.current) return false;
          if (next.user.id !== userId) {
            await invalidate(
              "ログイン状態を確認できません。再ログインしてください。",
              clearUserWidgets,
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
          const published = await syncWidgets({
            read: () =>
              api.widgets.read(undefined, { signal: controller.signal }),
            publish: (widgets) =>
              publishUserWidgets(
                userId,
                widgetDisplayData(
                  widgets,
                  next.projects,
                  next.layout.theme,
                  next.layout.completedTaskVisibility,
                ),
              ),
            clear: clearUserWidgets,
            loseLogin: loseUserWidgetsLogin,
            // 復帰時に打ち切っただけなら、表示中のウィジェットは消さない。
            isCurrent: () =>
              currentGeneration === generation.current &&
              !controller.signal.aborted,
            unauthorized: isUnauthorized,
          });
          if (published && loginId && currentGeneration === generation.current)
            void renewWidgetKey(userId, loginId);
          setError(
            cacheError
              ? "オフライン用のタスクを端末に保存できませんでした"
              : null,
          );
          return true;
        } catch (cause) {
          if (currentGeneration !== generation.current) return false;
          // 復帰時に打ち切った取得や、バックグラウンドで通信を止められた取得は、
          // 接続不良として数えない。
          if (entry.superseded || !isForegroundState(AppState.currentState))
            return false;
          if (isUnauthorized(cause)) {
            setReachable(false);
            await invalidate(
              "アクセス権を確認できません。再ログインしてください。",
              loseUserWidgetsLogin,
            );
            return false;
          }
          failures.current += 1;
          setFailing(true);
          if (isReadOnlyAfter(failures.current)) setReachable(false);
          setError(refreshFailureMessage(cause, errorMessage(cause)));
          return false;
        } finally {
          clearTimeout(timeout);
          if (currentGeneration === generation.current) setLoading(false);
        }
      })();
      entry.promise = work.finally(() => {
        if (refreshing.current === entry) refreshing.current = null;
      });
      refreshing.current = entry;
      return entry.promise;
    },
    [online, userId, loginId, signOutGate],
  );

  // バックグラウンドから戻ったときは、裏で止まったままの取得を打ち切り、
  // 失敗回数も数え直してすぐに取り直す。止まった取得を待つと閲覧のみのまま残る。
  const resume = useCallback(async (): Promise<boolean> => {
    failures.current = 0;
    setFailing(false);
    const running = refreshing.current;
    if (running) {
      running.superseded = true;
      running.controller.abort();
      await running.promise;
    }
    return refresh();
  }, [refresh]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (!isForegroundState(state)) wasBackground.current = true;
      setForeground(isForegroundState(state));
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    signOutGate.open();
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
  }, [userId, signOutGate]);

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
    // 切断と判定されている間に画面へ戻った場合も、接続が戻った時点で復帰として取り直す。
    const resumed =
      wasBackground.current && isForegroundState(AppState.currentState);
    if (resumed) wasBackground.current = false;
    void (resumed ? resume() : refresh());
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
        const resumed = wasBackground.current;
        wasBackground.current = false;
        void (resumed ? resume() : refresh());
        void syncPush(userId).catch(() => {});
      }
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [online, refresh, resume, userId]);

  useEffect(() => {
    if (!online) setReachable(false);
  }, [online]);

  // 他の人や他の端末で変更があったらすぐ反映する。通信が切れた場合は上の定期取得が補う。
  // バックグラウンドでは閉じ、復帰時に張り直す（裏で切れたまま応答しない接続を残さない）。
  const scopesKey = syncScopes(
    data?.user.id === userId ? data.projects.map((project) => project.id) : [],
  ).join(",");
  useEffect(() => {
    if (!userId || !online || authInvalid || !foreground) return;
    let stopped = false;
    const sockets = new Set<WebSocket>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (stopped || refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        // 取得中に届いた変更も取りこぼさないよう、進行中の取得を待ってから再取得する。
        if (!stopped) void refresh(true);
      }, REFRESH_DEBOUNCE_MS);
    };
    const connect = async (projectId: string, attempt: number) => {
      if (stopped) return;
      const retry = (next: number) => {
        if (stopped) return;
        const timer = setTimeout(() => {
          timers.delete(timer);
          void connect(projectId, next);
        }, reconnectDelayMs(next));
        timers.add(timer);
      };
      let cookie: string;
      try {
        cookie = await authClient.getCookie();
      } catch {
        return retry(attempt + 1);
      }
      if (stopped) return;
      let opened = false;
      let socket: WebSocket;
      try {
        // React Native の WebSocket だけが、認証用の Cookie を送る第3引数を持つ。
        socket = new (
          WebSocket as unknown as new (
            url: string,
            protocols?: string | string[] | null,
            options?: { headers: Record<string, string> },
          ) => WebSocket
        )(syncSocketUrl(API_ORIGIN, projectId), null, {
          headers: cookie ? { Cookie: cookie } : {},
        });
      } catch {
        return retry(attempt + 1);
      }
      sockets.add(socket);
      socket.onopen = () => {
        opened = true;
        // 接続できていなかった間の変更を取り込む。
        if (attempt > 0) scheduleRefresh();
      };
      socket.onmessage = (event) => {
        if (shouldRefreshOnMessage(event.data)) scheduleRefresh();
      };
      socket.onerror = () => {};
      socket.onclose = () => {
        sockets.delete(socket);
        retry(opened ? 1 : attempt + 1);
      };
    };
    for (const scope of scopesKey.split(",")) void connect(scope, 0);
    return () => {
      stopped = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      for (const timer of timers) clearTimeout(timer);
      for (const socket of sockets) socket.close();
    };
  }, [authInvalid, foreground, online, refresh, scopesKey, userId]);

  useEffect(() => {
    if (
      !userId ||
      !online ||
      !foreground ||
      (reachable && !failing) ||
      authInvalid
    )
      return;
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
  }, [authInvalid, failing, foreground, online, reachable, refresh, userId]);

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
              mode: notification.kind === "retention" ? "page" : "chat",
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

  // Drops the signed-in user's data from this device (widgets, task cache,
  // push registration) and stops showing it.
  const clearLocalData = useCallback(async () => {
    generation.current += 1;
    refreshing.current?.controller.abort();
    Notifications.clearLastNotificationResponse();
    setData(null);
    setReachable(false);
    return Promise.allSettled([
      clearUserWidgets(),
      authUserId ? clearTaskCache(authUserId) : Promise.resolve(),
      authUserId ? disablePush(true) : Promise.resolve(),
    ]);
  }, [authUserId]);

  const logout = useCallback(async () => {
    const cleanup = await signOutGate.run(async () => {
      const cleared = await clearLocalData();
      const result = await authClient.signOut();
      if (result.error)
        throw new Error("ログアウトできませんでした。再試行してください。");
      return cleared;
    });
    if (localCleanupFailed(cleanup)) throw new Error(loggedOutButLocalDataKept);
  }, [clearLocalData, signOutGate]);

  // After the server deleted the account: same cleanup as logout, but a failed
  // sign-out is harmless (the server already removed every session). The
  // stored session is reset either way so the app cannot reuse the dead cookie.
  // Reported-message and emoji memory is dropped here only: logout keeps it so a post
  // reported earlier stays folded after signing back in.
  const forgetAccount = useCallback(async () => {
    const cleanup = await signOutGate.run(async () => {
      const cleared = await clearLocalData();
      if (authUserId) {
        clearReportedMessages(authUserId);
        clearRecentEmojis(authUserId);
      }
      await authClient.signOut().catch(() => undefined);
      return cleared;
    });
    const stored = await resetStoredSession(SecureStore, AUTH_STORAGE_PREFIX);
    if (stored.left) await session.refetch().catch(() => undefined);
    return stored.ok && !localCleanupFailed(cleanup);
  }, [authUserId, clearLocalData, session.refetch, signOutGate]);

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
  const rememberCategory = useCallback(
    (saved: TaskCategory) =>
      setData((current) =>
        // Another person may have signed in while it was being saved.
        current && current.user.id === userId
          ? { ...current, categories: withCategory(current.categories, saved) }
          : current,
      ),
    [userId],
  );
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
        rememberCategory,
        logout,
        isSigningOut: signOutGate.isClosed,
        forgetAccount,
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
