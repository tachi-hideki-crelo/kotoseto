import type { Message, Project, Snapshot } from "@taskroom/shared";
import {
  ArrowUpRight,
  AtSign,
  CheckCheck,
  CornerDownLeft,
  ListPlus,
  MessageSquare,
  Pencil,
  Search,
  Send,
} from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { useChatRead } from "../lib/chat-read";
import { useOperation } from "../lib/workspace";
import {
  AttachmentList,
  Avatar,
  Button,
  MessageText,
  Modal,
  type Uploaded,
  UploadField,
} from "./common";
export default function Chat({
  snapshot,
  project,
  disabled,
  onRefresh,
  onConvert,
  onTask,
}: {
  snapshot: Snapshot;
  project: Project;
  disabled: boolean;
  onRefresh: () => Promise<unknown>;
  onConvert: (message: Message) => void;
  onTask: (id: string) => void;
}) {
  const [body, setBody] = useState(""),
    [files, setFiles] = useState<Uploaded[]>([]),
    [mentions, setMentions] = useState<string[]>([]),
    [showMentions, setShowMentions] = useState(false),
    [busy, setBusy] = useState(false),
    [uploading, setUploading] = useState(false),
    [error, setError] = useState("");
  const [older, setOlder] = useState<Message[]>([]),
    [loadingOlder, setLoadingOlder] = useState(false),
    [allLoaded, setAllLoaded] = useState(false),
    [editing, setEditing] = useState<Message | null>(null),
    [editBody, setEditBody] = useState("");
  const [searchText, setSearchText] = useState("");
  const [searchResult, setSearchResult] = useState<{
    query: string;
    messages: Message[];
    truncated: boolean;
  } | null>(null);
  const [searching, setSearching] = useState(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const operation = useOperation();
  const people = snapshot.people.filter((p) => p.projectId === project.id);
  const {
    messages: current,
    readError,
    retryRead,
    recent,
  } = useChatRead(snapshot, project.id, !disabled && !searchResult);
  const messages = [
    ...older.filter((m) => !current.some((n) => n.id === m.id)),
    ...current,
  ];
  const sourceTaskIds = new Map<string, string>();
  for (const task of snapshot.tasks)
    if (task.sourceMessageId) sourceTaskIds.set(task.sourceMessageId, task.id);
  const shownMessages = (searchResult?.messages ?? messages).map((message) => {
    const taskId = sourceTaskIds.get(message.id) ?? message.taskId;
    return taskId === message.taskId ? message : { ...message, taskId };
  });
  async function searchMessages(event: React.FormEvent) {
    event.preventDefault();
    const query = searchText.trim();
    if (disabled || searching || query.length < 2) return;
    setSearching(true);
    try {
      const result = await api.messages.search({
        projectId: project.id,
        query,
      });
      setSearchResult({ query, ...result });
    } catch (cause) {
      toast.error(errorMessage(cause));
    } finally {
      setSearching(false);
    }
  }
  async function send() {
    if (busy || uploading || disabled || (!body.trim() && !files.length))
      return;
    setBusy(true);
    setError("");
    try {
      const data = {
        projectId: project.id,
        body,
        attachmentIds: files.map((f) => f.id),
        mentions: mentions.filter((id) => {
          const p = people.find((p) => p.id === id);
          return p && body.includes(`@${p.name}`);
        }),
      };
      await api.messages.create({ ...data, operationId: operation(data) });
      setBody("");
      setFiles([]);
      setMentions([]);
      setSearchResult(null);
      await onRefresh();
      composer.current?.focus();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function loadOlder() {
    setLoadingOlder(true);
    try {
      const result = await api.messages.older({
        projectId: project.id,
        ...(messages[0]
          ? { before: messages[0].createdAt, beforeId: messages[0].id }
          : {}),
      });
      setOlder([...result, ...older]);
      if (result.length < 50) setAllLoaded(true);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoadingOlder(false);
    }
  }
  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    try {
      await api.messages.edit({
        id: editing.id,
        version: editing.version,
        body: editBody,
        operationId: crypto.randomUUID(),
      });
      setEditing(null);
      setSearchResult(null);
      await onRefresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="chat-layout">
      <div className="chat-main">
        <div className="chat-intro">
          <span className="chat-intro-icon" style={{ color: project.color }}>
            <MessageSquare size={25} />
          </span>
          <h2>{project.name}のチャット</h2>
          <p>相談も、アイデアも。会話から次のタスクへ。</p>
          <p>
            添付は投稿から7日間保存します。タスクに登録した添付はタスク側でも保存します。
          </p>
        </div>
        <form
          className="chat-search"
          onSubmit={(event) => void searchMessages(event)}
        >
          <label className="sr-only" htmlFor="chat-search-input">
            チャットの本文を検索
          </label>
          <input
            id="chat-search-input"
            type="search"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="チャットの本文を検索（2文字以上）"
            minLength={2}
            maxLength={100}
            disabled={disabled || searching}
          />
          <Button
            type="submit"
            disabled={disabled || searching || searchText.trim().length < 2}
          >
            <Search size={14} />
            {searching ? "検索中…" : "検索"}
          </Button>
        </form>
        {searchResult && (
          <div className="chat-search-summary" role="status">
            <span>
              「{searchResult.query}」の結果 {searchResult.messages.length}件
              {searchResult.truncated && "（新しい順に50件まで表示）"}
            </span>
            <button type="button" onClick={() => setSearchResult(null)}>
              会話に戻る
            </button>
          </div>
        )}
        {recent.isError && (
          <p className="form-error" role="alert">
            最新のメッセージを読み込めませんでした。
            <button
              type="button"
              onClick={() => void recent.refetch()}
              disabled={disabled}
            >
              再読み込み
            </button>
          </p>
        )}
        {readError && (
          <p className="form-error" role="alert">
            既読状態を保存できませんでした。{errorMessage(readError)}
            <button type="button" onClick={retryRead} disabled={disabled}>
              再試行
            </button>
          </p>
        )}
        <div className="chat-messages">
          {recent.isFetching && current.length === 0 && (
            <p role="status">最新のメッセージを読み込んでいます…</p>
          )}
          {!searchResult && !allLoaded && (
            <button
              type="button"
              className="load-older"
              onClick={() => void loadOlder()}
              disabled={loadingOlder || disabled}
            >
              {loadingOlder ? "読み込み中…" : "以前のメッセージを表示"}
            </button>
          )}
          {searchResult && shownMessages.length === 0 && (
            <p className="chat-search-empty">一致する投稿はありません。</p>
          )}
          {shownMessages.map((message) => {
            const person = people.find((p) => p.id === message.authorId);
            const isOwn = message.authorId === snapshot.user.id;
            return (
              <article
                className={`chat-message ${isOwn ? "chat-message-own" : "chat-message-other"}`}
                id={`message-${message.id}`}
                key={message.id}
                aria-label={
                  isOwn
                    ? "自分のメッセージ"
                    : `${person?.name ?? "元メンバー"}のメッセージ`
                }
              >
                {!isOwn && <Avatar person={person} />}
                <div className="message-stack">
                  <div className="message-meta">
                    <strong>
                      {isOwn ? "自分" : (person?.name ?? "元メンバー")}
                    </strong>
                    <time>
                      {new Intl.DateTimeFormat("ja-JP", {
                        month: "numeric",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                        timeZone: "Asia/Tokyo",
                      }).format(new Date(message.createdAt))}
                    </time>
                    {message.version > 1 && <small>編集済み</small>}
                  </div>
                  <div className="message-content">
                    <p className="message-body">
                      <MessageText body={message.body} />
                    </p>
                    <AttachmentList
                      attachments={snapshot.attachments.filter(
                        (a) =>
                          a.targetType === "message" &&
                          a.targetId === message.id,
                      )}
                    />
                    {message.taskId && (
                      <button
                        className="converted-task"
                        type="button"
                        onClick={() => onTask(message.taskId ?? "")}
                      >
                        <CheckCheck size={13} />
                        このメッセージからタスクを作成済み
                      </button>
                    )}
                  </div>
                  <div className="message-actions">
                    {isOwn || project.role === "admin" ? (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label="メッセージを編集"
                        onClick={() => {
                          setEditing(message);
                          setEditBody(message.body);
                        }}
                        disabled={disabled}
                      >
                        <Pencil size={13} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="message-task-button"
                      onClick={() =>
                        message.taskId
                          ? onTask(message.taskId)
                          : onConvert(message)
                      }
                      disabled={disabled}
                    >
                      {message.taskId ? (
                        <ArrowUpRight size={13} />
                      ) : (
                        <ListPlus size={13} />
                      )}
                      <span>
                        {message.taskId ? "タスクを開く" : "タスクにする"}
                      </span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
        <div className="composer">
          <label className="sr-only" htmlFor="chat-composer">
            メッセージ
          </label>
          <textarea
            ref={composer}
            id="chat-composer"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={3}
            maxLength={10000}
            placeholder={`${project.name}にメッセージを送る…`}
            disabled={disabled || busy}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <UploadField
            projectId={project.id}
            files={files}
            setFiles={setFiles}
            disabled={disabled || busy}
            onBusy={setUploading}
          />
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="composer-toolbar">
            <div className="mention-wrap">
              <button
                type="button"
                className="icon-button"
                aria-label="メンションするメンバーを選択"
                onClick={() => setShowMentions(!showMentions)}
                disabled={disabled}
              >
                <AtSign size={17} />
              </button>
              {showMentions && (
                <div className="mention-menu">
                  {people.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setBody(`${body}${body ? " " : ""}@${p.name} `);
                        setMentions([...new Set([...mentions, p.id])]);
                        setShowMentions(false);
                        composer.current?.focus();
                      }}
                    >
                      <Avatar person={p} />
                      {p.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <span className="composer-hint">
              <CornerDownLeft size={12} />
              送信 · Shift + Enterで改行
            </span>
            <Button
              type="button"
              className="primary-button"
              onClick={() => void send()}
              disabled={
                disabled || busy || uploading || (!body.trim() && !files.length)
              }
            >
              <Send size={14} />
              {busy ? "送信中…" : "送信"}
            </Button>
          </div>
        </div>
      </div>
      <aside className="chat-aside">
        <h3>このプロジェクトについて</h3>
        <p>{project.description || "チームでタスクを進めるための場所です。"}</p>
        <div className="aside-divider" />
        <h3>
          参加メンバー <span className="count">{people.length}</span>
        </h3>
        {people.map((p) => (
          <div className="aside-person" key={p.id}>
            <Avatar person={p} />
            <span>{p.name}</span>
            {p.role === "admin" && <small>管理者</small>}
          </div>
        ))}
        <div className="chat-tip">
          <ListPlus size={19} />
          <h4>会話を、次のアクションに。</h4>
          <p>
            メッセージの「タスクにする」から、内容と添付をそのままタスクにできます。
          </p>
        </div>
      </aside>
      {editing && (
        <Modal title="メッセージを編集" onClose={() => setEditing(null)}>
          <form className="modal-body stack-form" onSubmit={saveEdit}>
            <label className="sr-only" htmlFor="edit-message">
              メッセージの内容
            </label>
            <textarea
              id="edit-message"
              rows={5}
              value={editBody}
              onChange={(e) => setEditBody(e.target.value)}
              required
              maxLength={10000}
            />
            <p className="form-hint">
              この投稿から作成済みのタスクには反映されません。
            </p>
            <Button type="submit" className="primary-button" disabled={busy}>
              変更を保存
            </Button>
          </form>
        </Modal>
      )}
    </div>
  );
}
