import type {
  Attachment,
  Project,
  Snapshot,
  ThreadMessage,
} from "@taskroom/shared";
import { ATTACHMENT_RETENTION_MS } from "@taskroom/shared";
import {
  ArrowUpRight,
  ListPlus,
  MessageSquare,
  Pencil,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { messageFoldLabel, useReportedMessage } from "../lib/reported-messages";
import { AttachmentList, Avatar, MessageText } from "./common";
import { MessageFold } from "./MessageFold";
import { SafetyMenu } from "./SafetyMenu";

export function ChatMessage({
  message,
  snapshot,
  project,
  attachments,
  disabled,
  inThread,
  onThread,
  onEdit,
  onDelete,
  onConvert,
  onTask,
}: {
  message: ThreadMessage;
  snapshot: Snapshot;
  project: Project;
  attachments: Attachment[];
  disabled: boolean;
  inThread?: boolean;
  onThread: (id: string, trigger: HTMLButtonElement) => void;
  onEdit: (message: ThreadMessage) => void;
  onDelete: (message: ThreadMessage) => void;
  onConvert: (message: ThreadMessage) => void;
  onTask: (id: string) => void;
}) {
  const person = snapshot.people.find(
    (p) => p.projectId === project.id && p.id === message.authorId,
  );
  const own = message.authorId === snapshot.user.id;
  const taskId =
    snapshot.tasks.find((task) => task.sourceMessageId === message.id)?.id ??
    message.taskId;
  const reported = useReportedMessage(snapshot.user.id, message.id);
  const foldLabel = messageFoldLabel({
    own,
    deleted: !!message.deletedAt,
    blocked: !!snapshot.blockedUserIds?.includes(message.authorId),
    reported,
  });
  // 開いた投稿も、通報やブロックで畳み方が変わったら畳み直す。
  const [revealed, setRevealed] = useState(false);
  const [foldKey, setFoldKey] = useState(`${foldLabel}:${reported}`);
  if (foldKey !== `${foldLabel}:${reported}`) {
    setFoldKey(`${foldLabel}:${reported}`);
    setRevealed(false);
  }
  const content = (
    <>
      <p
        className={`message-body ${message.deletedAt ? "message-deleted" : ""}`}
      >
        {message.deletedAt ? (
          "このメッセージは削除されました。"
        ) : (
          <MessageText
            body={message.body}
            people={snapshot.people.filter(
              (p) =>
                p.projectId === project.id && message.mentions.includes(p.id),
            )}
          />
        )}
      </p>
      {!message.deletedAt && (
        <AttachmentList
          attachments={attachments.filter(
            (a) =>
              a.targetType === "message" &&
              a.targetId === message.id &&
              Date.parse(message.createdAt) >
                Date.parse(snapshot.serverTime) - ATTACHMENT_RETENTION_MS,
          )}
        />
      )}
    </>
  );
  return (
    <article
      className={`chat-message ${own ? "chat-message-own" : "chat-message-other"}`}
      id={`${inThread ? "thread-message" : "message"}-${message.id}`}
      aria-label={
        own ? "自分のメッセージ" : `${person?.name ?? "元メンバー"}のメッセージ`
      }
    >
      <Avatar person={person} />
      <div className="message-stack">
        <div className="message-meta">
          <strong>{person?.name ?? "元メンバー"}</strong>
          {own && <small>自分</small>}
          <time dateTime={message.createdAt}>
            {new Intl.DateTimeFormat("ja-JP", {
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "Asia/Tokyo",
            }).format(new Date(message.createdAt))}
          </time>
          {message.version > 1 && !message.deletedAt && <small>編集済み</small>}
          {!inThread && message.threadRootId !== message.id && (
            <small>スレッド内の返信</small>
          )}
        </div>
        <div className="message-content">
          {foldLabel ? (
            <MessageFold
              label={foldLabel}
              open={revealed}
              onOpenChange={setRevealed}
            >
              {content}
            </MessageFold>
          ) : (
            content
          )}
        </div>
        <div className="message-actions">
          {!inThread && (
            <button
              type="button"
              className="message-reply-button"
              onClick={(e) => onThread(message.id, e.currentTarget)}
              disabled={disabled}
            >
              <MessageSquare size={14} />
              {message.threadRootId !== message.id
                ? "スレッドを開く"
                : message.replyCount > 0
                  ? `${message.replyCount}件の返信`
                  : "スレッドで返信"}
            </button>
          )}
          {!message.deletedAt && (!foldLabel || revealed) && (
            <button
              type="button"
              className="message-task-button"
              onClick={() => (taskId ? onTask(taskId) : onConvert(message))}
              disabled={disabled}
            >
              {taskId ? <ArrowUpRight size={13} /> : <ListPlus size={13} />}
              <span>{taskId ? "タスクを開く" : "タスクにする"}</span>
            </button>
          )}
          {!message.deletedAt && !own && (
            <SafetyMenu
              snapshot={snapshot}
              targetUserId={message.authorId}
              targetName={person?.name ?? "元メンバー"}
              messageId={message.id}
              disabled={disabled}
              triggerLabel="このメッセージの通報・ブロック"
            />
          )}
          {!message.deletedAt && own && (
            <>
              <button
                type="button"
                className="icon-button"
                aria-label="メッセージを編集"
                disabled={disabled}
                onClick={() => onEdit(message)}
              >
                <Pencil size={13} />
              </button>
              <button
                type="button"
                className="icon-button message-delete-button"
                aria-label="メッセージを削除"
                disabled={disabled}
                onClick={() => onDelete(message)}
              >
                <Trash2 size={13} />
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}
