import type { Project, Snapshot } from "@taskroom/shared";
import { AtSign, CornerDownLeft, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { Avatar, Button, type Uploaded, UploadField } from "./common";

export type ChatDraft = {
  body: string;
  files: Uploaded[];
  mentions: string[];
  operation: { value: string; id: string } | null;
};
export const emptyChatDraft: ChatDraft = {
  body: "",
  files: [],
  mentions: [],
  operation: null,
};

export function ChatComposer({
  snapshot,
  project,
  rootId,
  disabled,
  draft,
  onDraft,
  onPosted,
  onBusy,
}: {
  snapshot: Snapshot;
  project: Project;
  rootId?: string;
  disabled: boolean;
  draft: ChatDraft;
  onDraft: (update: Partial<ChatDraft>) => void;
  onPosted: () => Promise<void>;
  onBusy?: (busy: boolean) => void;
}) {
  const [busy, setBusy] = useState(false),
    [uploading, setUploading] = useState(false),
    [error, setError] = useState(""),
    [showMentions, setShowMentions] = useState(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const people = snapshot.people.filter((p) => p.projectId === project.id);
  const id = rootId ? `thread-composer-${rootId}` : "chat-composer";
  useEffect(() => {
    onBusy?.(busy || uploading);
  }, [busy, uploading, onBusy]);
  useEffect(() => () => onBusy?.(false), [onBusy]);
  async function send() {
    if (
      busy ||
      uploading ||
      disabled ||
      (!draft.body.trim() && !draft.files.length)
    )
      return;
    setBusy(true);
    setError("");
    try {
      const data = {
        projectId: project.id,
        body: draft.body,
        attachmentIds: draft.files.map((f) => f.id),
        mentions: draft.mentions.filter((personId) => {
          const person = people.find((p) => p.id === personId);
          return person && draft.body.includes(`@${person.name}`);
        }),
        ...(rootId ? { rootMessageId: rootId } : {}),
      };
      const value = JSON.stringify(data);
      const operation =
        draft.operation?.value === value
          ? draft.operation
          : { value, id: crypto.randomUUID() };
      // Keep the retry identity with the draft when its thread is closed.
      onDraft({ operation });
      await api.messages.create({ ...data, operationId: operation.id });
      onDraft(emptyChatDraft);
      await onPosted();
      composer.current?.focus();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="composer">
      <label className="sr-only" htmlFor={id}>
        {rootId ? "スレッドへの返信" : "メッセージ"}
      </label>
      <textarea
        ref={composer}
        id={id}
        value={draft.body}
        onChange={(e) => onDraft({ body: e.target.value })}
        rows={3}
        maxLength={10000}
        placeholder={
          rootId ? "スレッドに返信する…" : `${project.name}にメッセージを送る…`
        }
        disabled={disabled || busy}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <UploadField
        projectId={project.id}
        files={draft.files}
        setFiles={(files) => onDraft({ files })}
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
            disabled={disabled || busy}
          >
            <AtSign size={17} />
          </button>
          {showMentions && (
            <div className="mention-menu">
              {people.map((person) => (
                <button
                  key={person.id}
                  type="button"
                  onClick={() => {
                    onDraft({
                      body: `${draft.body}${draft.body ? " " : ""}@${person.name} `,
                      mentions: [...new Set([...draft.mentions, person.id])],
                    });
                    setShowMentions(false);
                    composer.current?.focus();
                  }}
                >
                  <Avatar person={person} />
                  {person.name}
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
            disabled ||
            busy ||
            uploading ||
            (!draft.body.trim() && !draft.files.length)
          }
        >
          <Send size={14} />
          {busy ? "送信中…" : rootId ? "返信" : "送信"}
        </Button>
      </div>
    </div>
  );
}
