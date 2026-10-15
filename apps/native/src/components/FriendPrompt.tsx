import { type FriendCandidate, friendPerson } from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";
import { Avatar } from "./Avatar";
import { ModalSheet } from "./ModalSheet";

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
  const workspace = useWorkspace();
  const { colors, styles } = useThemedStyles(createStyles);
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
  async function add() {
    if ((!committed && disabled) || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    let saved = committed;
    try {
      if (!saved) {
        await api.friends.add({
          ...candidate.source,
          operationId: Crypto.randomUUID(),
        });
        if (!mounted.current) return;
        saved = true;
        setCommitted(true);
      }
      if (!(await workspace.refresh(true)))
        throw new Error(
          "最新の状態を取得できませんでした。再読み込みしてください。",
        );
      if (mounted.current) {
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
    <ModalSheet
      title="ともだちリストに追加"
      visible
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <View style={styles.content}>
        <Text style={styles.text}>
          このアカウントをともだちリストに追加しますか？
        </Text>
        <View style={styles.person}>
          <Avatar person={friendPerson(candidate)} size={40} />
          <View style={styles.copy}>
            <Text style={styles.name}>{candidate.name}</Text>
            <Text style={styles.hint}>{candidate.email}</Text>
          </View>
        </View>
        <Text style={styles.hint}>
          自分だけのリストに保存し、次回のプロジェクト招待で選択できます。
        </Text>
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          disabled={busy || (!committed && disabled)}
          style={[
            styles.primary,
            (busy || (!committed && disabled)) && styles.disabled,
          ]}
          onPress={() => void add()}
        >
          {busy ? (
            <ActivityIndicator color={colors.primaryForeground} />
          ) : (
            <Text style={styles.primaryText}>
              {committed ? "再読み込み" : "ともだちリストに追加"}
            </Text>
          )}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          style={styles.button}
          onPress={onClose}
        >
          <Text style={styles.link}>
            {committed ? "閉じる" : "今回は追加しない"}
          </Text>
        </Pressable>
      </View>
    </ModalSheet>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    content: { padding: 20, gap: 16 },
    text: { fontSize: 16, color: colors.foreground, lineHeight: 25 },
    person: { flexDirection: "row", alignItems: "center", gap: 12 },
    copy: { flex: 1, gap: 4 },
    name: { color: colors.foreground, fontSize: 15, fontWeight: "600" },
    hint: { color: colors.mutedForeground, fontSize: 12, lineHeight: 20 },
    error: { color: colors.destructive, fontSize: 14, lineHeight: 22 },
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
    button: { padding: 14, minHeight: 48, alignItems: "center" },
    link: { color: colors.primary, fontSize: 14 },
    disabled: { opacity: 0.5 },
  });
