import * as Crypto from "expo-crypto";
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
import { SettingsHeader } from "../components/SettingsMenu";
import { api, errorMessage } from "../lib/api";
import { ipadContentWidth } from "../lib/ipad-layout";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";

type Block = Awaited<ReturnType<typeof api.blocks.list>>[number];

export default function BlockedUsersRoute() {
  const workspace = useWorkspace();
  const { styles } = useThemedStyles(createStyles);
  return (
    <SafeAreaView style={styles.page}>
      <SettingsHeader title="ブロック中のユーザー" fallback="/settings" />
      {workspace.data ? (
        <BlockedUsersScreen
          key={workspace.data.user.id}
          disabled={!workspace.editable}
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
function BlockedUsersScreen({ disabled }: { disabled: boolean }) {
  const workspace = useWorkspace();
  const { colors, styles } = useThemedStyles(createStyles);
  const [blocks, setBlocks] = useState<Block[] | null>(null),
    [loadError, setLoadError] = useState<string | null>(null),
    [revision, setRevision] = useState(0),
    [pending, setPending] = useState<string[]>([]),
    [errors, setErrors] = useState<Record<string, string>>({});
  // 1 人につき 1 回ずつ送る。ほかの行は止めない。
  const locked = useRef(new Set<string>());
  // 1 人につき 1 つの操作 ID。通信の失敗のあとの再試行は同じ ID を使い、
  // ほかの人への操作は置き換えない。
  const operations = useRef(new Map<string, string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision re-runs the load for 再試行.
  useEffect(() => {
    let current = true;
    setLoadError(null);
    api.blocks
      .list()
      .then((list) => {
        if (current) setBlocks(list);
      })
      .catch((cause) => {
        if (current) setLoadError(errorMessage(cause));
      });
    return () => {
      current = false;
    };
  }, [revision]);
  async function unblock({ userId, name }: Block) {
    if (disabled || locked.current.has(userId)) return;
    locked.current.add(userId);
    setPending((ids) => [...ids, userId]);
    setErrors(({ [userId]: _cleared, ...rest }) => rest);
    let operationId = operations.current.get(userId);
    if (!operationId) {
      operationId = Crypto.randomUUID();
      operations.current.set(userId, operationId);
    }
    try {
      await api.blocks.remove({ userId, operationId });
      operations.current.delete(userId);
      if (mounted.current)
        setBlocks((list) =>
          (list ?? []).filter((block) => block.userId !== userId),
        );
      // 解除は保存済み。再読み込みに失敗しても、次の同期で追いつく。
      await Promise.resolve()
        .then(() => workspace.refresh(true))
        .catch(() => false);
    } catch (cause) {
      if (mounted.current)
        setErrors((current) => ({
          ...current,
          [userId]: `${name}のブロックを解除できませんでした。${errorMessage(cause)}`,
        }));
    } finally {
      locked.current.delete(userId);
      if (mounted.current)
        setPending((ids) => ids.filter((id) => id !== userId));
    }
  }
  return (
    <ScrollView contentContainerStyle={[styles.content, ipadContentWidth(720)]}>
      {disabled && (
        <Text style={styles.hint}>
          解除するにはオンラインでログインしてください。
        </Text>
      )}
      {blocks === null && loadError === null && (
        <ActivityIndicator color={colors.primary} />
      )}
      {blocks === null && loadError !== null && (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            {loadError}
          </Text>
          <Pressable
            accessibilityRole="button"
            style={styles.button}
            onPress={() => setRevision((value) => value + 1)}
          >
            <Text style={styles.link}>再試行</Text>
          </Pressable>
        </>
      )}
      {blocks?.length === 0 && (
        <Text style={styles.hint}>ブロック中のユーザーはいません。</Text>
      )}
      {blocks?.map((block) => (
        <View key={block.userId} style={styles.row}>
          <Avatar
            person={{
              id: block.userId,
              name: block.name,
              image: block.image,
            }}
            size={36}
          />
          <Text style={styles.name}>{block.name}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${block.name}のブロックを解除`}
            disabled={disabled || pending.includes(block.userId)}
            style={styles.button}
            onPress={() => void unblock(block)}
          >
            <Text style={styles.link}>解除</Text>
          </Pressable>
        </View>
      ))}
      {Object.entries(errors).map(([id, text]) => (
        <Text accessibilityRole="alert" style={styles.error} key={id}>
          {text}
        </Text>
      ))}
    </ScrollView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    content: { padding: 20, gap: 12, paddingBottom: 40 },
    name: {
      flex: 1,
      fontSize: 15,
      fontWeight: "600",
      color: colors.foreground,
    },
    hint: { fontSize: 14, lineHeight: 22, color: colors.mutedForeground },
    error: { color: colors.destructive, fontSize: 14, lineHeight: 22 },
    row: {
      flexDirection: "row",
      gap: 12,
      alignItems: "center",
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    button: { minHeight: 44, paddingVertical: 12, paddingHorizontal: 8 },
    link: { color: colors.primary, fontSize: 14, fontWeight: "600" },
  });
