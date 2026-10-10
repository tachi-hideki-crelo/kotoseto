import type { Message, Snapshot } from "@taskroom/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { api, errorMessage } from "./api";

export function mergeChatMessages(projectId: string, ...groups: Message[][]) {
  const messages = new Map<string, Message>();
  for (const group of groups) {
    for (const message of group) {
      if (message.projectId !== projectId) continue;
      const previous = messages.get(message.id);
      if (!previous || previous.version <= message.version)
        messages.set(message.id, message);
    }
  }
  return [...messages.values()].sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}

// A read cursor always refers to a post actually loaded into the conversation.
// Loading a project picker or a search result must not acknowledge unseen posts.
export function useChatRead(
  snapshot: Snapshot | null,
  projectId: string | null,
  enabled: boolean,
  onRefresh: () => Promise<boolean>,
) {
  const [active, setActive] = useState(AppState.currentState === "active");
  const [recent, setRecent] = useState<{
    key: string;
    messages: Message[];
  } | null>(null);
  const [readRevision, setReadRevision] = useState(0);
  const [failure, setFailure] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const acknowledged = useRef(new Map<string, number>());
  const inFlight = useRef(new Map<string, symbol>());
  const mounted = useRef(true);
  const recentRequest = useRef(0);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  const key = `${snapshot?.user.id ?? ""}:${projectId ?? ""}`;
  const allowed = enabled && active && Boolean(snapshot && projectId);
  const current = useMemo(
    () =>
      snapshot?.messages.filter((message) => message.projectId === projectId) ??
      [],
    [snapshot?.messages, projectId],
  );
  const state = projectId ? snapshot?.chatStates?.[projectId] : undefined;
  const latestSequence = state?.latestSequence ?? 0;
  const currentSequence = current.reduce(
    (max, message) => Math.max(max, message.sequence ?? 0),
    0,
  );
  useEffect(() => {
    mounted.current = true;
    const listener = AppState.addEventListener("change", (value) =>
      setActive(value === "active"),
    );
    return () => {
      mounted.current = false;
      listener.remove();
    };
  }, []);
  const loadRecent = useCallback(() => {
    if (!allowed || !projectId || currentSequence >= latestSequence) return;
    const revision = ++recentRequest.current;
    setFailure(null);
    void api.messages.recent({ projectId }).then(
      (messages) => {
        if (mounted.current && recentRequest.current === revision)
          setRecent({ key, messages });
      },
      (cause: unknown) => {
        if (mounted.current && recentRequest.current === revision)
          setFailure({ key, message: errorMessage(cause) });
      },
    );
  }, [allowed, projectId, key, latestSequence, currentSequence]);
  useEffect(() => {
    loadRecent();
    return () => {
      recentRequest.current++;
    };
  }, [loadRecent]);
  const messages = useMemo(
    () =>
      projectId
        ? mergeChatMessages(
            projectId,
            recent?.key === key ? recent.messages : [],
            current,
          )
        : [],
    [projectId, key, recent, current],
  );
  const through = messages.reduce<Message | undefined>(
    (last, message) =>
      (message.sequence ?? 0) > (last?.sequence ?? 0) ? message : last,
    undefined,
  );
  const throughId = through?.id;
  const throughSequence = through?.sequence ?? 0;
  const lastReadSequence = state?.lastReadSequence ?? 0;
  const missingRecent =
    currentSequence < latestSequence &&
    (recent?.key !== key ||
      messages.reduce(
        (max, message) => Math.max(max, message.sequence ?? 0),
        0,
      ) < latestSequence);
  const error = failure?.key === key ? failure.message : null;
  useEffect(() => {
    if (
      !allowed ||
      !projectId ||
      !throughId ||
      missingRecent ||
      inFlight.current.has(key) ||
      error ||
      throughSequence <=
        Math.max(lastReadSequence, acknowledged.current.get(key) ?? 0)
    )
      return;
    let currentRequest = true;
    const request = Symbol(`chat-read-${readRevision}`);
    inFlight.current.set(key, request);
    void api.messages
      .read({ projectId, throughId })
      .then(
        (result) => {
          acknowledged.current.set(
            key,
            Math.max(
              result.lastReadSequence,
              acknowledged.current.get(key) ?? 0,
            ),
          );
          if (mounted.current) void refresh.current();
        },
        (cause: unknown) => {
          if (currentRequest) setFailure({ key, message: errorMessage(cause) });
        },
      )
      .finally(() => {
        if (inFlight.current.get(key) === request) inFlight.current.delete(key);
        if (mounted.current) setReadRevision((value) => value + 1);
      });
    return () => {
      currentRequest = false;
    };
  }, [
    allowed,
    projectId,
    key,
    throughId,
    throughSequence,
    lastReadSequence,
    missingRecent,
    error,
    readRevision,
  ]);
  return {
    messages,
    error,
    loading: allowed && missingRecent && !error,
    retry: () => {
      setFailure(null);
      loadRecent();
    },
  };
}
