import { useInfiniteQuery } from "@tanstack/react-query";
import type { Friend, FriendCandidate } from "@taskroom/shared";
import { Copy, Mail, UsersRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { useRevealPlanLimit } from "../lib/plan-limit";
import { useOperation } from "../lib/workspace";
import { Button, Field } from "./common";
import { FriendPrompt } from "./FriendPrompt";

type Cursor = { createdAt: string; id: string } | null;
export function ProjectInvitation({
  projectId,
  userId,
  syncRevision,
  disabled,
}: {
  projectId: string;
  userId: string;
  syncRevision: string;
  disabled: boolean;
}) {
  const friends = useInfiniteQuery({
    queryKey: ["friends", userId],
    initialPageParam: null as Cursor,
    queryFn: ({ pageParam }) =>
      api.friends.list({ cursor: pageParam ?? undefined }),
    getNextPageParam: (page) => page.nextCursor,
  });
  const [email, setEmail] = useState(""),
    [friendId, setFriendId] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const [errorRef, reveal] = useRevealPlanLimit<HTMLParagraphElement>();
  const [selectedFriend, setSelectedFriend] = useState<Friend | null>(null);
  const [result, setResult] = useState<Awaited<
      ReturnType<typeof api.invitations.create>
    > | null>(null),
    [prompt, setPrompt] = useState<FriendCandidate | null>(null);
  const lock = useRef(false),
    operation = useOperation();
  const generation = useRef(0);
  useEffect(() => {
    void friends.refetch();
  }, [syncRevision, friends.refetch]);
  useEffect(() => {
    let current = true;
    if (
      friendId &&
      friends.isSuccess &&
      !friends.isFetching &&
      !friends.data.pages.some((page) =>
        page.friends.some((friend) => friend.id === friendId),
      )
    ) {
      void api.friends
        .get({ id: friendId })
        .then(({ friend }) => {
          if (!current) return;
          setSelectedFriend(friend);
          if (!friend) {
            setFriendId("");
            setResult(null);
            setError(null);
          }
        })
        .catch((cause) => {
          if (current) setError(errorMessage(cause));
        });
    }
    return () => {
      current = false;
    };
  }, [friendId, friends.data, friends.isFetching, friends.isSuccess]);
  const newInvitationRequired =
    result?.mailStatus === "failed" && result.mailRetryable === false;
  async function invite(event: React.FormEvent) {
    event.preventDefault();
    if (disabled || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    const fields = {
      projectId,
      ...(friendId ? { friendId } : { email: email.trim() }),
    };
    try {
      const created = await api.invitations.create({
        ...fields,
        operationId: operation({ ...fields, generation: generation.current }),
      });
      setResult(created);
      if (created.mailRetryable === false) generation.current += 1;
      if (created.mailError) setError(created.mailError);
      if (!created.friendCandidate.isFriend) setPrompt(created.friendCandidate);
    } catch (cause) {
      setError(errorMessage(cause));
      reveal(cause);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function resend() {
    if (!result || disabled || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      const delivery = await api.invitations.resend({ id: result.id });
      setResult({ ...result, ...delivery });
      if (delivery.mailRetryable === false) generation.current += 1;
      setError(delivery.mailError);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <form onSubmit={invite} className="stack-form invite-form">
        <Field label="ともだちリストから選ぶ">
          <select
            value={friendId}
            disabled={disabled || busy || friends.isPending}
            onChange={(event) => {
              setFriendId(event.target.value);
              setSelectedFriend(
                friends.data?.pages
                  .flatMap((page) => page.friends)
                  .find((friend) => friend.id === event.target.value) ?? null,
              );
              setResult(null);
              setError(null);
            }}
          >
            <option value="">メールアドレスで招待する</option>
            {selectedFriend &&
              !friends.data?.pages.some((page) =>
                page.friends.some((friend) => friend.id === selectedFriend.id),
              ) && (
                <option value={selectedFriend.id}>
                  {selectedFriend.name}（{selectedFriend.email}）
                </option>
              )}
            {friends.data?.pages
              .flatMap((page) => page.friends)
              .map((friend) => (
                <option value={friend.id} key={friend.id}>
                  {friend.name}（{friend.email}）
                </option>
              ))}
          </select>
        </Field>
        {friends.isError && (
          <p className="form-error" role="alert">
            ともだちを取得できませんでした。
            <Button variant="ghost" onClick={() => void friends.refetch()}>
              再試行
            </Button>
          </p>
        )}
        {friends.hasNextPage && (
          <Button
            variant="ghost"
            disabled={friends.isFetching || friends.isError}
            onClick={() => void friends.fetchNextPage()}
          >
            <UsersRound size={16} />
            ともだちをさらに読み込む
          </Button>
        )}
        {!friendId && (
          <Field label="招待するメールアドレス">
            <input
              type="email"
              required
              value={email}
              maxLength={254}
              onChange={(event) => {
                setEmail(event.target.value);
                setResult(null);
                setError(null);
              }}
              placeholder="member@example.com"
              disabled={disabled || busy}
            />
          </Field>
        )}
        <Button type="submit" variant="outline" disabled={disabled || busy}>
          <Mail size={16} />
          {busy
            ? "送信中…"
            : newInvitationRequired
              ? "新しく招待する"
              : "招待メールを送信"}
        </Button>
      </form>
      {result && (
        <div className="invite-result">
          <p role="status">
            {newInvitationRequired
              ? "招待を作成し直してください。"
              : result.mailStatus === "sent"
                ? "招待メールを送信しました。"
                : result.mailStatus === "preview"
                  ? "プレビュー用の招待リンクを作成しました。メールは送信していません。"
                  : "招待リンクを作成しました。"}
            {!newInvitationRequired && "有効期限は7日間です。"}
          </p>
          {!newInvitationRequired && (
            <div>
              <input aria-label="招待リンク" value={result.url} readOnly />
              <Button
                variant="ghost"
                aria-label="招待リンクをコピー"
                onClick={() =>
                  void navigator.clipboard.writeText(result.url).then(
                    () => toast.success("リンクをコピーしました"),
                    () => toast.error("リンクを選択してコピーしてください。"),
                  )
                }
              >
                <Copy size={16} />
              </Button>
            </div>
          )}
          {result.mailRetryable && (
            <Button
              variant="outline"
              disabled={disabled || busy}
              onClick={() => void resend()}
            >
              招待メールを再試行
            </Button>
          )}
        </div>
      )}
      {error && (
        <p ref={errorRef} className="form-error" role="alert">
          {error}
        </p>
      )}
      {prompt && (
        <FriendPrompt
          key={`${userId}:${JSON.stringify(prompt.source)}`}
          candidate={prompt}
          disabled={disabled}
          onClose={() => setPrompt(null)}
          onAdded={() => void friends.refetch()}
        />
      )}
    </>
  );
}
