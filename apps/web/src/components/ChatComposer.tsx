import type { Project, Snapshot } from "@taskroom/shared";
import {
  insertMention,
  type MentionAnchor,
  mentionCandidates,
  mentionedIds,
  mentionQuery,
  mentionToken,
  type SelectedMention,
} from "@taskroom/shared";
import { AtSign, Send } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { Avatar, Button, type Uploaded, UploadField } from "./common";

export type ChatDraft = {
  body: string;
  files: Uploaded[];
  mentions: SelectedMention[];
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
    [showMentions, setShowMentions] = useState(false),
    [selection, setSelection] = useState({ start: 0, end: 0 }),
    [dismissed, setDismissed] = useState(false),
    [active, setActive] = useState(0);
  const composer = useRef<HTMLTextAreaElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);
  const pendingCursor = useRef<number | null>(null);
  const committedMention = useRef<MentionAnchor | null>(null);
  useLayoutEffect(() => {
    const mention = committedMention.current;
    if (
      mention &&
      draft.body.slice(mention.start, mention.start + mention.text.length) !==
        mention.text
    )
      committedMention.current = null;
    if (pendingCursor.current === null || !composer.current) return;
    const cursor = Math.min(pendingCursor.current, draft.body.length);
    pendingCursor.current = null;
    composer.current.focus();
    composer.current.setSelectionRange(cursor, cursor);
  }, [draft.body]);
  const people = snapshot.people.filter((p) => p.projectId === project.id);
  const id = rootId ? `thread-composer-${rootId}` : "chat-composer";
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const query = mentionQuery(
    draft.body,
    selection.start,
    selection.end,
    committedMention.current,
  );
  const candidates = mentionCandidates(
    people,
    showMentions ? "" : (query?.query ?? ""),
  );
  const menuOpen =
    !disabled && !busy && !dismissed && (showMentions || Boolean(query));
  const activeIndex = Math.min(active, Math.max(0, candidates.length - 1));
  const activePersonId = candidates[activeIndex]?.id;
  useEffect(() => {
    if (menuOpen && activePersonId)
      activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [menuOpen, activePersonId]);
  function selectPerson(person: (typeof people)[number]) {
    const input = composer.current;
    const range = showMentions ? selection : query;
    if (!range || !input) return;
    const token = mentionToken(person, people);
    const next = insertMention(draft.body, token, range);
    if (next.body.length > 10000) return;
    pendingCursor.current = next.cursor;
    committedMention.current = next.mention;
    onDraft({
      body: next.body,
      mentions: [
        ...draft.mentions.filter((m) => m.token !== token),
        { id: person.id, token },
      ],
    });
    setShowMentions(false);
    setDismissed(true);
    setSelection({ start: next.cursor, end: next.cursor });
  }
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
        mentions: mentionedIds(draft.body, people, draft.mentions),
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
      committedMention.current = null;
      setShowMentions(false);
      setDismissed(true);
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
      <div className="chat-input-wrap">
        {menuOpen && (
          <div
            className="mention-menu chat-mention-suggestions"
            id={`${id}-mentions`}
            role="listbox"
            aria-label="メンションの候補"
          >
            {candidates.length ? (
              candidates.map((person, index) => (
                <button
                  key={person.id}
                  id={`${id}-mention-${index}`}
                  type="button"
                  role="option"
                  ref={index === activeIndex ? activeOption : undefined}
                  aria-selected={index === activeIndex}
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => selectPerson(person)}
                >
                  <Avatar person={person} />
                  <span>
                    {person.name}
                    <small>{person.email}</small>
                  </span>
                </button>
              ))
            ) : (
              <p role="status">該当するメンバーがいません</p>
            )}
          </div>
        )}
        <textarea
          ref={composer}
          id={id}
          value={draft.body}
          onChange={(e) => {
            onDraft({ body: e.target.value });
            setSelection({
              start: e.target.selectionStart,
              end: e.target.selectionEnd,
            });
            setDismissed(false);
            setShowMentions(false);
            setActive(0);
          }}
          onSelect={(e) =>
            setSelection({
              start: e.currentTarget.selectionStart,
              end: e.currentTarget.selectionEnd,
            })
          }
          onBlur={() => {
            setDismissed(true);
            setShowMentions(false);
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          aria-controls={menuOpen ? `${id}-mentions` : undefined}
          aria-activedescendant={
            menuOpen && candidates.length
              ? `${id}-mention-${activeIndex}`
              : undefined
          }
          aria-describedby={`${id}-hint`}
          rows={3}
          maxLength={10000}
          placeholder={
            rootId
              ? "スレッドに返信する…"
              : `${project.name}にメッセージを送る…`
          }
          disabled={disabled || busy}
          onKeyDown={(e) => {
            if (
              composing.current ||
              e.nativeEvent.isComposing ||
              e.keyCode === 229
            )
              return;
            if (
              e.key === "Enter" &&
              (isMac ? e.metaKey : e.ctrlKey) &&
              !e.shiftKey &&
              !e.altKey &&
              !e.repeat
            ) {
              e.preventDefault();
              void send();
            } else if (menuOpen && e.key === "Escape") {
              e.preventDefault();
              setDismissed(true);
              setShowMentions(false);
            } else if (
              menuOpen &&
              candidates.length &&
              (e.key === "ArrowDown" || e.key === "ArrowUp")
            ) {
              e.preventDefault();
              setActive(
                (activeIndex +
                  (e.key === "ArrowDown" ? 1 : -1) +
                  candidates.length) %
                  candidates.length,
              );
            } else if (
              menuOpen &&
              candidates.length &&
              e.key === "Tab" &&
              !e.shiftKey
            ) {
              e.preventDefault();
              selectPerson(candidates[activeIndex]);
            }
          }}
        />
      </div>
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
            aria-expanded={menuOpen}
            aria-controls={`${id}-mentions`}
            onClick={() => {
              setDismissed(menuOpen);
              setShowMentions(!menuOpen);
              setActive(0);
            }}
            disabled={disabled || busy}
          >
            <AtSign size={17} />
          </button>
        </div>
        <span className="composer-hint" id={`${id}-hint`}>
          {isMac ? "⌘ + Enter" : "Ctrl + Enter"}で送信 · Enterで改行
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
