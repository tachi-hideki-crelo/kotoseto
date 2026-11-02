import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Snapshot } from "@taskroom/shared";
import { useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { Avatar, Button } from "./common";
import { refreshAfterSafetyChange } from "./SafetyMenu";

export default function BlockedUsersSettings({
  snapshot,
  disabled,
}: {
  snapshot: Snapshot;
  disabled: boolean;
}) {
  const userId = snapshot.user.id;
  const queryClient = useQueryClient();
  const blocks = useQuery({
    queryKey: ["blocks", userId],
    queryFn: () => api.blocks.list(),
    refetchOnMount: "always",
  });
  const [pending, setPending] = useState<string[]>([]),
    [errors, setErrors] = useState<Record<string, string>>({});
  // One request at a time per person; another row is not held up by it.
  const locked = useRef(new Set<string>());
  // One operation id per person: a retry after a failure reuses it, and a
  // request for someone else does not replace it.
  const operations = useRef(new Map<string, string>());
  async function unblock(target: { userId: string; name: string }) {
    const { userId: id, name } = target;
    if (disabled || locked.current.has(id)) return;
    locked.current.add(id);
    setPending((ids) => [...ids, id]);
    setErrors(({ [id]: _cleared, ...rest }) => rest);
    let operationId = operations.current.get(id);
    if (!operationId) {
      operationId = crypto.randomUUID();
      operations.current.set(id, operationId);
    }
    try {
      await api.blocks.remove({ userId: id, operationId });
      operations.current.delete(id);
      queryClient.setQueryData<typeof blocks.data>(["blocks", userId], (list) =>
        list?.filter((block) => block.userId !== id),
      );
      await refreshAfterSafetyChange(queryClient, userId);
    } catch (cause) {
      setErrors((current) => ({
        ...current,
        [id]: `${name}のブロックを解除できませんでした。${errorMessage(cause)}`,
      }));
    } finally {
      locked.current.delete(id);
      setPending((ids) => ids.filter((pendingId) => pendingId !== id));
    }
  }
  return (
    <>
      <h3>ブロック中のユーザー</h3>
      {blocks.isPending ? (
        <p>読み込み中…</p>
      ) : blocks.isError && !blocks.data ? (
        <p className="form-error" role="alert">
          {errorMessage(blocks.error)}
          <Button variant="ghost" onClick={() => void blocks.refetch()}>
            再試行
          </Button>
        </p>
      ) : !blocks.data?.length ? (
        <p className="muted small">ブロック中のユーザーはいません。</p>
      ) : (
        blocks.data.map((block) => (
          <div className="member-row" key={block.userId}>
            <Avatar
              person={{
                id: block.userId,
                name: block.name,
                image: block.image ?? undefined,
              }}
            />
            <div>
              <strong>{block.name}</strong>
            </div>
            <Button
              variant="ghost"
              disabled={disabled || pending.includes(block.userId)}
              aria-label={`${block.name}のブロックを解除`}
              onClick={() => void unblock(block)}
            >
              解除
            </Button>
          </div>
        ))
      )}
      {Object.entries(errors).map(([id, text]) => (
        <p className="form-error" role="alert" key={id}>
          {text}
        </p>
      ))}
    </>
  );
}
