import { useQueryClient } from "@tanstack/react-query";
import {
  categoryFieldsSchema,
  newCategoryLook,
  type TaskCategory,
} from "@taskroom/shared";
import { LoaderCircle } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { rememberCategory } from "../lib/remember-category";
import { useFocusAfter } from "../lib/use-focus-after";
import { useOperation } from "../lib/workspace";
import { Button, ColorOptions } from "./common";
import EmojiPicker from "./EmojiPicker";

/**
 * Makes a category of the project, or changes `category`. Not a <form>: it is
 * also used inside the one of a task.
 */
export default function CategoryForm({
  projectId,
  userId,
  category,
  siblings,
  submitLabel,
  disabled,
  onSaved,
  onFailed,
  onCancel,
  onState,
}: {
  projectId: string;
  userId: string;
  category?: TaskCategory;
  // The project's other categories.
  siblings: TaskCategory[];
  submitLabel: string;
  disabled: boolean;
  onSaved: (category: TaskCategory) => void;
  // After a refusal: the list may have changed elsewhere.
  onFailed: () => void;
  onCancel: () => void;
  // Whether there is a typed name to lose, or a request under way.
  onState?: (state: CategoryFormState) => void;
}) {
  // The one the fields started from: a change made elsewhere since is refused
  // as a conflict instead of being overwritten.
  const [version] = useState(category?.version);
  const [look] = useState(() => category ?? newCategoryLook(siblings));
  const [name, setName] = useState(category?.name ?? "");
  const [emoji, setEmoji] = useState(look.emoji);
  const [color, setColor] = useState<string>(look.color);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pickerId = useId();
  const nameId = useId();
  const errorId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const operation = useOperation();
  const focusAfter = useFocusAfter();
  const client = useQueryClient();
  // Gone while saving: other content took the place of the form around it,
  // which the answer must not change any more.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  function finish(saved: TaskCategory) {
    rememberCategory(client, saved);
    if (gone.current) return;
    onState?.("empty");
    onSaved(saved);
  }
  const sameEmoji = siblings.find((other) => other.emoji === emoji);
  function closePicker() {
    setPicking(false);
    trigger.current?.focus();
  }
  async function save() {
    if (disabled || lock.current) return;
    const parsed = categoryFieldsSchema.safeParse({ name, emoji, color });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "入力を確認してください");
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    onState?.("saving");
    try {
      const fields = parsed.data;
      if (category && version !== undefined) {
        const input = { ...fields, id: category.id, version };
        const saved = await api.categories.update({
          ...input,
          operationId: operation(input),
        });
        finish({ ...category, ...fields, version: saved.version });
      } else {
        const input = { ...fields, projectId };
        const { id } = await api.categories.create({
          ...input,
          operationId: operation(input),
        });
        finish({
          ...fields,
          id,
          projectId,
          position: Math.max(-1, ...siblings.map((c) => c.position)) + 1,
          version: 1,
        });
      }
    } catch (cause) {
      if (gone.current) return;
      setError(errorMessage(cause));
      onState?.("typed");
      onFailed();
      // Saving disabled the form, which took the focus from it.
      focusAfter(() => nameInput.current);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    // Never the dialog's Escape: that would close the whole form around this.
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!busy) onCancel();
  }
  return (
    <fieldset
      className="category-form"
      disabled={disabled || busy}
      onKeyDown={onKeyDown}
    >
      <legend>{category ? "カテゴリを編集" : "新しいカテゴリ"}</legend>
      <div className="project-name-input">
        <button
          ref={trigger}
          type="button"
          className="project-emoji-trigger"
          aria-label={`カテゴリの絵文字を選択（今は ${emoji}）`}
          aria-expanded={picking}
          aria-controls={pickerId}
          onClick={() => setPicking((open) => !open)}
        >
          {emoji}
        </button>
        <label className="sr-only" htmlFor={nameId}>
          カテゴリの名前
        </label>
        <input
          ref={nameInput}
          id={nameId}
          // Opened by a button for typing a name right away.
          // biome-ignore lint/a11y/noAutofocus: the button that opened it is gone
          autoFocus
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            onState?.(event.target.value.trim() ? "typed" : "empty");
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void save();
          }}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          placeholder="例：デザイン"
          maxLength={40}
          autoComplete="off"
        />
      </div>
      {picking && (
        <EmojiPicker
          id={pickerId}
          legend="カテゴリの絵文字"
          userId={userId}
          value={emoji}
          disabled={disabled || busy}
          onChoose={(value) => {
            if (value) setEmoji(value);
            closePicker();
          }}
          onClose={closePicker}
        />
      )}
      {sameEmoji && (
        <p className="form-hint" role="status">
          {emoji} は「{sameEmoji.name}
          」で使用中です。違う絵文字にすると、見分けやすくなります。
        </p>
      )}
      <ColorOptions value={color} onChange={setColor} />
      {error && (
        <p id={errorId} className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <Button type="button" variant="outline" onClick={onCancel}>
          やめる
        </Button>
        <Button type="button" onClick={() => void save()}>
          {busy && <LoaderCircle size={14} className="spin" />}
          {submitLabel}
        </Button>
      </div>
    </fieldset>
  );
}
export type CategoryFormState = "empty" | "typed" | "saving";
// For a form saved around one that is still "typed".
export const UNFINISHED_CATEGORY_MESSAGE =
  "作りかけのカテゴリがあります。カテゴリを作るか、「やめる」を押してから保存してください";
