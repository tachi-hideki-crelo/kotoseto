import { useQueryClient } from "@tanstack/react-query";
import {
  type FriendCandidate,
  friendPerson,
  type Snapshot,
} from "@taskroom/shared";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { refreshWorkspaceSnapshot } from "../lib/refresh-workspace";
import { Avatar, Button, Modal } from "./common";

export function FriendPrompt({
  candidate,
  disabled,
  onClose,
  onAdded,
}: {
  candidate: FriendCandidate;
  disabled: boolean;
  onClose: () => void;
  onAdded?: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [committed, setCommitted] = useState(false),
    [error, setError] = useState<string | null>(null);
  const lock = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const queryClient = useQueryClient();
  const ownerId = queryClient.getQueryData<Snapshot | null>(["workspace"])?.user
    .id;
  async function add() {
    if (lock.current || (!committed && disabled)) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    let saved = committed;
    try {
      if (!ownerId) throw new Error("ログイン状態を確認してください。");
      if (!saved) {
        await api.friends.add({
          ...candidate.source,
          operationId: crypto.randomUUID(),
        });
        if (!mounted.current) return;
        saved = true;
        setCommitted(true);
      }
      await refreshWorkspaceSnapshot(queryClient, ownerId);
      await Promise.all([
        queryClient.invalidateQueries(
          { queryKey: ["friends"] },
          { throwOnError: true, cancelRefetch: false },
        ),
        queryClient.invalidateQueries(
          { queryKey: ["friend-candidates"] },
          { throwOnError: true, cancelRefetch: false },
        ),
      ]);
      if (mounted.current) {
        toast.success("ともだちリストに追加しました");
        onAdded?.();
        onClose();
      }
    } catch (cause) {
      if (mounted.current)
        setError(
          `${saved ? "追加は完了しました。" : ""}${errorMessage(cause)}`,
        );
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <Modal
      title="ともだちリストに追加"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="modal-body stack-form">
        <p>このアカウントをともだちリストに追加しますか？</p>
        <div className="member-row">
          <Avatar person={friendPerson(candidate)} />
          <div>
            <strong>{candidate.name}</strong>
            <small>{candidate.email}</small>
          </div>
        </div>
        <p className="form-hint">
          自分だけのリストに保存し、次回のプロジェクト招待で選択できます。
        </p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="task-delete-actions">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {committed ? "閉じる" : "今回は追加しない"}
          </Button>
          <Button
            disabled={busy || (!committed && disabled)}
            onClick={() => void add()}
          >
            {busy
              ? committed
                ? "読み込み中…"
                : "追加中…"
              : committed
                ? "再読み込み"
                : "ともだちリストに追加"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
