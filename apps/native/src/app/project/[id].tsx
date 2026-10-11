import { PROJECT_COLORS, PROJECT_EMOJIS, type Project } from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../../components/Avatar";
import { ModalSheet } from "../../components/ModalSheet";
import { api, errorMessage } from "../../lib/api";
import { operationFor, type PendingOperation } from "../../lib/operation";
import { type AppColors, useThemedStyles } from "../../lib/theme";
import { useWorkspace } from "../../lib/workspace";

export default function ProjectRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const workspace = useWorkspace();
  const project = workspace.data?.projects.find((project) => project.id === id);
  const { styles } = useThemedStyles(createStyles);
  if (project?.role !== "admin")
    return (
      <SafeAreaView style={styles.page}>
        <Text style={styles.error}>
          このプロジェクトの設定を開けませんでした。
        </Text>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.link}>戻る</Text>
        </Pressable>
      </SafeAreaView>
    );
  return <ProjectEditor key={`${workspace.userId}:${id}`} project={project} />;
}
function ProjectEditor({ project }: { project: Project }) {
  const workspace = useWorkspace();
  const { colors, styles } = useThemedStyles(createStyles);
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [color, setColor] = useState(project.color);
  const [emoji, setEmoji] = useState<Project["emoji"]>(project.emoji ?? null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<PendingOperation | null>(null);
  const disabled = !workspace.editable || busy;
  function chooseEmoji(value: Project["emoji"]) {
    setEmoji(value);
    setEmojiOpen(false);
  }
  async function save() {
    if (disabled) return;
    const input = {
      id: project.id,
      name: name.trim(),
      description,
      color,
      emoji,
    };
    if (!input.name) {
      setError("プロジェクト名を入力してください");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      pending.current = operationFor(pending.current, input, Crypto.randomUUID);
      await api.projects.update({ ...input, operationId: pending.current.id });
      pending.current = null;
      await workspace.refresh(true);
      router.back();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" onPress={() => router.back()}>
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text style={styles.heading}>プロジェクトの設定</Text>
      </View>
      <ScrollView contentContainerStyle={styles.form}>
        <Text style={styles.label}>プロジェクト名</Text>
        <View style={styles.nameRow}>
          <TextInput
            accessibilityLabel="プロジェクト名"
            style={[styles.input, styles.nameInput]}
            value={name}
            onChangeText={setName}
            maxLength={60}
            editable={!disabled}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="プロジェクトの絵文字を選択"
            accessibilityState={{ expanded: emojiOpen }}
            disabled={disabled}
            onPress={() => setEmojiOpen(true)}
            style={styles.emoji}
          >
            <Text style={styles.emojiText}>{emoji ?? "☺"}</Text>
          </Pressable>
        </View>
        <Text style={styles.label}>説明</Text>
        <TextInput
          accessibilityLabel="説明"
          style={styles.input}
          value={description}
          onChangeText={setDescription}
          maxLength={500}
          multiline
          editable={!disabled}
        />
        <Text style={styles.label}>プロジェクトカラー</Text>
        <View style={styles.options}>
          {PROJECT_COLORS.map((item) => (
            <Pressable
              key={item}
              accessibilityRole="button"
              accessibilityLabel={`カラー ${item}`}
              accessibilityState={{ selected: color === item }}
              disabled={disabled}
              onPress={() => setColor(item)}
              style={[styles.emoji, { backgroundColor: item }]}
            >
              <Text style={{ color: "#fff", fontSize: 24 }}>
                {color === item ? "✓" : ""}
              </Text>
            </Pressable>
          ))}
        </View>
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={() => void save()}
          style={[styles.save, disabled && { opacity: 0.5 }]}
        >
          {busy ? (
            <ActivityIndicator color={colors.primaryForeground} />
          ) : (
            <Text style={styles.saveText}>設定を保存</Text>
          )}
        </Pressable>
        <Text style={styles.label}>プロジェクトのメンバー</Text>
        {workspace.data?.people
          .filter((person) => person.projectId === project.id)
          .map((person) => (
            <View key={person.id} style={styles.member}>
              <Avatar person={person} size={32} />
              <Text style={styles.label}>{person.name}</Text>
            </View>
          ))}
      </ScrollView>
      <ModalSheet
        title="プロジェクトの絵文字"
        visible={emojiOpen}
        onClose={() => setEmojiOpen(false)}
      >
        <ScrollView contentContainerStyle={styles.emojiOptions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="絵文字なし"
            accessibilityState={{ selected: !emoji }}
            disabled={disabled}
            onPress={() => chooseEmoji(null)}
            style={[styles.emoji, !emoji && styles.selected]}
          >
            <Text style={styles.emojiText}>−</Text>
          </Pressable>
          {PROJECT_EMOJIS.map((item) => (
            <Pressable
              key={item}
              accessibilityRole="button"
              accessibilityLabel={`絵文字 ${item}`}
              accessibilityState={{ selected: emoji === item }}
              disabled={disabled}
              onPress={() => chooseEmoji(item)}
              style={[styles.emoji, emoji === item && styles.selected]}
            >
              <Text style={styles.emojiText}>{item}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </ModalSheet>
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: 20,
      padding: 18,
    },
    heading: { fontSize: 18, fontWeight: "700", color: colors.foreground },
    form: { padding: 20, gap: 14 },
    label: { color: colors.foreground, fontSize: 14, fontWeight: "600" },
    input: {
      borderWidth: 1,
      borderColor: colors.input,
      backgroundColor: colors.card,
      color: colors.foreground,
      borderRadius: 12,
      padding: 14,
      fontSize: 16,
    },
    link: { color: colors.primary, fontSize: 15 },
    error: { color: colors.destructive, lineHeight: 21 },
    options: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    nameRow: { flexDirection: "row", alignItems: "center", gap: 10 },
    nameInput: { flex: 1 },
    emojiText: { color: colors.foreground, fontSize: 24 },
    emojiOptions: {
      padding: 20,
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
    },
    emoji: {
      minWidth: 44,
      height: 44,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 11,
      backgroundColor: colors.card,
      alignItems: "center",
      justifyContent: "center",
    },
    selected: { borderColor: colors.primary, backgroundColor: colors.accent },
    save: {
      backgroundColor: colors.primary,
      padding: 16,
      borderRadius: 14,
      alignItems: "center",
    },
    saveText: {
      color: colors.primaryForeground,
      fontWeight: "700",
      fontSize: 15,
    },
    member: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingVertical: 10,
    },
  });
