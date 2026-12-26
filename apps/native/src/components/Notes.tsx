import {
  NOTE_EXPORT_FORMATS,
  type Note,
  type NoteExportFormat,
  type NoteSummary,
  noteExport,
  noteFieldsSchema,
  type Snapshot,
  UNTITLED_NOTE,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { router } from "expo-router";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  type FlatListProps,
  Keyboard,
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { isWideScreen } from "../lib/columns";
import { NEW_NOTE_LINK } from "../lib/home-link";
import {
  caretMirrorText,
  NOTE_MIRROR_INSET,
  noteCaretScrollTarget,
} from "../lib/note-body-scroll";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { ModalSheet } from "./ModalSheet";

const CONTENT_PADDING = 16;

type Cursor = { updatedAt: string; id: string };
export function Notes({
  snapshot,
  enabled,
  editable,
  projectId,
  openNoteId,
  onNoteOpened,
  onRefresh,
  onScroll,
  onContentSizeChange,
  insetTop = 0,
}: {
  snapshot: Snapshot;
  enabled: boolean;
  editable: boolean;
  projectId?: string;
  // A memo to open on arrival, such as one tapped on the widget.
  openNoteId?: string | null;
  onNoteOpened?: () => void;
  onRefresh: () => Promise<void>;
  onScroll?: FlatListProps<NoteSummary | null>["onScroll"];
  onContentSizeChange?: (width: number, height: number) => void;
  // Room kept above the list for a header laid over it.
  insetTop?: number;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const [items, setItems] = useState<NoteSummary[]>([]);
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [search, setSearch] = useState(""),
    [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [editor, setEditor] = useState<Note | "new" | null>(null);
  const request = useRef<AbortController | null>(null);
  // 横向き・ワイド画面では4列、縦向きのスマホでは2列。
  const columns = isWideScreen(useWindowDimensions().width) ? 4 : 2;
  // 最後の行が埋まらないとき、カードが横幅いっぱいに伸びないよう空きを足す。
  const cells: (NoteSummary | null)[] = [
    ...items,
    ...Array.from<null>({
      length: (columns - (items.length % columns)) % columns,
    }).fill(null),
  ];
  const load = useCallback(
    async (next?: Cursor) => {
      if (!enabled) {
        setBusy(false);
        return;
      }
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setBusy(true);
      setError("");
      try {
        const page = await api.notes.list(
          { ...(query ? { query } : {}), ...(next ? { cursor: next } : {}) },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setItems((previous) =>
          Array.from(
            new Map(
              [...(next ? previous : []), ...page.notes].map((note) => [
                note.id,
                note,
              ]),
            ).values(),
          ),
        );
        setCursor(page.nextCursor);
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorMessage(cause));
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [enabled, query],
  );
  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);
  const noteOpened = useRef(onNoteOpened);
  noteOpened.current = onNoteOpened;
  const editing = useRef(false);
  editing.current = editor !== null;
  useEffect(() => {
    if (!enabled || !openNoteId) return;
    // Never replace an open editor: its unsaved text would be lost without the close prompt.
    if (editing.current) {
      setError("編集中のメモを閉じてから開いてください");
      noteOpened.current?.();
      return;
    }
    // "new" comes from the widget's add button and opens an empty memo.
    if (openNoteId === NEW_NOTE_LINK) {
      // Keep the request until the first sync makes the list editable, then open it once.
      if (!editable) {
        setError("接続すると新しいメモを開きます");
        return;
      }
      setError("");
      setEditor("new");
      noteOpened.current?.();
      return;
    }
    let current = true;
    setError("");
    api.notes
      .get({ id: openNoteId })
      .then((note) => {
        if (current && !editing.current) setEditor(note);
      })
      .catch((cause) => {
        if (current) setError(errorMessage(cause));
      })
      .finally(() => {
        // A superseded request must not clear the memo that replaced it.
        if (current) noteOpened.current?.();
      });
    return () => {
      current = false;
    };
  }, [enabled, openNoteId, editable]);
  async function open(id: string) {
    if (!enabled || busy) return;
    setBusy(true);
    setError("");
    try {
      setEditor(await api.notes.get({ id }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={styles.container}>
      <FlatList
        data={cells}
        // FlatList cannot change numColumns in place, so remount on a change.
        key={columns}
        numColumns={columns}
        keyExtractor={(item, index) => item?.id ?? `spacer-${index}`}
        contentContainerStyle={[
          styles.content,
          { paddingTop: CONTENT_PADDING + insetTop },
        ]}
        columnWrapperStyle={styles.columns}
        onScroll={onScroll}
        onContentSizeChange={onContentSizeChange}
        scrollEventThrottle={16}
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.row}>
              <View style={styles.grow}>
                <Text style={styles.heading}>メモ</Text>
                <Text style={styles.hint}>🔒 自分だけが見られるメモ</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                disabled={!editable}
                onPress={() => setEditor("new")}
              >
                <Text style={[styles.action, !editable && styles.disabled]}>
                  ＋ メモを追加
                </Text>
              </Pressable>
            </View>
            <View style={styles.row}>
              <TextInput
                style={[styles.input, styles.grow]}
                placeholder="メモを検索"
                placeholderTextColor={colors.mutedForeground}
                accessibilityLabel="メモを検索"
                value={search}
                onChangeText={setSearch}
                maxLength={100}
                editable={enabled}
                onSubmitEditing={() => setQuery(search.trim())}
              />
              <Pressable
                accessibilityRole="button"
                disabled={!enabled}
                onPress={() => setQuery(search.trim())}
              >
                <Text style={styles.action}>検索</Text>
              </Pressable>
            </View>
            {!enabled && (
              <Text style={styles.hint}>
                メモの読み込みにはインターネット接続が必要です。
              </Text>
            )}
            {!!error && (
              <View>
                <Text accessibilityRole="alert" style={styles.error}>
                  {error}
                </Text>
                <Pressable
                  disabled={!enabled || busy}
                  onPress={() => void load()}
                >
                  <Text style={styles.action}>再読み込み</Text>
                </Pressable>
              </View>
            )}
          </View>
        }
        renderItem={({ item }) =>
          item ? (
            <Pressable
              accessibilityRole="button"
              disabled={!enabled || busy}
              onPress={() => void open(item.id)}
              style={styles.card}
            >
              <Text style={styles.title} numberOfLines={2}>
                {item.title || UNTITLED_NOTE}
              </Text>
              <Text style={styles.preview} numberOfLines={4}>
                {item.preview || "本文はありません"}
              </Text>
              <Text style={styles.hint}>
                {new Date(item.updatedAt).toLocaleString("ja-JP", {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </Text>
            </Pressable>
          ) : (
            <View style={styles.spacer} />
          )
        }
        ListEmptyComponent={
          !busy && enabled && !error ? (
            <Text style={styles.empty}>
              {query
                ? "一致するメモはありません。"
                : "メモを追加して、必要になったらタスクに変換できます。"}
            </Text>
          ) : undefined
        }
        ListFooterComponent={
          <View style={styles.footer}>
            {busy && <ActivityIndicator color={colors.primary} />}
            {cursor && (
              <Pressable
                accessibilityRole="button"
                disabled={!enabled || busy}
                onPress={() => void load(cursor)}
              >
                <Text style={styles.action}>さらにメモを読み込む</Text>
              </Pressable>
            )}
          </View>
        }
      />
      {editor && (
        <NoteEditor
          key={editor === "new" ? "new" : editor.id}
          initial={editor === "new" ? undefined : editor}
          snapshot={snapshot}
          projectId={projectId}
          editable={editable}
          onClose={() => setEditor(null)}
          onSaved={() => load()}
          onRefresh={onRefresh}
        />
      )}
    </View>
  );
}

function NoteEditor({
  initial,
  snapshot,
  projectId,
  editable,
  onClose,
  onSaved,
  onRefresh,
}: {
  initial?: Note;
  snapshot: Snapshot;
  projectId?: string;
  editable: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const [base, setBase] = useState(initial),
    [title, setTitle] = useState(initial?.title ?? ""),
    [body, setBody] = useState(initial?.body ?? "");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [format, setFormat] = useState<NoteExportFormat>("txt");
  const [converting, setConverting] = useState(false);
  const [destination, setDestination] = useState(
    projectId ?? snapshot.projects[0]?.id ?? "",
  );
  const pending = useRef<PendingOperation | null>(null);
  const dirty = title !== (base?.title ?? "") || body !== (base?.body ?? "");
  const saveDisabled =
    !editable || busy || (!title.trim() && !body.trim()) || (!dirty && !!base);
  // タスクのタイトルは必須。無題のメモは変換時に入力してもらう。
  const [taskTitle, setTaskTitle] = useState("");
  // The body grows with its text and the sheet scrolls as a whole, so the end
  // of a long memo is never trapped inside a box under the keyboard or the
  // save button. The sheet follows the caret wherever it is: an invisible copy
  // of the text up to the caret, laid out the same way, gives its height.
  const scroll = useRef<ScrollViewInstance>(null);
  const viewport = useRef({ height: 0, offset: 0 });
  const bodyTop = useRef(0);
  const caretBottom = useRef(0);
  const [caret, setCaret] = useState(body.length);
  // The caret the person last placed, and the caret the copy was last laid
  // out for. Until they match, the measurement belongs to an older caret.
  const latestCaret = useRef(body.length);
  const measuredCaret = useRef<number | null>(null);
  const bodyFocused = useRef(false);
  const convertingNow = useRef(converting);
  convertingNow.current = converting;
  const followFrame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (followFrame.current !== null)
        cancelAnimationFrame(followFrame.current);
    },
    [],
  );
  function followCaret() {
    // Layout, text and selection events arrive in no fixed order: decide once they have all landed.
    if (followFrame.current !== null) cancelAnimationFrame(followFrame.current);
    followFrame.current = requestAnimationFrame(() => {
      followFrame.current = null;
      if (
        !bodyFocused.current ||
        convertingNow.current ||
        measuredCaret.current !== latestCaret.current
      )
        return;
      const y = noteCaretScrollTarget(
        bodyTop.current + caretBottom.current,
        viewport.current,
      );
      if (y !== null) scroll.current?.scrollTo({ y, animated: false });
    });
  }
  function close() {
    if (busy) return;
    if (dirty)
      Alert.alert("未保存の変更", "変更を保存せずに閉じますか？", [
        { text: "編集を続ける", style: "cancel" },
        { text: "保存せずに閉じる", style: "destructive", onPress: onClose },
      ]);
    else onClose();
  }
  // A tap outside the sheet keeps the changes: it saves and closes. When the
  // note cannot be saved (offline, emptied, or a save just failed, such as
  // after an edit on another device), ask before dropping them instead.
  function closeFromBackdrop() {
    if (busy) return;
    if (dirty && !saveDisabled && !error) void save();
    else close();
  }
  async function save() {
    if (!editable || busy) return;
    Keyboard.dismiss();
    const parsed = noteFieldsSchema.safeParse({ title, body });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "入力を確認してください");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const input = {
        ...parsed.data,
        ...(base ? { id: base.id, version: base.version } : {}),
      };
      pending.current = operationFor(pending.current, input, Crypto.randomUUID);
      const note = base
        ? await api.notes.update({
            ...parsed.data,
            id: base.id,
            version: base.version,
            operationId: pending.current.id,
          })
        : await api.notes.create({
            ...parsed.data,
            operationId: pending.current.id,
          });
      setBase(note);
      setTitle(note.title);
      setBody(note.body);
      pending.current = null;
      // Republish the widgets even if reloading the list below fails.
      refreshWidgets();
      await onSaved();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  // The memo widget only changes when the app republishes it, which a full
  // refresh does. Without this a saved memo waited for the next minute's
  // refresh, and never reached the widget when the app was closed first.
  function refreshWidgets() {
    void onRefresh().catch(() => undefined);
  }
  async function reload() {
    if (!base || !editable || busy) return;
    setBusy(true);
    try {
      const note = await api.notes.get({ id: base.id });
      setBase(note);
      setTitle(note.title);
      setBody(note.body);
      setError("");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!base || !editable || busy) return;
    setBusy(true);
    setError("");
    try {
      const input = { id: base.id, version: base.version };
      pending.current = operationFor(pending.current, input, Crypto.randomUUID);
      await api.notes.delete({ ...input, operationId: pending.current.id });
      pending.current = null;
      // Republish the widgets even if reloading the list below fails.
      refreshWidgets();
      await onSaved();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  async function share() {
    if (busy) return;
    setBusy(true);
    setError("");
    let file: File | undefined;
    try {
      if (!(await Sharing.isAvailableAsync()))
        throw new Error("この端末ではファイルを出力できません");
      const exported = noteExport(
        {
          title: title.trim() || UNTITLED_NOTE,
          body,
          createdAt: base?.createdAt ?? "",
          updatedAt: base?.updatedAt ?? "",
        },
        format,
      );
      file = new File(Paths.cache, `${Crypto.randomUUID()}-${exported.name}`);
      await file.write(exported.contents);
      await Sharing.shareAsync(file.uri, {
        mimeType: exported.mime.split(";")[0],
        dialogTitle: "メモを出力",
      });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      try {
        if (file?.exists) file.delete();
      } catch {
        console.warn(JSON.stringify({ event: "note_export_cleanup_failed" }));
      } finally {
        setBusy(false);
      }
    }
  }
  async function convert() {
    if (
      !base ||
      !destination ||
      !taskTitle.trim() ||
      !editable ||
      busy ||
      dirty
    )
      return;
    setBusy(true);
    setError("");
    try {
      const input = {
        noteId: base.id,
        noteVersion: base.version,
        projectId: destination,
        title: taskTitle.trim(),
        description: base.body,
        status: "todo" as const,
        priority: "none" as const,
        assigneeId: null,
        dueDate: null,
        dueAt: null,
        attachmentIds: [],
      };
      pending.current = operationFor(pending.current, input, Crypto.randomUUID);
      const task = await api.notes.convert({
        ...input,
        operationId: pending.current.id,
      });
      pending.current = null;
      setBase(await api.notes.get({ id: base.id }));
      setConverting(false);
      await Promise.all([onSaved(), onRefresh()]);
      onClose();
      router.push({ pathname: "/task/[id]", params: { id: task.id } });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ModalSheet
      title={
        converting ? "メモをタスクに変換" : base ? "メモの編集" : "新しいメモ"
      }
      visible
      onClose={converting ? () => !busy && setConverting(false) : close}
      onBackdrop={converting ? undefined : closeFromBackdrop}
    >
      <ScrollView
        ref={scroll}
        contentContainerStyle={styles.editor}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={(event) => {
          viewport.current.offset = event.nativeEvent.contentOffset.y;
        }}
        onLayout={(event: LayoutChangeEvent) => {
          // The keyboard shrinks the sheet: keep the caret above it.
          viewport.current.height = event.nativeEvent.layout.height;
          followCaret();
        }}
      >
        {converting ? (
          <>
            <Text style={styles.label}>タスクのタイトル</Text>
            <TextInput
              accessibilityLabel="タスクのタイトル"
              style={styles.input}
              placeholder="タイトルを入力"
              placeholderTextColor={colors.mutedForeground}
              value={taskTitle}
              onChangeText={setTaskTitle}
              maxLength={200}
              editable={editable && !busy}
            />
            <Text style={styles.hint}>
              作成したタスクは、選択したプロジェクトのメンバーに共有されます。元のメモは自分だけのメモとして残ります。
            </Text>
            <Text style={styles.label}>プロジェクト</Text>
            {snapshot.projects.map((project) => (
              <Pressable
                key={project.id}
                accessibilityRole="radio"
                accessibilityState={{ checked: destination === project.id }}
                onPress={() => setDestination(project.id)}
                disabled={busy}
                style={[
                  styles.choice,
                  destination === project.id && styles.selected,
                ]}
              >
                <Text style={styles.title}>
                  {destination === project.id ? "● " : "○ "}
                  {project.emoji ? `${project.emoji} ` : ""}
                  {project.name}
                </Text>
              </Pressable>
            ))}
            <Pressable
              accessibilityRole="button"
              disabled={!editable || busy || !destination || !taskTitle.trim()}
              onPress={() => void convert()}
              style={styles.primary}
            >
              <Text style={styles.primaryText}>
                {busy ? "変換中…" : "タスクに変換する"}
              </Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text style={styles.hint}>🔒 自分だけのメモ</Text>
            <Text style={styles.label}>メモのタイトル</Text>
            <TextInput
              accessibilityLabel="メモのタイトル"
              style={styles.input}
              placeholder="タイトル（未入力でも保存できます）"
              placeholderTextColor={colors.mutedForeground}
              value={title}
              onChangeText={setTitle}
              maxLength={200}
              editable={editable && !busy}
            />
            <Text style={styles.label}>メモの本文</Text>
            <View
              onLayout={(event: LayoutChangeEvent) => {
                bodyTop.current = event.nativeEvent.layout.y;
                followCaret();
              }}
            >
              <TextInput
                accessibilityLabel="メモの本文"
                style={[styles.input, styles.body]}
                placeholder="メモを書いてください…"
                placeholderTextColor={colors.mutedForeground}
                value={body}
                onChangeText={setBody}
                onSelectionChange={(event) => {
                  latestCaret.current = event.nativeEvent.selection.end;
                  setCaret(latestCaret.current);
                  // Waits for the copy to be laid out for this caret, unless it
                  // already is (the caret did not move, as when coming from the
                  // title with the keyboard already up).
                  followCaret();
                }}
                onFocus={() => {
                  bodyFocused.current = true;
                }}
                onBlur={() => {
                  bodyFocused.current = false;
                }}
                multiline
                scrollEnabled={false}
                textAlignVertical="top"
                maxLength={10000}
                editable={editable && !busy}
              />
              <Text
                testID="note-caret-mirror"
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[styles.input, styles.body, styles.caretMirror]}
                // Fires for every new text, even when its height stays the same,
                // so the measurement is always tied to the caret it was made for.
                onTextLayout={(event) => {
                  const lines = event.nativeEvent.lines;
                  const last = lines[lines.length - 1];
                  caretBottom.current =
                    NOTE_MIRROR_INSET + (last ? last.y + last.height : 0);
                  measuredCaret.current = caret;
                  followCaret();
                }}
              >
                {caretMirrorText(body, caret)}
              </Text>
            </View>
            <Text style={styles.hint}>
              {dirty
                ? "未保存の変更があります"
                : base
                  ? "保存済み"
                  : "新しいメモ"}{" "}
              · {body.length.toLocaleString()} / 10,000文字
            </Text>
            <Text style={styles.label}>出力形式</Text>
            <View style={styles.formats}>
              {(Object.keys(NOTE_EXPORT_FORMATS) as NoteExportFormat[]).map(
                (key) => (
                  <Pressable
                    key={key}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: format === key }}
                    onPress={() => setFormat(key)}
                    style={[styles.choice, format === key && styles.selected]}
                  >
                    <Text style={styles.action}>{key.toUpperCase()}</Text>
                  </Pressable>
                ),
              )}
            </View>
            <Pressable
              accessibilityRole="button"
              disabled={busy || (!title && !body)}
              onPress={() => void share()}
            >
              <Text style={styles.action}>ファイルを出力</Text>
            </Pressable>
            {base?.taskId ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy || dirty}
                onPress={() => {
                  onClose();
                  router.push({
                    pathname: "/task/[id]",
                    params: { id: base.taskId ?? "" },
                  });
                }}
              >
                <Text style={styles.action}>変換したタスクを開く ›</Text>
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="button"
                disabled={
                  !editable ||
                  busy ||
                  dirty ||
                  !base ||
                  !snapshot.projects.length
                }
                onPress={() => {
                  setTaskTitle(base?.title ?? "");
                  // The body leaves the screen; nothing follows its caret now.
                  bodyFocused.current = false;
                  setConverting(true);
                }}
              >
                <Text
                  style={[
                    styles.action,
                    (!editable ||
                      dirty ||
                      !base ||
                      !snapshot.projects.length) &&
                      styles.disabled,
                  ]}
                >
                  タスクに変換
                </Text>
              </Pressable>
            )}
            {base && (
              <Pressable
                accessibilityRole="button"
                disabled={!editable || busy}
                onPress={() =>
                  Alert.alert(
                    "メモを削除",
                    "このメモを削除します。変換したタスクは残ります。",
                    [
                      { text: "キャンセル", style: "cancel" },
                      {
                        text: "削除",
                        style: "destructive",
                        onPress: () => void remove(),
                      },
                    ],
                  )
                }
              >
                <Text style={styles.error}>メモを削除</Text>
              </Pressable>
            )}
          </>
        )}
        {!!error && (
          <View>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            {base && (
              <Pressable
                disabled={!editable || busy}
                onPress={() =>
                  Alert.alert(
                    "最新の内容を読み込む",
                    "入力内容を最新の保存内容で置き換えます。",
                    [
                      { text: "キャンセル", style: "cancel" },
                      { text: "読み込む", onPress: () => void reload() },
                    ],
                  )
                }
              >
                <Text style={styles.action}>最新の内容を読み込む</Text>
              </Pressable>
            )}
          </View>
        )}
      </ScrollView>
      {!converting && (
        // 保存ボタンはスクロール領域の外に置き、キーボード表示中も見えたまま1回のタップで押せるようにする。
        <View style={styles.editorFooter}>
          <Pressable
            accessibilityRole="button"
            disabled={saveDisabled}
            onPress={() => void save()}
            style={[styles.primary, saveDisabled && styles.disabled]}
          >
            <Text style={styles.primaryText}>
              {busy ? "処理中…" : "メモを保存"}
            </Text>
          </Pressable>
        </View>
      )}
    </ModalSheet>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    container: { flex: 1 },
    content: { padding: CONTENT_PADDING, paddingBottom: 40 },
    header: { gap: 16, marginBottom: 18 },
    row: { flexDirection: "row", alignItems: "center", gap: 12 },
    grow: { flex: 1 },
    heading: { fontSize: 21, color: colors.foreground, fontWeight: "700" },
    title: { color: colors.foreground, fontSize: 16, fontWeight: "700" },
    hint: { color: colors.mutedForeground, fontSize: 12, lineHeight: 20 },
    preview: { color: colors.mutedForeground, fontSize: 14, lineHeight: 22 },
    columns: { gap: 12 },
    spacer: { flex: 1 },
    card: {
      flex: 1,
      padding: 14,
      gap: 8,
      marginBottom: 12,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    action: {
      color: colors.primary,
      fontWeight: "700",
      fontSize: 13,
      paddingVertical: 8,
    },
    input: {
      color: colors.foreground,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
      borderRadius: 12,
      backgroundColor: colors.muted,
      fontSize: 15,
    },
    body: { minHeight: 220, lineHeight: 24 },
    // Same box as the body, measured only to its own text (no minimum height).
    caretMirror: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      minHeight: 0,
      opacity: 0,
    },
    label: { color: colors.mutedForeground, fontSize: 12, fontWeight: "700" },
    editor: { padding: 20, gap: 14 },
    editorFooter: {
      paddingHorizontal: 20,
      paddingVertical: 12,
      borderTopWidth: 1,
      borderColor: colors.border,
    },
    error: { color: colors.destructive, fontSize: 13, lineHeight: 21 },
    empty: {
      textAlign: "center",
      padding: 30,
      color: colors.mutedForeground,
      lineHeight: 24,
    },
    footer: { alignItems: "center", padding: 16, gap: 10 },
    primary: {
      backgroundColor: colors.primary,
      padding: 15,
      borderRadius: 12,
      alignItems: "center",
    },
    primaryText: { color: colors.primaryForeground, fontWeight: "700" },
    disabled: { opacity: 0.4 },
    choice: {
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
      borderRadius: 12,
    },
    selected: {
      backgroundColor: colors.secondary,
      borderColor: colors.primary,
    },
    formats: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  });
