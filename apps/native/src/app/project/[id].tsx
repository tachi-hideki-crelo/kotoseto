import { PROJECT_COLORS, PROJECT_EMOJIS, type Project } from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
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
  if (
    (id === "new" && !workspace.data?.workspace) ||
    (id !== "new" && project?.role !== "admin")
  )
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
function ProjectEditor({ project }: { project?: Project }) {
  const workspace = useWorkspace();
  const { colors, styles } = useThemedStyles(createStyles);
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [color, setColor] = useState(project?.color ?? PROJECT_COLORS[0]);
  const [emoji, setEmoji] = useState<Project["emoji"]>(project?.emoji ?? null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<PendingOperation | null>(null);
  const lock = useRef(false),
    savedId = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const disabled = !workspace.editable || busy;
  function chooseEmoji(value: Project["emoji"]) {
    setEmoji(value);
    setEmojiOpen(false);
  }
  async function save() {
    if (disabled || lock.current || !workspace.data?.workspace) return;
    const input = {
      name: name.trim(),
      description,
      color,
      emoji,
    };
    if (!input.name) {
      setError("プロジェクト名を入力してください");
      return;
    }
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!savedId.current) {
        const fields = project
          ? { ...input, id: project.id }
          : { ...input, workspaceId: workspace.data.workspace.id };
        pending.current = operationFor(
          pending.current,
          fields,
          Crypto.randomUUID,
        );
        const result = project
          ? await api.projects.update({
              ...input,
              id: project.id,
              operationId: pending.current.id,
            })
          : await api.projects.create({
              ...input,
              workspaceId: workspace.data.workspace.id,
              operationId: pending.current.id,
            });
        savedId.current = result.id;
        if (!mounted.current) return;
        pending.current = null;
      }
      const refreshed = await workspace.refresh(true);
      if (!mounted.current) return;
      if (!refreshed) {
        setError("保存は完了しました。画面の再読み込みを再試行してください。");
        return;
      }
      if (project) router.back();
      else
        router.replace({
          pathname: "/",
          params: { project: savedId.current, mode: "page" },
        });
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={() => router.back()}
        >
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text style={styles.heading}>
          {project ? "プロジェクトの設定" : "新しいプロジェクト"}
        </Text>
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
            editable={!disabled && !savedId.current}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="プロジェクトの絵文字を選択"
            accessibilityState={{ expanded: emojiOpen }}
            disabled={disabled || Boolean(savedId.current)}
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
          editable={!disabled && !savedId.current}
        />
        <Text style={styles.label}>プロジェクトカラー</Text>
        <View style={styles.options}>
          {PROJECT_COLORS.map((item) => (
            <Pressable
              key={item}
              accessibilityRole="button"
              accessibilityLabel={`カラー ${item}`}
              accessibilityState={{ selected: color === item }}
              disabled={disabled || Boolean(savedId.current)}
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
            <Text style={styles.saveText}>
              {savedId.current
                ? "画面を再読み込み"
                : project
                  ? "設定を保存"
                  : "プロジェクトを作成"}
            </Text>
          )}
        </Pressable>
        {project && <Text style={styles.label}>プロジェクトのメンバー</Text>}
        {workspace.data?.people
          .filter((person) => person.projectId === project?.id)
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
