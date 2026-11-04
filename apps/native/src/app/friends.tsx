import {
  type Friend,
  type FriendCandidate,
  type FriendSource,
  friendPerson,
  type ReceivedInvitation,
  type Snapshot,
  uniqueFriendCandidates,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../components/Avatar";
import { FriendPrompt } from "../components/FriendPrompt";
import { SafetySheet, type SafetyTarget } from "../components/SafetySheet";
import { SettingsHeader } from "../components/SettingsMenu";
import { api, errorMessage } from "../lib/api";
import { ipadContentWidth } from "../lib/ipad-layout";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";

type Cursor = { createdAt: string; id: string } | null;
export default function FriendsRoute() {
  const workspace = useWorkspace();
  const { styles } = useThemedStyles(createStyles);
  return (
    <SafeAreaView style={styles.page}>
      <SettingsHeader title="ともだちリスト" fallback="/settings" />
      {workspace.data ? (
        <FriendsScreen
          key={workspace.data.user.id}
          snapshot={workspace.data}
          disabled={!workspace.editable}
          onJoined={async (projectId) => {
            if (await workspace.refresh(true))
              router.setParams({ project: projectId });
          }}
        />
      ) : (
        <Text style={styles.hint}>
          {workspace.authInvalid
            ? "ログインし直してください。"
            : (workspace.error ?? "読み込み中…")}
        </Text>
      )}
    </SafeAreaView>
  );
}
function FriendsScreen({
  snapshot,
  disabled,
  onJoined,
}: {
  snapshot: Snapshot;
  disabled: boolean;
  onJoined: (id: string) => Promise<void>;
}) {
  const workspace = useWorkspace();
  const { colors, styles } = useThemedStyles(createStyles);
  const [friends, setFriends] = useState<Friend[]>([]),
    [history, setHistory] = useState<FriendCandidate[]>([]),
    [invites, setInvites] = useState<ReceivedInvitation[]>([]),
    [friendCursor, setFriendCursor] = useState<Cursor>(null),
    [historyCursor, setHistoryCursor] = useState<Cursor>(null);
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [refreshFailed, setRefreshFailed] = useState(false),
    [error, setError] = useState<string | null>(null),
    [prompt, setPrompt] = useState<FriendCandidate | null>(null),
    [revision, setRevision] = useState(0),
    [notice, setNotice] = useState<string | null>(null);
  // 通報・ブロックのシートは画面に 1 つ。閉じても target は残し、書きかけを守る。
  const [safety, setSafety] = useState<{
    target: SafetyTarget;
    open: boolean;
  } | null>(null);
  const lock = useRef(false),
    loadLock = useRef(false),
    mounted = useRef(true),
    pending = useRef<PendingOperation | null>(null),
    // 通報・ブロックのあとの再読み込み 1 回だけ、失敗を画面に出さない。
    quietReload = useRef(false);
  const friendPages = useRef(1),
    historyPages = useRef(1);
  const loadGeneration = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: local mutations and workspace updates refresh the same account's loaded pages.
  useEffect(() => {
    let current = true;
    // 通報・ブロックのあとの再読み込みだけを静かにする。ほかの読み込みには効かせない。
    const quiet = quietReload.current;
    quietReload.current = false;
    loadGeneration.current += 1;
    setLoading(true);
    loadLock.current = true;
    setError(null);
    async function loadFriends() {
      const friends: Friend[] = [];
      let cursor: Cursor = null;
      for (let page = 0; page < friendPages.current && current; page++) {
        const result = await api.friends.list({ cursor: cursor ?? undefined });
        friends.push(...result.friends);
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return { friends, nextCursor: cursor };
    }
    async function loadHistory() {
      const candidates: FriendCandidate[] = [];
      let cursor: Cursor = null;
      for (let page = 0; page < historyPages.current && current; page++) {
        const result = await api.friends.candidates({
          cursor: cursor ?? undefined,
        });
        candidates.push(...result.candidates);
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return { candidates, nextCursor: cursor };
    }
    void Promise.all([
      loadFriends(),
      loadHistory(),
      api.invitations.received({}),
    ])
      .then(([list, candidates, received]) => {
        if (current) {
          setFriends(list.friends);
          setFriendCursor(list.nextCursor);
          setHistory(candidates.candidates);
          setHistoryCursor(candidates.nextCursor);
          setInvites(received.invitations);
          setRefreshFailed(false);
        }
      })
      .catch((cause) => {
        if (current && !quiet) {
          setError(errorMessage(cause));
          setRefreshFailed(true);
        }
      })
      .finally(() => {
        if (current) {
          setLoading(false);
          loadLock.current = false;
        }
      });
    return () => {
      current = false;
      loadGeneration.current += 1;
    };
  }, [revision, snapshot.serverTime]);
  const emails = new Set(friends.map((friend) => friend.email.toLowerCase()));
  const savedUserIds = new Set(snapshot.friendUserIds ?? []);
  // ブロック中の人は追加できない（サーバーは「見つかりません」を返す）。
  const blockedUserIds = new Set(snapshot.blockedUserIds ?? []);
  const people = [
    ...new Map(
      snapshot.people
        .filter(
          (person) =>
            person.id !== snapshot.user.id && !blockedUserIds.has(person.id),
        )
        .map((person) => [person.id, person]),
    ).values(),
  ];
  async function run(
    fields: unknown,
    action: (operationId: string) => Promise<void>,
    { freshOperation = false }: { freshOperation?: boolean } = {},
  ) {
    if (disabled || lock.current || loadLock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    pending.current = operationFor(
      freshOperation ? null : pending.current,
      fields,
      Crypto.randomUUID,
    );
    try {
      await action(pending.current.id);
      if (!mounted.current) return;
      if (!(await workspace.refresh(true)))
        throw new Error(
          "操作は完了しました。最新の状態を取得できませんでした。再試行してください。",
        );
      if (mounted.current) {
        pending.current = null;
        setRevision((value) => value + 1);
      }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function openSafety(target: SafetyTarget) {
    setNotice(null);
    setSafety({ target, open: true });
  }
  // 通報とブロックは保存済み。再読み込みに失敗しても、次の同期で追いつくので
  // 「保存されました」のエラーは出さない。投げない・待たせない。
  function reloadAfterSafety() {
    void Promise.resolve()
      .then(() => workspace.refresh(true))
      .catch(() => false)
      .then(() => {
        if (!mounted.current) return;
        quietReload.current = true;
        setRevision((value) => value + 1);
      });
  }
  async function add(source: FriendSource) {
    await run(
      source,
      async (operationId) => {
        await api.friends.add({ ...source, operationId });
        if (mounted.current) setNotice("ともだちリストに追加しました。");
      },
      { freshOperation: true },
    );
  }
  async function retryLoad() {
    if (lock.current || loadLock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!(await workspace.refresh(true)))
        throw new Error(
          "最新の状態を取得できませんでした。通信状況を確認して再試行してください。",
        );
      if (mounted.current) setRevision((value) => value + 1);
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function more(kind: "friends" | "history") {
    if (loadLock.current || busy || refreshFailed) return;
    const cursor = kind === "friends" ? friendCursor : historyCursor;
    if (!cursor) return;
    loadLock.current = true;
    const generation = loadGeneration.current;
    const isCurrent = () =>
      mounted.current && generation === loadGeneration.current;
    setLoading(true);
    setError(null);
    try {
      if (kind === "friends") {
        const page = await api.friends.list({ cursor });
        if (isCurrent()) {
          setFriends((current) => [...current, ...page.friends]);
          setFriendCursor(page.nextCursor);
          friendPages.current += 1;
        }
      } else {
        const page = await api.friends.candidates({ cursor });
        if (isCurrent()) {
          setHistory((current) => [...current, ...page.candidates]);
          setHistoryCursor(page.nextCursor);
          historyPages.current += 1;
        }
      }
    } catch (cause) {
      if (isCurrent()) setError(errorMessage(cause));
    } finally {
      if (isCurrent()) {
        loadLock.current = false;
        setLoading(false);
      }
    }
  }
  return (
    <>
      <ScrollView
        contentContainerStyle={[styles.content, ipadContentWidth(720)]}
      >
        <Text style={styles.hint}>
          自分専用のリストです。プロジェクトへの招待で選択できます。
        </Text>
        {disabled && (
          <Text style={styles.hint}>
            変更するにはオンラインでログインしてください。
          </Text>
        )}
        {error && (
          <>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Pressable
              accessibilityRole="button"
              style={styles.button}
              disabled={loading || busy}
              onPress={() => void retryLoad()}
            >
              <Text style={styles.link}>再試行</Text>
            </Pressable>
          </>
        )}
        {loading && <ActivityIndicator color={colors.primary} />}
        {notice && <Text style={styles.link}>{notice}</Text>}
        <Text accessibilityRole="header" style={styles.heading}>
          保存したともだち
        </Text>
        {!loading && !friends.length && (
          <Text style={styles.hint}>ともだちはまだ登録されていません。</Text>
        )}
        {friends.map((friend) => {
          const friendUserId = friend.userId;
          return (
            <View key={friend.id} style={styles.row}>
              <Avatar person={friendPerson(friend)} size={36} />
              <View style={styles.copy}>
                <Text style={styles.name}>{friend.name}</Text>
                <Text style={styles.hint}>{friend.email}</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${friend.name}をともだちリストから外す`}
                  disabled={disabled || busy || loading}
                  onPress={() =>
                    void run({ remove: friend.id }, async (operationId) => {
                      await api.friends.remove({ id: friend.id, operationId });
                    })
                  }
                  style={styles.button}
                >
                  <Text style={styles.link}>リストから外す</Text>
                </Pressable>
              </View>
              {friendUserId && (
                <SafetyMenuButton
                  name={friend.name}
                  styles={styles}
                  onPress={() =>
                    openSafety({ userId: friendUserId, name: friend.name })
                  }
                />
              )}
            </View>
          );
        })}
        {friendCursor && (
          <Pressable
            accessibilityRole="button"
            disabled={loading || refreshFailed}
            style={styles.button}
            onPress={() => void more("friends")}
          >
            <Text style={styles.link}>さらに表示</Text>
          </Pressable>
        )}
        <Text accessibilityRole="header" style={styles.heading}>
          届いたプロジェクト招待
        </Text>
        {!loading && !invites.length && (
          <Text style={styles.hint}>新しい招待はありません。</Text>
        )}
        {invites.map((invite) => (
          <View key={invite.id} style={styles.invitation}>
            <Text style={styles.name}>{invite.projectName}</Text>
            <Text style={styles.hint}>
              {invite.inviter?.name ?? "メンバー"}さんからの招待
            </Text>
            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                disabled={disabled || busy || loading}
                style={styles.button}
                onPress={() =>
                  void run({ accept: invite.id }, async (operationId) => {
                    const result = await api.invitations.acceptReceived({
                      id: invite.id,
                      operationId,
                    });
                    if (!mounted.current) return;
                    if (mounted.current) {
                      setNotice("プロジェクトに参加しました。");
                      if (
                        result.friendCandidate &&
                        !result.friendCandidate.isFriend
                      )
                        setPrompt(result.friendCandidate);
                    }
                    await onJoined(result.projectId);
                  })
                }
              >
                <Text style={styles.link}>参加する</Text>
              </Pressable>
              {invite.inviter && (
                <SafetyMenuButton
                  name={invite.inviter.name}
                  styles={styles}
                  onPress={() =>
                    invite.inviter &&
                    openSafety({
                      userId: invite.inviter.id,
                      name: invite.inviter.name,
                    })
                  }
                />
              )}
            </View>
          </View>
        ))}
        <Text accessibilityRole="header" style={styles.heading}>
          招待した・招待を受けたアカウント
        </Text>
        {!loading && !history.length && (
          <Text style={styles.hint}>招待の履歴はありません。</Text>
        )}
        {uniqueFriendCandidates(history).map((candidate) => (
          <View key={candidate.email} style={styles.row}>
            <Avatar person={friendPerson(candidate)} size={36} />
            <View style={styles.copy}>
              <Text style={styles.name}>{candidate.name}</Text>
              <Text style={styles.hint}>{candidate.email}</Text>
              <Pressable
                accessibilityRole="button"
                disabled={
                  disabled ||
                  busy ||
                  loading ||
                  Boolean(candidate.isFriend) ||
                  emails.has(candidate.email.toLowerCase())
                }
                style={styles.button}
                onPress={() => void add(candidate.source)}
              >
                <Text style={styles.link}>
                  {candidate.isFriend ||
                  emails.has(candidate.email.toLowerCase())
                    ? "追加済み"
                    : "ともだちリストに追加"}
                </Text>
              </Pressable>
            </View>
          </View>
        ))}
        {historyCursor && (
          <Pressable
            accessibilityRole="button"
            disabled={loading || refreshFailed}
            style={styles.button}
            onPress={() => void more("history")}
          >
            <Text style={styles.link}>履歴をさらに表示</Text>
          </Pressable>
        )}
        <Text accessibilityRole="header" style={styles.heading}>
          チームのメンバー
        </Text>
        {people.length === 0 && (
          <Text style={styles.hint}>追加できるメンバーはいません。</Text>
        )}
        {people.map((person) => (
          <View key={person.id} style={styles.row}>
            <Avatar person={person} size={36} />
            <View style={styles.copy}>
              <Text style={styles.name}>{person.name}</Text>
              <Text style={styles.hint}>{person.email}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${person.name}をともだちリストに追加`}
                disabled={
                  disabled ||
                  busy ||
                  loading ||
                  savedUserIds.has(person.id) ||
                  emails.has(person.email.toLowerCase())
                }
                style={styles.button}
                onPress={() =>
                  void add({ projectId: person.projectId, userId: person.id })
                }
              >
                <Text style={styles.link}>
                  {savedUserIds.has(person.id) ||
                  emails.has(person.email.toLowerCase())
                    ? "追加済み"
                    : "ともだちリストに追加"}
                </Text>
              </Pressable>
            </View>
          </View>
        ))}
      </ScrollView>
      {safety && (
        <SafetySheet
          key={`${safety.target.userId}:${safety.target.messageId ?? ""}`}
          snapshot={snapshot}
          target={safety.target}
          visible={safety.open}
          disabled={disabled}
          onClose={() =>
            setSafety((current) => current && { ...current, open: false })
          }
          onDone={setNotice}
          onChanged={reloadAfterSafety}
        />
      )}
      {prompt && (
        <FriendPrompt
          key={JSON.stringify(prompt.source)}
          candidate={prompt}
          disabled={disabled}
          onClose={() => setPrompt(null)}
          onAdded={() => setRevision((value) => value + 1)}
        />
      )}
    </>
  );
}
function SafetyMenuButton({
  name,
  styles,
  onPress,
}: {
  name: string;
  styles: ReturnType<typeof createStyles>;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}の通報・ブロック`}
      hitSlop={8}
      style={styles.button}
      onPress={onPress}
    >
      <Text style={styles.link}>…</Text>
    </Pressable>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    content: { padding: 20, gap: 12, paddingBottom: 40 },
    heading: {
      fontSize: 17,
      color: colors.foreground,
      fontWeight: "700",
      marginTop: 18,
    },
    name: { fontSize: 15, fontWeight: "600", color: colors.foreground },
    hint: { fontSize: 12, lineHeight: 20, color: colors.mutedForeground },
    error: { color: colors.destructive, fontSize: 14, lineHeight: 22 },
    row: {
      flexDirection: "row",
      gap: 12,
      alignItems: "center",
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    copy: { flex: 1, gap: 4 },
    invitation: {
      backgroundColor: colors.secondary,
      borderRadius: 16,
      padding: 16,
      gap: 8,
    },
    actions: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    button: { minHeight: 44, paddingVertical: 12, paddingHorizontal: 8 },
    link: { color: colors.primary, fontSize: 14, fontWeight: "600" },
  });
