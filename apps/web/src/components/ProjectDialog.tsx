import { useQueryClient } from "@tanstack/react-query";
import {
  isProjectHost,
  PROJECT_COLORS,
  PROJECT_EMOJIS,
  type Project,
  type Snapshot,
} from "@taskroom/shared";
import { Check, LoaderCircle, Smile, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { useRevealPlanLimit } from "../lib/plan-limit";
import { refreshWorkspaceSnapshot } from "../lib/refresh-workspace";
import { useOperation } from "../lib/workspace";
import { CompletionNotificationSetting } from "./CompletionNotificationSetting";
import { ConfirmAction } from "./ConfirmAction";
import { Avatar, Button, Field, Modal } from "./common";
import { ProjectInvitation } from "./ProjectInvitation";
import { SafetyMenu } from "./SafetyMenu";
export default function ProjectDialog({
  snapshot,
  project,
  onClose,
  onSaved,
  disabled,
}: {
  snapshot: Snapshot;
  project?: Project;
  onClose: () => void;
  onSaved: (id?: string) => Promise<void>;
  disabled: boolean;
}) {
  const [name, setName] = useState(project?.name ?? ""),
    [description, setDescription] = useState(project?.description ?? ""),
    [color, setColor] = useState(project?.color ?? PROJECT_COLORS[0]);
  const [emoji, setEmoji] = useState<Project["emoji"]>(project?.emoji ?? null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const emojiPickerId = useId();
  const emojiTrigger = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [errorRef, reveal] = useRevealPlanLimit<HTMLParagraphElement>();
  const operation = useOperation();
  const queryClient = useQueryClient();
  const lock = useRef(false);
  const canManage = !project || isProjectHost(project, snapshot.user.id);
  const editDisabled = disabled || busy || !canManage;
  const [action, setAction] = useState<{
    kind: "delete" | "leave" | "remove" | "transfer";
    userId?: string;
    name?: string;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [friendReloadNeeded, setFriendReloadNeeded] = useState(false);
  function chooseEmoji(value: Project["emoji"]) {
    setEmoji(value);
    setEmojiOpen(false);
    emojiTrigger.current?.focus();
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!snapshot.workspace || editDisabled || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const data = { name, description, color, emoji };
      if (project)
        await api.projects.update({
          ...data,
          id: project.id,
          operationId: operation(data),
        });
      else {
        const result = await api.projects.create({
          ...data,
          workspaceId: snapshot.workspace.id,
          operationId: operation(data),
        });
        await onSaved(result.id);
        onClose();
        return;
      }
      toast.success("プロジェクトを保存しました");
      await onSaved();
    } catch (err) {
      setError(errorMessage(err));
      reveal(err);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const friendAdded = snapshot.friendUserIds ?? [];
  async function refreshMemberFriend() {
    await refreshWorkspaceSnapshot(queryClient, snapshot.user.id);
    await Promise.all([
      queryClient.invalidateQueries(
        { queryKey: ["friends", snapshot.user.id] },
        { throwOnError: true, cancelRefetch: false },
      ),
      queryClient.invalidateQueries(
        { queryKey: ["friend-candidates", snapshot.user.id] },
        { throwOnError: true, cancelRefetch: false },
      ),
    ]);
    setFriendReloadNeeded(false);
  }
  async function retryMemberFriend() {
    if (busy || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await refreshMemberFriend();
    } catch (cause) {
      setError(`追加は完了しました。${errorMessage(cause)}`);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function addMemberFriend(userId: string) {
    if (!project || disabled || busy || lock.current || friendReloadNeeded)
      return;
    lock.current = true;
    setBusy(true);
    setError("");
    let saved = false;
    try {
      await api.friends.add({
        projectId: project.id,
        userId,
        operationId: crypto.randomUUID(),
      });
      saved = true;
      setFriendReloadNeeded(true);
      await refreshMemberFriend();
      toast.success("ともだちリストに追加しました");
    } catch (cause) {
      setError(`${saved ? "追加は完了しました。" : ""}${errorMessage(cause)}`);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function runAction() {
    if (!project || !action || disabled || lock.current) return;
    if (action.kind !== "leave" && !canManage) return;
    lock.current = true;
    setBusy(true);
    setActionError(null);
    try {
      const fields = {
        kind: action.kind,
        projectId: project.id,
        userId: action.userId,
      };
      const operationId = operation(fields);
      if (action.kind === "delete")
        await api.projects.delete({ id: project.id, operationId });
      else if (action.kind === "leave")
        await api.projects.leave({ projectId: project.id, operationId });
      else if (action.userId && action.kind === "transfer")
        await api.projects.transferHost({
          projectId: project.id,
          userId: action.userId,
          operationId,
        });
      else if (action.userId)
        await api.projects.removeMember({
          projectId: project.id,
          userId: action.userId,
          operationId,
        });
      else return;
      operation.reset();
      const completed = action.kind;
      setAction(null);
      toast.success(
        completed === "delete"
          ? "プロジェクトを削除しました"
          : completed === "leave"
            ? "プロジェクトから退出しました"
            : completed === "transfer"
              ? "ホストを譲りました"
              : "メンバーを追放しました",
      );
      await onSaved();
      if (completed === "delete" || completed === "leave") onClose();
    } catch (err) {
      setActionError(errorMessage(err));
      setError(errorMessage(err));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <Modal
        title={project ? "プロジェクトの設定" : "新しいプロジェクト"}
        onClose={onClose}
      >
        <div className="modal-body">
          <form onSubmit={save} className="stack-form">
            <Field label="プロジェクト名">
              <div className="project-name-input">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例：Webサイトのリニューアル"
                  required
                  maxLength={60}
                  disabled={editDisabled}
                />
                <button
                  ref={emojiTrigger}
                  type="button"
                  className="project-emoji-trigger"
                  aria-label="プロジェクトの絵文字を選択"
                  aria-expanded={emojiOpen}
                  aria-controls={emojiPickerId}
                  disabled={editDisabled}
                  onClick={() => setEmojiOpen((open) => !open)}
                  onKeyDown={(event) => {
                    if (emojiOpen && event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      setEmojiOpen(false);
                    }
                  }}
                >
                  {emoji ?? <Smile size={24} aria-hidden="true" />}
                </button>
              </div>
            </Field>
            {emojiOpen && (
              <fieldset
                id={emojiPickerId}
                className="emoji-picker"
                disabled={editDisabled}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setEmojiOpen(false);
                    emojiTrigger.current?.focus();
                  }
                }}
              >
                <legend>プロジェクトの絵文字</legend>
                <div className="emoji-options">
                  <button
                    type="button"
                    aria-label="絵文字なし"
                    aria-pressed={!emoji}
                    onClick={() => chooseEmoji(null)}
                  >
                    −
                  </button>
                  {PROJECT_EMOJIS.map((item) => (
                    <button
                      type="button"
                      key={item}
                      aria-label={`絵文字 ${item}`}
                      aria-pressed={emoji === item}
                      onClick={() => chooseEmoji(item)}
                    >
                      {item}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            <Field label="説明">
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="このプロジェクトで目指すこと"
                rows={2}
                maxLength={500}
                disabled={editDisabled}
              />
            </Field>
            <div className="field">
              <span>プロジェクトカラー</span>
              <div className="color-options">
                {PROJECT_COLORS.map((c) => (
                  <button
                    type="button"
                    key={c}
                    className="color-option"
                    style={{ backgroundColor: c }}
                    aria-label={`カラー ${c}`}
                    aria-pressed={color === c}
                    onClick={() => setColor(c)}
                    disabled={editDisabled}
                  >
                    {color === c && <Check size={17} />}
                  </button>
                ))}
              </div>
            </div>
            {canManage && (
              <Button
                className="primary-button"
                type="submit"
                disabled={busy || disabled}
              >
                {busy && <LoaderCircle size={14} className="spin" />}
                {project ? "設定を保存" : "プロジェクトを作成"}
              </Button>
            )}
          </form>
          {project && (
            <CompletionNotificationSetting
              snapshot={snapshot}
              target={{ projectId: project.id }}
              disabled={disabled || busy}
              onSaved={onSaved}
            />
          )}
          {project && (
            <section className="member-settings">
              <h3>プロジェクトのメンバー</h3>
              <p className="muted small">
                参加者だけがタスクとチャットを閲覧できます。
              </p>
              {snapshot.people
                .filter((p) => p.projectId === project.id)
                .map((p) => (
                  <div className="member-row" key={p.id}>
                    <Avatar person={p} />
                    <div>
                      <strong>{p.name}</strong>
                      <small>{p.email}</small>
                    </div>
                    <span className="muted small">
                      {p.id === project.hostId ||
                      (project.hostId === undefined && p.role === "admin")
                        ? "ホスト"
                        : "メンバー"}
                    </span>
                    {p.id !== snapshot.user.id &&
                      !snapshot.blockedUserIds?.includes(p.id) && (
                        <Button
                          variant="ghost"
                          disabled={
                            disabled ||
                            busy ||
                            friendReloadNeeded ||
                            friendAdded.includes(p.id)
                          }
                          aria-label={`${p.name}をともだちリストに追加`}
                          onClick={() => void addMemberFriend(p.id)}
                        >
                          {friendAdded.includes(p.id)
                            ? "追加済み"
                            : "ともだちリストに追加"}
                        </Button>
                      )}
                    {canManage && p.id !== snapshot.user.id && (
                      <Button
                        variant="ghost"
                        disabled={busy || disabled}
                        aria-label={`${p.name}にホストを譲る`}
                        onClick={() => {
                          setActionError(null);
                          setAction({
                            kind: "transfer",
                            userId: p.id,
                            name: p.name,
                          });
                        }}
                      >
                        ホストを譲る
                      </Button>
                    )}
                    {canManage &&
                      p.id !== snapshot.user.id &&
                      p.id !== project.hostId && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`${p.name}をプロジェクトから追放`}
                          onClick={() => {
                            setActionError(null);
                            setAction({
                              kind: "remove",
                              userId: p.id,
                              name: p.name,
                            });
                          }}
                          disabled={busy || disabled}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    {p.id !== snapshot.user.id && (
                      <SafetyMenu
                        snapshot={snapshot}
                        targetUserId={p.id}
                        targetName={p.name}
                        disabled={disabled}
                        triggerLabel={`${p.name}の通報・ブロック`}
                      />
                    )}
                  </div>
                ))}
              {canManage && (
                <ProjectInvitation
                  projectId={project.id}
                  userId={snapshot.user.id}
                  syncRevision={snapshot.serverTime}
                  disabled={editDisabled}
                />
              )}
            </section>
          )}
          {project && (
            <section className="member-settings">
              <h3>
                {canManage ? "プロジェクトの削除" : "プロジェクトから退出"}
              </h3>
              <p className="form-hint">
                {canManage
                  ? "タスク・チャット・添付・定期タスク設定をチーム全員の共有データから削除します。個人メモは残ります。"
                  : "退出すると、このプロジェクトのタスクやチャットを見られなくなります。担当していたタスクは未割り当てになります。"}
              </p>
              <Button
                variant={canManage ? "destructive" : "outline"}
                disabled={disabled || busy}
                onClick={() => {
                  setActionError(null);
                  setAction({ kind: canManage ? "delete" : "leave" });
                }}
              >
                {canManage ? "プロジェクトを削除" : "プロジェクトから退出"}
              </Button>
            </section>
          )}
          {error && (
            <p ref={errorRef} className="form-error" role="alert">
              {error}
            </p>
          )}
          {friendReloadNeeded && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void retryMemberFriend()}
            >
              {busy ? "読み込み中…" : "再読み込み"}
            </Button>
          )}
        </div>
      </Modal>
      {project && action && (
        <ConfirmAction
          title={
            action.kind === "delete"
              ? "プロジェクトを削除"
              : action.kind === "leave"
                ? "プロジェクトから退出"
                : action.kind === "transfer"
                  ? "ホストを譲る"
                  : "メンバーを追放"
          }
          confirmText={
            action.kind === "delete"
              ? "プロジェクトを削除する"
              : action.kind === "leave"
                ? "退出する"
                : action.kind === "transfer"
                  ? "譲る"
                  : "追放する"
          }
          busy={busy}
          disabled={disabled}
          error={actionError}
          onClose={() => setAction(null)}
          onConfirm={() => void runAction()}
        >
          <p>
            {action.kind === "transfer"
              ? `「${action.name}」にホストを譲りますか？`
              : action.kind === "remove"
                ? `「${action.name}」を「${project.name}」から追放しますか？`
                : `「${project.name}」${action.kind === "delete" ? "を削除しますか？" : "から退出しますか？"}`}
          </p>
          <p className="form-hint">
            {action.kind === "delete"
              ? "タスク・チャット・添付・定期タスク設定が、チーム全員の共有データから削除されます。個人メモは残ります。この操作は取り消せません。"
              : action.kind === "transfer"
                ? "譲ったあとは、プロジェクトの設定の変更・削除・メンバーの追放は新しいホストだけが行えます。元に戻すには、新しいホストから譲り返してもらう必要があります。"
                : "このプロジェクトへのアクセスを失います。担当タスクは未割り当てになり、このメンバーが作成した定期タスクの自動追加を停止します。再参加にはホストからの新しい招待が必要です。"}
          </p>
        </ConfirmAction>
      )}
    </>
  );
}
