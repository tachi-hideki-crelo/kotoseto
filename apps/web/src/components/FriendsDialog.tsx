import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type FriendCandidate,
  type FriendSource,
  friendPerson,
  type Snapshot,
  uniqueFriendCandidates,
} from "@taskroom/shared";
import { ChevronLeft, UsersRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { useRevealPlanLimit } from "../lib/plan-limit";
import { refreshWorkspaceSnapshot } from "../lib/refresh-workspace";
import { useOperation } from "../lib/workspace";
import { Avatar, Button, Modal } from "./common";
import { FriendPrompt } from "./FriendPrompt";
import { SafetyMenu } from "./SafetyMenu";

type Cursor = { createdAt: string; id: string } | null;
export function FriendsDialog({
  snapshot,
  disabled,
  onClose,
  onBack,
  onJoined,
}: {
  snapshot: Snapshot;
  disabled: boolean;
  onClose: () => void;
  onBack: () => void;
  onJoined: (projectId: string) => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const friends = useInfiniteQuery({
    queryKey: ["friends", snapshot.user.id],
    initialPageParam: null as Cursor,
    queryFn: ({ pageParam }) =>
      api.friends.list({ cursor: pageParam ?? undefined }),
    getNextPageParam: (page) => page.nextCursor,
  });
  const candidates = useInfiniteQuery({
    queryKey: ["friend-candidates", snapshot.user.id],
    initialPageParam: null as Cursor,
    queryFn: ({ pageParam }) =>
      api.friends.candidates({ cursor: pageParam ?? undefined }),
    getNextPageParam: (page) => page.nextCursor,
  });
  const received = useQuery({
    queryKey: ["received-invitations", snapshot.user.id],
    queryFn: () => api.invitations.received({}),
  });
  useEffect(() => {
    void friends.refetch();
    void candidates.refetch();
    void received.refetch();
  }, [
    snapshot.serverTime,
    friends.refetch,
    candidates.refetch,
    received.refetch,
  ]);
  const [prompt, setPrompt] = useState<FriendCandidate | null>(null),
    [busy, setBusy] = useState(false),
    [reloadError, setReloadError] = useState(false),
    [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null);
  const [errorRef, reveal] = useRevealPlanLimit<HTMLParagraphElement>();
  const lock = useRef(false),
    operation = useOperation(),
    noticeRef = useRef<HTMLParagraphElement>(null);
  // The notice sits at the top of a scrolling dialog; bring it into view.
  useEffect(() => {
    if (notice) noticeRef.current?.scrollIntoView({ block: "nearest" });
  }, [notice]);
  const saved = friends.data?.pages.flatMap((page) => page.friends) ?? [];
  const emails = new Set(saved.map((friend) => friend.email.toLowerCase()));
  const savedUserIds = new Set(snapshot.friendUserIds ?? []);
  const history =
    candidates.data?.pages.flatMap((page) => page.candidates) ?? [];
  // A blocked person cannot be added: the server answers "not found" for them.
  const blocked = new Set(snapshot.blockedUserIds ?? []);
  const people = [
    ...new Map(
      snapshot.people
        .filter((p) => p.id !== snapshot.user.id && !blocked.has(p.id))
        .map((person) => [person.id, person]),
    ).values(),
  ];
  async function run(
    action: () => Promise<void>,
    { readOnly = false }: { readOnly?: boolean } = {},
  ) {
    if ((!readOnly && disabled) || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
      reveal(cause);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function refreshFriendData() {
    try {
      await refreshWorkspaceSnapshot(queryClient, snapshot.user.id);
      await Promise.all([
        friends.refetch({ throwOnError: true, cancelRefetch: false }),
        candidates.refetch({ throwOnError: true, cancelRefetch: false }),
      ]);
      setReloadError(false);
    } catch (cause) {
      setReloadError(true);
      throw cause;
    }
  }
  async function add(source: FriendSource) {
    await api.friends.add({
      ...source,
      operationId: crypto.randomUUID(),
    });
    await refreshFriendData();
    toast.success("ともだちリストに追加しました");
  }
  return (
    <>
      <Modal title="ともだちリスト" onClose={onClose}>
        <div className="modal-body stack-form">
          <Button
            className="settings-back"
            variant="ghost"
            onClick={onBack}
            disabled={busy}
          >
            <ChevronLeft size={17} />
            設定に戻る
          </Button>
          <p className="form-hint">
            自分専用のリストです。プロジェクトへの招待で選択できます。
          </p>
          {notice && (
            <p ref={noticeRef} className="safety-notice" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p ref={errorRef} className="form-error" role="alert">
              {error}
              {reloadError && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(refreshFriendData, { readOnly: true })
                  }
                >
                  再読み込み
                </Button>
              )}
            </p>
          )}
          <section className="friend-section">
            <h3>
              <UsersRound size={18} />
              保存したともだち
            </h3>
            {friends.isPending ? (
              <p>読み込み中…</p>
            ) : friends.isError ? (
              <p className="form-error" role="alert">
                {errorMessage(friends.error)}
                <Button variant="ghost" onClick={() => void friends.refetch()}>
                  再試行
                </Button>
              </p>
            ) : !saved.length ? (
              <p className="muted small">ともだちはまだ登録されていません。</p>
            ) : (
              saved.map((friend) => (
                <div className="member-row" key={friend.id}>
                  <Avatar person={friendPerson(friend)} />
                  <div>
                    <strong>{friend.name}</strong>
                    <small>{friend.email}</small>
                  </div>
                  <Button
                    variant="ghost"
                    disabled={busy || disabled}
                    aria-label={`${friend.name}をともだちリストから外す`}
                    onClick={() =>
                      void run(async () => {
                        await api.friends.remove({
                          id: friend.id,
                          operationId: operation({ remove: friend.id }),
                        });
                        await refreshFriendData();
                      })
                    }
                  >
                    リストから外す
                  </Button>
                  {friend.userId && (
                    <SafetyMenu
                      snapshot={snapshot}
                      targetUserId={friend.userId}
                      targetName={friend.name}
                      disabled={disabled}
                      onNotice={setNotice}
                      triggerLabel={`${friend.name}の通報・ブロック`}
                    />
                  )}
                </div>
              ))
            )}
            {friends.hasNextPage && (
              <Button
                variant="outline"
                disabled={friends.isFetching || friends.isError}
                onClick={() => void friends.fetchNextPage()}
              >
                さらに表示
              </Button>
            )}
          </section>
          <section className="friend-section">
            <h3>届いたプロジェクト招待</h3>
            {received.isPending ? (
              <p>読み込み中…</p>
            ) : received.isError ? (
              <p className="form-error" role="alert">
                {errorMessage(received.error)}
                <Button variant="ghost" onClick={() => void received.refetch()}>
                  再試行
                </Button>
              </p>
            ) : !received.data.invitations.length ? (
              <p className="muted small">新しい招待はありません。</p>
            ) : (
              received.data.invitations.map((invite) => (
                <div className="friend-invitation" key={invite.id}>
                  <div>
                    <strong>{invite.projectName}</strong>
                    <p className="small muted">
                      {invite.inviter?.name ?? "メンバー"}さんからの招待
                    </p>
                  </div>
                  <Button
                    disabled={busy || disabled}
                    onClick={() =>
                      void run(async () => {
                        const result = await api.invitations.acceptReceived({
                          id: invite.id,
                          operationId: operation({ accept: invite.id }),
                        });
                        await received.refetch();
                        if (
                          result.friendCandidate &&
                          !result.friendCandidate.isFriend
                        )
                          setPrompt(result.friendCandidate);
                        await onJoined(result.projectId);
                      })
                    }
                  >
                    参加する
                  </Button>
                  {invite.inviter && (
                    <SafetyMenu
                      snapshot={snapshot}
                      targetUserId={invite.inviter.id}
                      targetName={invite.inviter.name}
                      disabled={disabled}
                      onNotice={setNotice}
                      triggerLabel={`${invite.inviter.name}の通報・ブロック`}
                    />
                  )}
                </div>
              ))
            )}
          </section>
          <section className="friend-section">
            <h3>招待した・招待を受けたアカウント</h3>
            {candidates.isPending ? (
              <p>読み込み中…</p>
            ) : candidates.isError ? (
              <p className="form-error" role="alert">
                {errorMessage(candidates.error)}
                <Button
                  variant="ghost"
                  onClick={() => void candidates.refetch()}
                >
                  再試行
                </Button>
              </p>
            ) : !history.length ? (
              <p className="muted small">招待の履歴はありません。</p>
            ) : (
              uniqueFriendCandidates(history).map((candidate) => (
                <div className="member-row" key={candidate.email}>
                  <Avatar person={friendPerson(candidate)} />
                  <div>
                    <strong>{candidate.name}</strong>
                    <small>{candidate.email}</small>
                  </div>
                  <Button
                    variant="outline"
                    disabled={
                      busy ||
                      disabled ||
                      Boolean(candidate.isFriend) ||
                      emails.has(candidate.email.toLowerCase())
                    }
                    onClick={() => void run(() => add(candidate.source))}
                  >
                    {candidate.isFriend ||
                    emails.has(candidate.email.toLowerCase())
                      ? "追加済み"
                      : "ともだちリストに追加"}
                  </Button>
                </div>
              ))
            )}
            {candidates.hasNextPage && (
              <Button
                variant="outline"
                disabled={candidates.isFetching || candidates.isError}
                onClick={() => void candidates.fetchNextPage()}
              >
                履歴をさらに表示
              </Button>
            )}
          </section>
          <section className="friend-section">
            <h3>チームのメンバー</h3>
            {people.length ? (
              people.map((person) => (
                <div className="member-row" key={person.id}>
                  <Avatar person={person} />
                  <div>
                    <strong>{person.name}</strong>
                    <small>{person.email}</small>
                  </div>
                  <Button
                    variant="outline"
                    disabled={
                      busy ||
                      disabled ||
                      savedUserIds.has(person.id) ||
                      emails.has(person.email.toLowerCase())
                    }
                    onClick={() =>
                      void run(() =>
                        add({ projectId: person.projectId, userId: person.id }),
                      )
                    }
                  >
                    {savedUserIds.has(person.id) ||
                    emails.has(person.email.toLowerCase())
                      ? "追加済み"
                      : "ともだちリストに追加"}
                  </Button>
                </div>
              ))
            ) : (
              <p className="muted small">追加できるメンバーはいません。</p>
            )}
          </section>
        </div>
      </Modal>
      {prompt && (
        <FriendPrompt
          key={`${snapshot.user.id}:${JSON.stringify(prompt.source)}`}
          candidate={prompt}
          disabled={disabled}
          onClose={() => setPrompt(null)}
          onAdded={() => {
            setError(null);
            setNotice(null);
            void refreshFriendData().catch((cause) =>
              setError(errorMessage(cause)),
            );
          }}
        />
      )}
    </>
  );
}
export function InvitationNotice({
  userId,
  serverTime,
  onOpen,
}: {
  userId: string;
  serverTime: string;
  onOpen: () => void;
}) {
  const query = useQuery({
    queryKey: ["received-invitations", userId],
    queryFn: () => api.invitations.received({}),
  });
  useEffect(() => {
    void query.refetch();
  }, [serverTime, query.refetch]);
  if (query.isError)
    return (
      <p className="form-error" role="alert">
        プロジェクト招待を確認できませんでした。
        <Button variant="ghost" onClick={() => void query.refetch()}>
          再試行
        </Button>
      </p>
    );
  return query.data?.invitations.length ? (
    <Button className="invitation-notice" variant="outline" onClick={onOpen}>
      プロジェクトの招待が{query.data.invitations.length}件届いています
    </Button>
  ) : null;
}
