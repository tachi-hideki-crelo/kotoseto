import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { Message, Snapshot } from "@taskroom/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";

export function useChatRead(
  snapshot: Snapshot,
  projectId: string,
  enabled: boolean,
) {
  const client = useQueryClient();
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const current = useMemo(
    () => snapshot.messages.filter((m) => m.projectId === projectId),
    [snapshot.messages, projectId],
  );
  const state = snapshot.chatStates?.[projectId];
  const currentSequence = current.reduce(
    (max, m) => Math.max(max, m.sequence ?? 0),
    0,
  );
  // The global snapshot can be filled by other projects. Fetch this project's
  // newest posts before acknowledging them, rather than reading an unseen cursor.
  const recent = useQuery({
    queryKey: [
      "chat-recent",
      snapshot.user.id,
      projectId,
      state?.latestSequence ?? 0,
    ],
    queryFn: () => api.messages.recent({ projectId }),
    enabled:
      enabled && visible && currentSequence < (state?.latestSequence ?? 0),
    placeholderData: keepPreviousData,
    retry: false,
    gcTime: 60000,
  });
  const messages = useMemo(() => {
    const byId = new Map<string, Message>();
    for (const message of [...(recent.data ?? []), ...current]) {
      const previous = byId.get(message.id);
      if (!previous || previous.version <= message.version)
        byId.set(message.id, message);
    }
    return [...byId.values()].sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
  }, [current, recent.data]);
  const through = messages.reduce<Message | undefined>(
    (last, message) =>
      (message.sequence ?? 0) > (last?.sequence ?? 0) ? message : last,
    undefined,
  );
  const acknowledged = useRef(0);
  const { mutate, isPending, error, reset } = useMutation({
    mutationFn: (throughId: string) =>
      api.messages.read({ projectId, throughId }),
    retry: false,
    onSuccess: (result) => {
      acknowledged.current = Math.max(
        acknowledged.current,
        result.lastReadSequence,
      );
      void client.invalidateQueries({ queryKey: ["workspace"] });
    },
  });
  const throughId = through?.id;
  const throughSequence = through?.sequence ?? 0;
  const lastReadSequence = state?.lastReadSequence ?? 0;
  useEffect(() => {
    if (
      enabled &&
      visible &&
      !recent.isFetching &&
      !recent.isError &&
      !isPending &&
      !error &&
      throughId &&
      throughSequence > Math.max(lastReadSequence, acknowledged.current)
    )
      mutate(throughId);
  }, [
    enabled,
    visible,
    recent.isFetching,
    recent.isError,
    isPending,
    error,
    throughId,
    throughSequence,
    lastReadSequence,
    mutate,
  ]);
  return { messages, readError: error, retryRead: reset, recent };
}
