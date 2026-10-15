import {
  type Friend,
  type FriendCandidate,
  friendPerson,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { Avatar } from "./Avatar";
import { FriendPrompt } from "./FriendPrompt";
import { ModalSheet } from "./ModalSheet";

type Cursor = { createdAt: string; id: string } | null;
export function ProjectInvitation({
  projectId,
  disabled,
  syncRevision,
}: {
  projectId: string;
  disabled: boolean;
  syncRevision: string;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const [email, setEmail] = useState(""),
    [selected, setSelected] = useState<Friend | null>(null),
    [picker, setPicker] = useState(false),
    [friends, setFriends] = useState<Friend[]>([]),
    [cursor, setCursor] = useState<Cursor>(null),
    [loading, setLoading] = useState(false),
    [loaded, setLoaded] = useState(false);
  const [result, setResult] = useState<Awaited<
      ReturnType<typeof api.invitations.create>
    > | null>(null),
    [prompt, setPrompt] = useState<FriendCandidate | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [pickerError, setPickerError] = useState<string | null>(null);
  const lock = useRef(false),
    loadLock = useRef(false),
    mounted = useRef(true),
    pending = useRef<PendingOperation | null>(null);
  const loadGeneration = useRef(0),
    cursorRef = useRef<Cursor>(null),
    pages = useRef(1);
  const failedLoadMore = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(async (more = false) => {
    if (loadLock.current) return;
    const generation = ++loadGeneration.current;
    const current = () =>
      mounted.current && generation === loadGeneration.current;
    loadLock.current = true;
    setLoading(true);
    setPickerError(null);
    try {
      const list: Friend[] = [];
      let next = more ? cursorRef.current : null;
      for (let page = 0; page < (more ? 1 : pages.current); page++) {
        const result = await api.friends.list({ cursor: next ?? undefined });
        if (!current()) return;
        list.push(...result.friends);
        next = result.nextCursor;
        if (!next) break;
      }
      if (current()) {
        setFriends((previous) => (more ? [...previous, ...list] : list));
        cursorRef.current = next;
        setCursor(next);
        if (more) pages.current += 1;
        else
          setSelected((previous) =>
            previous
              ? (list.find((friend) => friend.id === previous.id) ?? previous)
              : null,
          );
        setLoaded(true);
      }
    } catch (cause) {
      if (current()) {
        failedLoadMore.current = more;
        setPickerError(errorMessage(cause));
      }
    } finally {
      if (current()) {
        loadLock.current = false;
        setLoading(false);
      }
    }
  }, []);
  const selectedId = selected?.id;
  useEffect(() => {
    let current = true;
    if (
      selectedId &&
      loaded &&
      !loading &&
      !friends.some((friend) => friend.id === selectedId)
    ) {
      void api.friends
        .get({ id: selectedId })
        .then(({ friend }) => {
          if (!current) return;
          setSelected(friend);
          if (!friend) {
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
  }, [selectedId, loaded, loading, friends]);
  const hasSelection = selected !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a workspace revision invalidates loaded contact pages for this account.
  useEffect(() => {
    loadGeneration.current += 1;
    loadLock.current = false;
    if (picker || hasSelection) void load();
    return () => {
      loadGeneration.current += 1;
      loadLock.current = false;
    };
  }, [syncRevision, picker, hasSelection, load]);
  const newInvitationRequired =
    result?.mailStatus === "failed" && result.mailRetryable === false;
  async function invite() {
    if (disabled || lock.current) return;
    if (!selected && !email.trim()) {
      setError("招待するメールアドレスを入力してください");
      return;
    }
    lock.current = true;
    setBusy(true);
    setError(null);
    const fields = {
      projectId,
      ...(selected ? { friendId: selected.id } : { email: email.trim() }),
    };
    pending.current = operationFor(pending.current, fields, Crypto.randomUUID);
    try {
      const created = await api.invitations.create({
        ...fields,
        operationId: pending.current.id,
      });
      if (mounted.current) {
        setResult(created);
        if (created.mailRetryable === false) pending.current = null;
        setError(created.mailError);
        if (!created.friendCandidate.isFriend)
          setPrompt(created.friendCandidate);
      }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function resend() {
    if (!result || disabled || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      const delivery = await api.invitations.resend({ id: result.id });
      if (delivery.mailRetryable === false) pending.current = null;
      if (mounted.current) {
        setResult({ ...result, ...delivery });
        setError(delivery.mailError);
      }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <View style={styles.content}>
      <Text style={styles.label}>プロジェクトに招待</Text>
      <Pressable
        accessibilityRole="button"
        disabled={disabled || busy}
        style={styles.outline}
        onPress={() => {
          setPicker(true);
        }}
      >
        <Text style={styles.link}>
          {selected
            ? `${selected.name}（${selected.email}）`
            : "ともだちリストから選ぶ"}
        </Text>
      </Pressable>
      {selected ? (
        <Pressable
          accessibilityRole="button"
          disabled={disabled || busy}
          onPress={() => {
            setSelected(null);
            setResult(null);
          }}
          style={styles.outline}
        >
          <Text style={styles.link}>メールアドレスで招待する</Text>
        </Pressable>
      ) : (
        <TextInput
          accessibilityLabel="招待するメールアドレス"
          placeholder="メールアドレス"
          placeholderTextColor={colors.mutedForeground}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={254}
          editable={!disabled && !busy}
          style={styles.input}
          value={email}
          onChangeText={(value) => {
            setEmail(value);
            setResult(null);
            setError(null);
          }}
        />
      )}
      <Pressable
        accessibilityRole="button"
        disabled={disabled || busy}
        style={[styles.primary, (disabled || busy) && styles.disabled]}
        onPress={() => void invite()}
      >
        {busy ? (
          <ActivityIndicator color={colors.primaryForeground} />
        ) : (
          <Text style={styles.primaryText}>
            {newInvitationRequired ? "新しく招待する" : "招待メールを送信"}
          </Text>
        )}
      </Pressable>
      {result && (
        <>
          <Text accessibilityRole="summary" style={styles.hint}>
            {newInvitationRequired
              ? "招待を作成し直してください。"
              : result.mailStatus === "sent"
                ? "招待メールを送信しました。"
                : result.mailStatus === "preview"
                  ? "プレビュー用リンクを作成しました。メールは送信していません。"
                  : "招待リンクを作成しました。"}
            {!newInvitationRequired && "有効期限は7日間です。"}
          </Text>
          {!newInvitationRequired && (
            <TextInput
              accessibilityLabel="招待リンク"
              value={result.url}
              editable={false}
              selectTextOnFocus
              multiline
              style={styles.input}
            />
          )}
          {result.mailRetryable && (
            <Pressable
              accessibilityRole="button"
              disabled={disabled || busy}
              style={styles.outline}
              onPress={() => void resend()}
            >
              <Text style={styles.link}>招待メールを再試行</Text>
            </Pressable>
          )}
        </>
      )}
      {error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      <ModalSheet
        title="ともだちを選択"
        visible={picker}
        onClose={() => setPicker(false)}
      >
        <ScrollView contentContainerStyle={styles.content}>
          {friends.map((friend) => (
            <Pressable
              key={friend.id}
              accessibilityRole="button"
              accessibilityLabel={`${friend.name}を選ぶ`}
              style={styles.person}
              onPress={() => {
                setSelected(friend);
                setPicker(false);
                setResult(null);
                setError(null);
              }}
            >
              <Avatar person={friendPerson(friend)} size={36} />
              <View style={styles.copy}>
                <Text style={styles.label}>{friend.name}</Text>
                <Text style={styles.hint}>{friend.email}</Text>
              </View>
            </Pressable>
          ))}
          {loading && <ActivityIndicator color={colors.primary} />}
          {!loading && loaded && !friends.length && (
            <Text style={styles.hint}>ともだちはまだ登録されていません。</Text>
          )}
          {pickerError && (
            <>
              <Text accessibilityRole="alert" style={styles.error}>
                {pickerError}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => void load(failedLoadMore.current)}
                disabled={loading}
                style={styles.outline}
              >
                <Text style={styles.link}>再試行</Text>
              </Pressable>
            </>
          )}
          {cursor && (
            <Pressable
              accessibilityRole="button"
              disabled={loading || Boolean(pickerError)}
              onPress={() => void load(true)}
              style={styles.outline}
            >
              <Text style={styles.link}>さらに表示</Text>
            </Pressable>
          )}
        </ScrollView>
      </ModalSheet>
      {prompt && (
        <FriendPrompt
          key={JSON.stringify(prompt.source)}
          candidate={prompt}
          disabled={disabled}
          onClose={() => setPrompt(null)}
        />
      )}
    </View>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    content: { padding: 16, gap: 14 },
    label: { fontSize: 15, fontWeight: "600", color: colors.foreground },
    hint: { fontSize: 12, lineHeight: 20, color: colors.mutedForeground },
    input: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
      padding: 14,
      color: colors.foreground,
      backgroundColor: colors.secondary,
      fontSize: 14,
      minHeight: 48,
    },
    outline: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
      padding: 14,
      minHeight: 48,
      justifyContent: "center",
    },
    primary: {
      backgroundColor: colors.primary,
      padding: 14,
      borderRadius: 14,
      minHeight: 48,
      alignItems: "center",
    },
    primaryText: {
      color: colors.primaryForeground,
      fontSize: 14,
      fontWeight: "700",
    },
    link: { color: colors.primary, fontSize: 14 },
    error: { color: colors.destructive, fontSize: 14, lineHeight: 22 },
    person: {
      flexDirection: "row",
      gap: 12,
      alignItems: "center",
      minHeight: 60,
    },
    copy: { flex: 1, gap: 4 },
    disabled: { opacity: 0.5 },
  });
