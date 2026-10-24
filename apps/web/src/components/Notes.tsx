import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  NOTE_EXPORT_FORMATS,
  type Note,
  type NoteExportFormat,
  noteExport,
  noteFieldsSchema,
  type Snapshot,
  type Task,
} from "@taskroom/shared";
import {
  ArrowUpRight,
  Download,
  FileText,
  LoaderCircle,
  LockKeyhole,
  NotebookPen,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { useOperation } from "../lib/workspace";
import { Button, Field, Modal } from "./common";
import TaskDialog from "./TaskDialog";

type Cursor = { updatedAt: string; id: string };
export default function Notes({
  snapshot,
  projectId,
  online,
  disabled,
  onOpenTask,
  onRefresh,
}: {
  snapshot: Snapshot;
  projectId?: string;
  online: boolean;
  disabled: boolean;
  onOpenTask: (task: Task) => void;
  onRefresh: () => Promise<void>;
}) {
  const client = useQueryClient();
  const [search, setSearch] = useState(""),
    [query, setQuery] = useState("");
  const [editor, setEditor] = useState<Note | "new" | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState("");
  const openRequest = useRef(0);
  const notes = useInfiniteQuery({
    queryKey: ["personal-notes", snapshot.user.id, query],
    initialPageParam: null as Cursor | null,
    queryFn: ({ pageParam, signal }) =>
      api.notes.list(
        {
          ...(query ? { query } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal },
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: online,
    retry: false,
    staleTime: 10000,
    gcTime: 60000,
  });
  async function open(id: string) {
    if (!online || loading) return;
    const request = ++openRequest.current;
    setLoading(id);
    setError("");
    try {
      const note = await api.notes.get({ id });
      if (request === openRequest.current) setEditor(note);
    } catch (cause) {
      if (request === openRequest.current) setError(errorMessage(cause));
    } finally {
      if (request === openRequest.current) setLoading(null);
    }
  }
  async function refresh() {
    await client.invalidateQueries({
      queryKey: ["personal-notes", snapshot.user.id],
    });
  }
  const items = Array.from(
    new Map(
      (notes.data?.pages.flatMap((page) => page.notes) ?? []).map((note) => [
        note.id,
        note,
      ]),
    ).values(),
  );
  return (
    <section className="notes-page" aria-label="個人メモ">
      <div className="notes-heading">
        <div>
          <h2>
            <NotebookPen size={21} />
            メモ
          </h2>
          <p>
            <LockKeyhole size={13} />
            このメモは自分だけが見られます
          </p>
        </div>
        <Button disabled={disabled} onClick={() => setEditor("new")}>
          <Plus size={16} />
          メモを追加
        </Button>
      </div>
      <form
        className="notes-search"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(search.trim());
        }}
      >
        <label className="search-box">
          <Search size={16} />
          <input
            aria-label="メモを検索"
            placeholder="タイトル・本文を検索…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            maxLength={100}
            disabled={!online}
          />
        </label>
        <Button type="submit" variant="outline" disabled={!online}>
          検索
        </Button>
      </form>
      {!online && (
        <p className="empty-inline">
          メモの読み込みにはインターネット接続が必要です。
        </p>
      )}
      {(error || notes.isError) && (
        <div role="alert" className="form-error">
          {error || errorMessage(notes.error)}
          <Button
            variant="outline"
            size="sm"
            disabled={!online || notes.isFetching}
            onClick={() => {
              setError("");
              void notes.refetch();
            }}
          >
            再読み込み
          </Button>
        </div>
      )}
      {online && notes.isPending && (
        <p className="empty-inline">
          <LoaderCircle size={16} className="spin" />
          メモを読み込み中…
        </p>
      )}
      <div className="notes-grid">
        {items.map((note) => (
          <button
            key={note.id}
            type="button"
            className="note-card"
            onClick={() => void open(note.id)}
            disabled={!online || !!loading}
          >
            <span className="note-card-icon">
              <FileText size={18} />
            </span>
            <strong>{note.title}</strong>
            <p>{note.preview || "本文はありません"}</p>
            <small>
              {loading === note.id
                ? "読み込み中…"
                : new Date(note.updatedAt).toLocaleString("ja-JP", {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
            </small>
          </button>
        ))}
      </div>
      {online && !notes.isPending && !notes.isError && !items.length && (
        <div className="notes-empty">
          <NotebookPen size={32} />
          <h3>
            {query
              ? "一致するメモはありません"
              : "最初のメモを書いてみましょう"}
          </h3>
          <p>メモを残して、必要になったらタスクに変換できます。</p>
        </div>
      )}
      {notes.hasNextPage && (
        <Button
          className="notes-more"
          variant="outline"
          disabled={!online || notes.isFetching}
          onClick={() => void notes.fetchNextPage()}
        >
          さらにメモを読み込む
        </Button>
      )}
      {editor && (
        <NoteEditor
          key={editor === "new" ? "new" : editor.id}
          initial={editor === "new" ? undefined : editor}
          snapshot={snapshot}
          projectId={projectId}
          disabled={disabled}
          onClose={() => setEditor(null)}
          onSaved={refresh}
          onOpenTask={onOpenTask}
          onRefresh={onRefresh}
        />
      )}
    </section>
  );
}

function NoteEditor({
  initial,
  snapshot,
  projectId,
  disabled,
  onClose,
  onSaved,
  onOpenTask,
  onRefresh,
}: {
  initial?: Note;
  snapshot: Snapshot;
  projectId?: string;
  disabled: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onOpenTask: (task: Task) => void;
  onRefresh: () => Promise<void>;
}) {
  const [base, setBase] = useState(initial);
  const [title, setTitle] = useState(initial?.title ?? ""),
    [body, setBody] = useState(initial?.body ?? "");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [discard, setDiscard] = useState(false),
    [deleting, setDeleting] = useState(false),
    [converting, setConverting] = useState(false);
  const [format, setFormat] = useState<NoteExportFormat>("txt");
  const operation = useOperation();
  const form = useRef<HTMLFormElement>(null);
  const saveReleasedAt = useRef(0),
    savedOnPress = useRef(false);
  const dirty = title !== (base?.title ?? "") || body !== (base?.body ?? "");
  const conflict = !!error;
  function close() {
    if (busy) return;
    if (dirty) setDiscard(true);
    else onClose();
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (disabled || busy) return;
    const parsed = noteFieldsSchema.safeParse({ title, body });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "入力内容を確認してください");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const input = {
        ...parsed.data,
        ...(base ? { id: base.id, version: base.version } : {}),
      };
      const note = base
        ? await api.notes.update({
            ...parsed.data,
            id: base.id,
            version: base.version,
            operationId: operation(input),
          })
        : await api.notes.create({
            ...parsed.data,
            operationId: operation(input),
          });
      setBase(note);
      setTitle(note.title);
      setBody(note.body);
      toast.success("メモを保存しました");
      await onSaved();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  async function reload() {
    if (!base || disabled || busy) return;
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
    if (!base || disabled || busy) return;
    setBusy(true);
    setError("");
    try {
      const input = { id: base.id, version: base.version };
      await api.notes.delete({ ...input, operationId: operation(input) });
      await onSaved();
      toast.success("メモを削除しました");
      onClose();
    } catch (cause) {
      setDeleting(false);
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  function download() {
    const file = noteExport(
      {
        title: title.trim() || "無題のメモ",
        body,
        createdAt: base?.createdAt ?? "",
        updatedAt: base?.updatedAt ?? "",
      },
      format,
    );
    const url = URL.createObjectURL(
      new Blob([file.contents], { type: file.mime }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  async function openTask() {
    if (!base?.taskId || busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.tasks.get({ id: base.taskId });
      onClose();
      onOpenTask(result.task);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  if (converting && base)
    return (
      <TaskDialog
        snapshot={snapshot}
        note={base}
        projectId={projectId}
        disabled={disabled}
        onSource={() => {}}
        onClose={() => setConverting(false)}
        onSaved={async (id) => {
          if (id) {
            const latest = await api.notes.get({ id: base.id });
            setBase(latest);
            await Promise.all([onSaved(), onRefresh()]);
          }
        }}
      />
    );
  return (
    <>
      <Modal title={base ? "メモの編集" : "新しいメモ"} drawer onClose={close}>
        <form ref={form} className="note-editor" onSubmit={save}>
          <p className="note-private">
            <LockKeyhole size={14} />
            自分だけのメモ
          </p>
          <Field label="メモのタイトル">
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              required
              maxLength={200}
              disabled={disabled || busy}
              placeholder="タイトルを入力"
            />
          </Field>
          <Field label="メモの本文">
            <textarea
              className="note-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              maxLength={10000}
              disabled={disabled || busy}
              placeholder="メモを書いてください…"
            />
          </Field>
          <div className="note-save-state">
            <span>
              {dirty
                ? "未保存の変更があります"
                : base
                  ? "保存済み"
                  : "新しいメモ"}
            </span>
            <small>{body.length.toLocaleString()} / 10,000文字</small>
          </div>
          {error && (
            <div role="alert" className="form-error">
              {error}
              {base && conflict && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled || busy}
                  onClick={() => void reload()}
                >
                  最新の内容を読み込む（入力を置き換える）
                </Button>
              )}
            </div>
          )}
          <div className="note-export">
            <Field label="出力形式">
              <select
                value={format}
                onChange={(event) =>
                  setFormat(event.target.value as NoteExportFormat)
                }
              >
                {(Object.keys(NOTE_EXPORT_FORMATS) as NoteExportFormat[]).map(
                  (key) => (
                    <option key={key} value={key}>
                      {NOTE_EXPORT_FORMATS[key].label}
                    </option>
                  ),
                )}
              </select>
            </Field>
            <Button
              variant="outline"
              onClick={download}
              disabled={busy || (!title && !body)}
            >
              <Download size={15} />
              ダウンロード
            </Button>
          </div>
          <div className="note-actions">
            {base && (
              <Button
                variant="ghost"
                disabled={disabled || busy}
                onClick={() => setDeleting(true)}
              >
                <Trash2 size={15} />
                削除
              </Button>
            )}
            <span className="tab-spacer" />
            {base?.taskId ? (
              <Button
                variant="outline"
                disabled={disabled || busy || dirty}
                onClick={() => void openTask()}
              >
                <ArrowUpRight size={15} />
                変換したタスクを開く
              </Button>
            ) : (
              <Button
                variant="outline"
                disabled={
                  disabled ||
                  busy ||
                  dirty ||
                  !base ||
                  !snapshot.projects.length
                }
                title={
                  !base || dirty ? "メモを保存してから変換できます" : undefined
                }
                onClick={() => setConverting(true)}
              >
                タスクに変換
              </Button>
            )}
            <Button
              type="submit"
              disabled={disabled || busy || (!dirty && !!base)}
              onPointerDown={(event) => {
                // 入力欄からフォーカスを外さずに押させる。スマホではフォーカスが外れると
                // キーボードが閉じて画面が動き、最初のタップが保存ボタンに届かないため。
                event.preventDefault();
                savedOnPress.current = false;
                // MacのSafariは日本語入力中にトラックパッドのタップで押すと、
                // pointerup が pointerdown より先に届き click が起きない（WebKit bug 219670）。
                // 離した直後に押下が届いたら、その場で保存する。
                if (
                  event.isPrimary &&
                  event.button === 0 &&
                  performance.now() - saveReleasedAt.current < 1000
                ) {
                  saveReleasedAt.current = 0;
                  // 入力エラーで送信されないときは、次の保存操作を止めない。
                  savedOnPress.current = !!form.current?.checkValidity();
                  form.current?.requestSubmit();
                }
              }}
              onPointerUp={(event) => {
                if (event.isPrimary && event.button === 0)
                  saveReleasedAt.current = performance.now();
              }}
              onClick={(event) => {
                saveReleasedAt.current = 0;
                // 押下で保存済みなら、同じ操作で遅れて届いた click で二重に保存しない。
                // キーボードでの操作（detail が 0）は別の操作なので止めない。
                if (savedOnPress.current && event.detail > 0)
                  event.preventDefault();
                savedOnPress.current = false;
              }}
            >
              {busy ? "保存中…" : "メモを保存"}
            </Button>
          </div>
        </form>
      </Modal>
      {discard && (
        <Modal title="未保存の変更" onClose={() => setDiscard(false)}>
          <p>変更を保存せずにメモを閉じますか？</p>
          <div className="form-actions">
            <Button variant="outline" onClick={() => setDiscard(false)}>
              編集を続ける
            </Button>
            <Button onClick={onClose}>保存せずに閉じる</Button>
          </div>
        </Modal>
      )}
      {deleting && (
        <Modal title="メモを削除" onClose={() => !busy && setDeleting(false)}>
          <p>このメモを削除します。変換したタスクは残ります。</p>
          <div className="form-actions">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setDeleting(false)}
            >
              キャンセル
            </Button>
            <Button disabled={busy} onClick={() => void remove()}>
              メモを削除する
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
