import type { Project, Snapshot } from "@taskroom/shared";
import {
  insertMention,
  type MentionAnchor,
  mentionCandidates,
  mentionDeletionFromChange,
  mentionedIds,
  mentionQuery,
  mentionSegments,
  mentionToken,
  removeMentionBackward,
  type SelectedMention,
} from "@taskroom/shared";
import { AtSign, Send } from "lucide-react";
import {
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { api, errorMessage } from "../lib/api";
import { Avatar, Button, type Uploaded, UploadField } from "./common";

export type ChatDraft = {
  body: string;
  files: Uploaded[];
  mentions: SelectedMention[];
  committedMention: MentionAnchor | null;
  operation: { value: string; id: string } | null;
};
export const emptyChatDraft: ChatDraft = {
  body: "",
  files: [],
  mentions: [],
  committedMention: null,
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
    [activeId, setActiveId] = useState<string | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const draftHighlight = useRef<HTMLDivElement>(null);
  const composerGroup = useRef<HTMLFieldSetElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);
  const pendingCursor = useRef<number | null>(null);
  useLayoutEffect(() => {
    const mention = draft.committedMention;
    if (
      mention &&
      draft.body.slice(mention.start, mention.start + mention.text.length) !==
        mention.text
    )
      onDraft({ committedMention: null });
    if (
      pendingCursor.current === null ||
      !composer.current ||
      selection.start !== selection.end
    )
      return;
    const cursor = Math.min(pendingCursor.current, draft.body.length);
    pendingCursor.current = null;
    composer.current.focus();
    composer.current.setSelectionRange(cursor, cursor);
  }, [
    draft.body,
    draft.committedMention,
    selection.start,
    selection.end,
    onDraft,
  ]);
  const people = snapshot.people.filter((p) => p.projectId === project.id);
  const selectedTokens = new Set(
    draft.mentions
      .filter((mention) => people.some((person) => person.id === mention.id))
      .map((mention) => mention.token),
  );
  const draftSegments = mentionSegments(
    draft.body,
    [],
    draft.mentions.map((mention) => mention.token),
  );
  function syncDraftScroll() {
    if (draftHighlight.current && composer.current) {
      draftHighlight.current.scrollTop = composer.current.scrollTop;
      draftHighlight.current.scrollLeft = composer.current.scrollLeft;
    }
  }
  useLayoutEffect(syncDraftScroll, [draft.body]);
  const id = rootId ? `thread-composer-${rootId}` : "chat-composer";
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const query = mentionQuery(
    draft.body,
    selection.start,
    selection.end,
    draft.committedMention,
  );
  const candidates = mentionCandidates(
    people,
    showMentions ? "" : (query?.query ?? ""),
  );
  const menuOpen =
    !disabled && !busy && !dismissed && (showMentions || Boolean(query));
  useEffect(() => {
    const group = composerGroup.current;
    if (!menuOpen || !group) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !group.contains(event.target)) {
        setDismissed(true);
        setShowMentions(false);
      }
    };
    const document = group.ownerDocument;
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [menuOpen]);
  const activeIndex = Math.max(
    0,
    candidates.findIndex((person) => person.id === activeId),
  );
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
    composing.current = false;
    pendingCursor.current = next.cursor;
    onDraft({
      body: next.body,
      committedMention: next.mention,
      mentions: [
        ...draft.mentions.filter((m) => m.token !== token),
        { id: person.id, token },
      ],
    });
    setShowMentions(false);
    setDismissed(true);
    setSelection({ start: next.cursor, end: next.cursor });
  }
  function pickerKey(e: KeyboardEvent<HTMLFieldSetElement>) {
    if (
      !menuOpen ||
      e.defaultPrevented ||
      composing.current ||
      e.nativeEvent.isComposing ||
      e.keyCode === 229
    )
      return;
    if (e.key === "Escape") {
      e.preventDefault();
      setDismissed(true);
      setShowMentions(false);
      composer.current?.focus();
      return;
    }
    const fromPicker =
      e.target instanceof Element &&
      Boolean(e.target.closest(".chat-mention-suggestions"));
    if (!candidates.length || (e.target !== composer.current && !fromPicker))
      return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next =
        (activeIndex + (e.key === "ArrowDown" ? 1 : -1) + candidates.length) %
        candidates.length;
      setActiveId(candidates[next].id);
      if (fromPicker) {
        const options =
          composerGroup.current?.querySelectorAll<HTMLButtonElement>(
            ".chat-mention-suggestions [role='option']",
          );
        options?.[next]?.focus();
      }
    } else if (
      ((e.key === "Tab" && !e.shiftKey) ||
        (e.key === "Enter" && !e.shiftKey && !e.repeat)) &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      e.preventDefault();
      selectPerson(candidates[activeIndex]);
    }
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
    <fieldset
      ref={composerGroup}
      className="composer"
      aria-label={rootId ? "スレッド返信の入力" : "チャットの入力"}
      onKeyDown={pickerKey}
      onBlur={(e) => {
        // Some browsers report no next target while activating a suggestion.
        // Pointer interaction outside is handled separately above.
        if (!e.relatedTarget || e.currentTarget.contains(e.relatedTarget))
          return;
        setDismissed(true);
        setShowMentions(false);
      }}
    >
      <label className="sr-only" htmlFor={id}>
        {rootId ? "スレッドへの返信" : "メッセージ"}
      </label>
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
                onFocus={() => setActiveId(person.id)}
                onMouseDown={(e) => {
                  if (e.button === 0) {
                    e.preventDefault();
                    selectPerson(person);
                  }
                }}
                onPointerDown={(e) => {
                  if (e.pointerType === "mouse" && e.button === 0) {
                    e.preventDefault();
                    selectPerson(person);
                  }
                }}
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
      <div className="chat-input-wrap">
        <div
          ref={draftHighlight}
          className="chat-draft-highlight"
          aria-hidden="true"
        >
          {draftSegments.map((segment) =>
            selectedTokens.has(segment.text) ? (
              <span key={segment.start} className="draft-mention">
                {segment.text}
              </span>
            ) : (
              segment.text
            ),
          )}
          {"\n"}
        </div>
        <textarea
          ref={composer}
          id={id}
          value={draft.body}
          onScroll={syncDraftScroll}
          onChange={(e) => {
            const event = e.nativeEvent as InputEvent;
            const removed =
              !composing.current &&
              !event.isComposing &&
              event.inputType === "deleteContentBackward"
                ? mentionDeletionFromChange(
                    draft.body,
                    e.target.value,
                    draft.mentions,
                    {
                      start: e.target.selectionStart,
                      end:
                        e.target.selectionStart +
                        draft.body.length -
                        e.target.value.length,
                    },
                  )
                : null;
            if (removed) {
              pendingCursor.current = removed.cursor;
              onDraft({
                body: removed.body,
                mentions: removed.mentions,
                committedMention: null,
              });
            } else onDraft({ body: e.target.value });
            setSelection({
              start: removed?.cursor ?? e.target.selectionStart,
              end: removed?.cursor ?? e.target.selectionEnd,
            });
            setDismissed(Boolean(removed));
            setShowMentions(false);
            setActiveId(null);
          }}
          onSelect={(e) => {
            if (e.currentTarget.ownerDocument.activeElement !== e.currentTarget)
              return;
            setSelection({
              start: e.currentTarget.selectionStart,
              end: e.currentTarget.selectionEnd,
            });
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
              e.key === "Backspace" &&
              !e.metaKey &&
              !e.ctrlKey &&
              !e.altKey
            ) {
              const removed = removeMentionBackward(
                draft.body,
                draft.mentions,
                e.currentTarget.selectionStart,
                e.currentTarget.selectionEnd,
              );
              if (removed) {
                e.preventDefault();
                pendingCursor.current = removed.cursor;
                onDraft({
                  body: removed.body,
                  mentions: removed.mentions,
                  committedMention: null,
                });
                setSelection({ start: removed.cursor, end: removed.cursor });
                setDismissed(true);
                setShowMentions(false);
                setActiveId(null);
                return;
              }
            }
            if (
              e.key === "Enter" &&
              (isMac ? e.metaKey : e.ctrlKey) &&
              !e.shiftKey &&
              !e.altKey &&
              !e.repeat
            ) {
              e.preventDefault();
              void send();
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
      {!rootId && (
        <p className="form-hint composer-retention">
          添付は投稿から7日間保存します。タスクに登録した添付はタスク側でも保存します。
        </p>
      )}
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
              setActiveId(null);
            }}
            disabled={disabled || busy}
          >
            <AtSign size={17} />
          </button>
        </div>
        <span className="composer-hint" id={`${id}-hint`}>
          {menuOpen
            ? "↑↓で候補を選択 · Enterで確定"
            : `${isMac ? "⌘ + Enter" : "Ctrl + Enter"}で送信 · Enterで改行`}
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
    </fieldset>
  );
}
