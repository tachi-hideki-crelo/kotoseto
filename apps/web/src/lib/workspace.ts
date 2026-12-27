import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CACHE_TTL, type Snapshot } from "@taskroom/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, unauthorized } from "./api";
import { cacheGeneration, clearCache, loadCache, saveCache } from "./cache";

export function useWorkspace() {
  const client = useQueryClient();
  const [online, setOnline] = useState(navigator.onLine);
  const [cacheLoaded, setCacheLoaded] = useState(false);
  const [fallbackCache, setFallbackCache] = useState<{
    snapshot: Snapshot;
    generation: ReturnType<typeof cacheGeneration>;
  } | null>(null);
  const cacheWarning = useRef(false);
  const warnCache = useCallback(() => {
    if (!cacheWarning.current)
      toast.error(
        "このブラウザにオフライン用データを保存できません。オンラインでご利用ください。",
      );
    cacheWarning.current = true;
  }, []);
  const query = useQuery({
    queryKey: ["workspace"],
    queryFn: async () => {
      const generation = cacheGeneration();
      try {
        const data = await api.snapshot({
          completedHistory: true,
          summaryCardsVersion: 2,
        });
        if (generation !== cacheGeneration()) return null;
        await saveCache(data, generation).catch(warnCache);
        return generation === cacheGeneration() ? data : null;
      } catch (error) {
        if (!unauthorized(error)) throw error;
        if (generation !== cacheGeneration()) return null;
        setFallbackCache(null);
        client.setQueryData(["workspace"], null);
        await clearCache().catch(warnCache);
        return null;
      }
    },
    retry: false,
    enabled: online,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: () => (document.hidden ? false : 60000),
    staleTime: 10000,
  });
  const refresh = useCallback(async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["workspace"] }),
      client.invalidateQueries({ queryKey: ["completed-history"] }),
      client.invalidateQueries({ queryKey: ["task-summary"] }),
      client.invalidateQueries({ queryKey: ["task-summary-details"] }),
      client.invalidateQueries({ queryKey: ["calendar-day"] }),
      client.invalidateQueries({ queryKey: ["task-detail"] }),
      client.invalidateQueries({ queryKey: ["chat-recent"] }),
      client.invalidateQueries({ queryKey: ["completion-preference"] }),
      client.invalidateQueries({ queryKey: ["plan-status"] }),
    ]);
  }, [client]);
  useEffect(() => {
    if (!query.isError || query.data) return;
    let active = true;
    const generation = cacheGeneration();
    void loadCache()
      .then((cached) => {
        if (active && generation === cacheGeneration())
          setFallbackCache(cached ? { snapshot: cached, generation } : null);
      })
      .catch(warnCache);
    return () => {
      active = false;
    };
  }, [query.isError, query.data, warnCache]);
  const data =
    query.data ??
    (query.isError && fallbackCache?.generation === cacheGeneration()
      ? fallbackCache.snapshot
      : query.data);
  useEffect(() => {
    const on = () => {
      setOnline(true);
      void refresh();
    };
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    if (!navigator.onLine) {
      const generation = cacheGeneration();
      void loadCache()
        .then((data) => {
          if (generation === cacheGeneration())
            client.setQueryData(["workspace"], data);
        })
        .catch(warnCache)
        .finally(() => setCacheLoaded(true));
    } else setCacheLoaded(true);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, [client, refresh, warnCache]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (
        (!navigator.onLine || query.isError) &&
        data &&
        Date.now() - Date.parse(data.serverTime) >= CACHE_TTL
      ) {
        setFallbackCache(null);
        client.setQueryData(["workspace"], null);
        void clearCache().catch(warnCache);
      }
    }, 30000);
    return () => clearInterval(timer);
  }, [data, query.isError, client, warnCache]);
  const scopesKey = query.data
    ? ["", ...query.data.projects.map((p) => p.id)].join(",")
    : "";
  const userId = query.data?.user.id;
  useEffect(() => {
    if (!online || !userId) return;
    let stopped = false;
    const openedScopes = new Set<string>();
    const sockets = new Set<WebSocket>(),
      timers = new Set<number>();
    let refreshScheduled = false;
    let initialSnapshotTimer: number | undefined;
    function scheduleRefresh() {
      if (stopped || refreshScheduled) return;
      refreshScheduled = true;
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        refreshScheduled = false;
        if (!stopped) void refresh();
      }, 150);
      timers.add(timer);
    }
    function connect(projectId: string) {
      if (stopped) return;
      const url = new URL("/api/sync", window.location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      if (projectId) url.searchParams.set("projectId", projectId);
      const socket = new WebSocket(url);
      sockets.add(socket);
      socket.onopen = () => {
        if (stopped) return;
        // Close the gap between the initial reads and the sync connection.
        // Keep failed detail/history reads on their explicit retry screen.
        if (openedScopes.has(projectId)) scheduleRefresh();
        else {
          openedScopes.add(projectId);
          if (initialSnapshotTimer !== undefined) {
            clearTimeout(initialSnapshotTimer);
            timers.delete(initialSnapshotTimer);
          }
          initialSnapshotTimer = window.setTimeout(() => {
            if (initialSnapshotTimer !== undefined)
              timers.delete(initialSnapshotTimer);
            initialSnapshotTimer = undefined;
            if (!stopped)
              void client.invalidateQueries(
                {
                  predicate: (query) =>
                    query.queryKey[0] === "workspace" ||
                    (query.state.status === "success" &&
                      [
                        "completed-history",
                        "task-summary",
                        "task-summary-details",
                        "calendar-day",
                        "task-detail",
                        "chat-recent",
                        "plan-status",
                      ].includes(String(query.queryKey[0]))),
                },
                { cancelRefetch: false },
              );
          }, 150);
          timers.add(initialSnapshotTimer);
        }
      };
      socket.onmessage = (event) => {
        if (event.data === "pong") return;
        let data: { type?: string };
        try {
          data = JSON.parse(event.data);
        } catch {
          console.warn("sync_invalid_message");
          return;
        }
        if (data.type === "access-revoked") {
          setFallbackCache(null);
          client.setQueryData(["workspace"], null);
          void clearCache().catch(warnCache);
          void refresh();
          return;
        }
        scheduleRefresh();
      };
      socket.onclose = () => {
        sockets.delete(socket);
        if (!stopped) {
          const timer = window.setTimeout(
            () => {
              timers.delete(timer);
              connect(projectId);
            },
            3000 + Math.random() * 2000,
          );
          timers.add(timer);
        }
      };
    }
    for (const scope of scopesKey.split(",")) connect(scope);
    return () => {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      for (const socket of sockets) socket.close();
    };
  }, [online, scopesKey, userId, client, refresh, warnCache]);
  useEffect(() => {
    const channel = new BroadcastChannel("taskroom-session");
    channel.onmessage = (e) => {
      if (e.data === "logout") {
        setFallbackCache(null);
        client.clear();
        void clearCache()
          .catch(warnCache)
          .finally(() => window.location.reload());
      }
    };
    return () => channel.close();
  }, [client, warnCache]);
  return { ...query, data, online, cacheLoaded, refresh };
}
export function useOperation() {
  const previous = useRef<{ value: string; id: string } | null>(null);
  const operation = (value: unknown) => {
    const serialized = JSON.stringify(value);
    if (previous.current?.value !== serialized)
      previous.current = { value: serialized, id: crypto.randomUUID() };
    return previous.current.id;
  };
  // After a success, the next identical request is a new operation.
  operation.reset = () => {
    previous.current = null;
  };
  return operation;
}
