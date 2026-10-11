import {
  PROJECT_COLORS,
  PROJECT_EMOJIS,
  type Project,
  type Snapshot,
} from "@taskroom/shared";
import { Check, Copy, Link2, LoaderCircle, Smile, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { useOperation } from "../lib/workspace";
import { Avatar, Button, Field, Modal } from "./common";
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
  const [email, setEmail] = useState(""),
    [link, setLink] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const operation = useOperation();
  function chooseEmoji(value: Project["emoji"]) {
    setEmoji(value);
    setEmojiOpen(false);
    emojiTrigger.current?.focus();
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!snapshot.workspace) return;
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
    } finally {
      setBusy(false);
    }
  }
  async function invite(e: React.FormEvent) {
    e.preventDefault();
    if (!project) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.invitations.create({
        projectId: project.id,
        email,
        operationId: crypto.randomUUID(),
      });
      setLink(result.url);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function remove(userId: string) {
    if (
      !project ||
      !window.confirm("このメンバーのプロジェクトへのアクセスを削除しますか？")
    )
      return;
    setBusy(true);
    try {
      await api.projects.removeMember({
        projectId: project.id,
        userId,
        operationId: crypto.randomUUID(),
      });
      await onSaved();
      toast.success("メンバーを削除しました");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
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
                disabled={disabled}
              />
              <button
                ref={emojiTrigger}
                type="button"
                className="project-emoji-trigger"
                aria-label="プロジェクトの絵文字を選択"
                aria-expanded={emojiOpen}
                aria-controls={emojiPickerId}
                disabled={disabled || busy}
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
              disabled={disabled || busy}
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
              disabled={disabled}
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
                  disabled={disabled}
                >
                  {color === c && <Check size={17} />}
                </button>
              ))}
            </div>
          </div>
          <Button
            className="primary-button"
            type="submit"
            disabled={busy || disabled}
          >
            {busy && <LoaderCircle size={14} className="spin" />}
            {project ? "設定を保存" : "プロジェクトを作成"}
          </Button>
        </form>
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
                    {p.role === "admin" ? "管理者" : "メンバー"}
                  </span>
                  {p.id !== snapshot.user.id && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`${p.name}をプロジェクトから削除`}
                      onClick={() => void remove(p.id)}
                      disabled={busy || disabled}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              ))}
            <form onSubmit={invite} className="invite-form">
              <Field label="Googleアカウントのメールアドレス">
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setLink("");
                  }}
                  placeholder="member@example.com"
                  disabled={disabled}
                />
              </Field>
              <Button
                type="submit"
                variant="outline"
                disabled={busy || disabled}
              >
                <Link2 size={14} />
                招待リンクを作成
              </Button>
            </form>
            {link && (
              <div className="invite-result">
                <p>このメールアドレス専用のリンクです。有効期限は7日間です。</p>
                <div>
                  <input aria-label="招待リンク" value={link} readOnly />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="招待リンクをコピー"
                    onClick={() =>
                      void navigator.clipboard.writeText(link).then(
                        () => toast.success("リンクをコピーしました"),
                        () =>
                          toast.error(
                            "コピーできませんでした。リンクを選択してコピーしてください。",
                          ),
                      )
                    }
                  >
                    <Copy size={16} />
                  </button>
                </div>
              </div>
            )}
          </section>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
