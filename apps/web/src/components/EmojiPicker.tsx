import {
  EMOJI_GROUPS,
  emojiName,
  STARTER_EMOJIS,
  searchEmojis,
} from "@taskroom/shared";
import { type KeyboardEvent, useState } from "react";
import { recentEmojis, rememberEmoji } from "../lib/recent-emojis";

const STARTER = "starter";

/** Picks one emoji by group, by words, or from the ones picked last. */
export default function EmojiPicker({
  id,
  legend,
  userId,
  value,
  allowNone = false,
  disabled,
  onChoose,
  onClose,
}: {
  id: string;
  legend: string;
  userId: string;
  value: string | null;
  // Offers "no emoji", given to onChoose as null.
  allowNone?: boolean;
  disabled: boolean;
  onChoose: (emoji: string | null) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState(STARTER);
  const [recent] = useState(() => recentEmojis(userId));
  const searching = Boolean(query.trim());
  const found = searching ? searchEmojis(query) : [];

  function choose(emoji: string) {
    rememberEmoji(userId, emoji);
    onChoose(emoji);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    // Never the dialog's Escape: that would close the whole form.
    event.stopPropagation();
    // While the Japanese input method converts, Escape only cancels that.
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    onClose();
  }
  const options = (emojis: readonly string[], label: string, none = false) => (
    <div className="emoji-options">
      {none && (
        <button
          type="button"
          aria-label="絵文字なし"
          aria-pressed={!value}
          onClick={() => onChoose(null)}
        >
          −
        </button>
      )}
      {emojis.map((emoji) => (
        <button
          type="button"
          key={`${label}-${emoji}`}
          title={emojiName(emoji)}
          aria-label={`絵文字 ${emoji}`}
          aria-pressed={value === emoji}
          onClick={() => choose(emoji)}
        >
          {emoji}
        </button>
      ))}
    </div>
  );
  return (
    <fieldset
      id={id}
      className="emoji-picker"
      disabled={disabled}
      onKeyDown={onKeyDown}
    >
      <legend>{legend}</legend>
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          // The picker sits in a form, which Enter would save.
          if (event.key === "Enter" && !event.nativeEvent.isComposing)
            event.preventDefault();
        }}
        aria-label="絵文字を検索"
        placeholder="絵文字を検索（例：かいもの）"
        maxLength={40}
        autoComplete="off"
      />
      {/* Stays during a search, so that nothing below it moves. */}
      <div className="emoji-groups">
        {[{ id: STARTER, label: "よく使う" }, ...EMOJI_GROUPS].map((item) => (
          <button
            type="button"
            key={item.id}
            aria-pressed={!searching && group === item.id}
            onClick={() => {
              setQuery("");
              setGroup(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      {/* A new list starts at its top. */}
      <div className="emoji-scroll" key={searching ? `found ${query}` : group}>
        {searching ? (
          <>
            <p className="emoji-result" role="status">
              {found.length
                ? `${found.length}件`
                : "見つかりませんでした。別の言葉で探してください。"}
            </p>
            {options(found, "found")}
          </>
        ) : group === STARTER ? (
          <>
            {recent.length > 0 && (
              <>
                <p className="emoji-result">最近使ったもの</p>
                {options(recent, "recent", allowNone)}
                <p className="emoji-result">おすすめ</p>
              </>
            )}
            {options(
              STARTER_EMOJIS.filter((emoji) => !recent.includes(emoji)),
              STARTER,
              allowNone && !recent.length,
            )}
          </>
        ) : (
          options(
            EMOJI_GROUPS.find((item) => item.id === group)?.emojis ?? [],
            group,
            allowNone,
          )
        )}
      </div>
    </fieldset>
  );
}
