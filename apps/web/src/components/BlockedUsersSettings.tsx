import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Snapshot } from "@taskroom/shared";
import { useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useOperation } from "../lib/workspace";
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
  const [pending, setPending] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null);
  // One unblock at a time per row; a different row is not blocked by it.
  const locked = useRef(new Set<string>());
  // A retry of the same person after a failure reuses the operation id.
  const operation = useOperation();
  async function unblock(target: string) {
    if (disabled || locked.current.has(target)) return;
    locked.current.add(target);
    setPending(target);
    setError(null);
    try {
      await api.blocks.remove({
        userId: target,
        operationId: operation({ unblock: target }),
      });
      operation.reset();
      queryClient.setQueryData<typeof blocks.data>(["blocks", userId], (list) =>
        list?.filter((block) => block.userId !== target),
      );
      await refreshAfterSafetyChange(queryClient, userId);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      locked.current.delete(target);
      setPending((current) => (current === target ? null : current));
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
              disabled={disabled || pending === block.userId}
              aria-label={`${block.name}のブロックを解除`}
              onClick={() => void unblock(block.userId)}
            >
              ブロックを解除
            </Button>
          </div>
        ))
      )}
      {error && (
        <p className="form-error" role="alert">
          ブロックを解除できませんでした。{error}
        </p>
      )}
    </>
  );
}
