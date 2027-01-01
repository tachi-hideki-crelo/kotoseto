# 絵文字を増やす（カテゴリの段階 1） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** プロジェクトの絵文字を 300 種類以上から、分類・検索・最近使ったもので選べるようにする。

**Architecture:** 絵文字の一覧と検索は `packages/shared/src/emojis.ts` にまとめ、サーバーの検証・Web・アプリが同じものを使う。選ぶ部品は Web とアプリに 1 つずつ作り、段階 3・4 のカテゴリでも使い回す。「最近使ったもの」は端末だけに残す。DB と API の形は変えない。

**Tech Stack:** TypeScript、Zod、React、Expo SDK 58、Vitest、Playwright

**Spec:** `docs/superpowers/specs/2027-01-01-task-categories-design.md` の「絵文字を選ぶ」と段階 1

## Global Constraints

- 300 種類以上。今の 24 種類はすべて残す。
- Emoji 3.0（Unicode 9）まで。肌の色の違い・国旗・つなげて作る絵文字（ZWJ）・数字の枠は入れない。Unicode の `emoji-test.txt` の fully-qualified の形で書く。
- 検索は、ひらがな・カタカナ・漢字のどれでも当たる（「かいもの」「買い物」で 🛒）。
- 「最近使ったもの」は端末だけに残し、サーバーへ送らない。
- サーバーは、一覧にあるものだけを受け付ける。
- 依存を足さない。

## Review Focus

- 検索欄で Enter を押した → プロジェクトの保存は始まらない（Task 2 の E2E）。
- 日本語の変換の途中で Escape を押した → 変換だけが取り消され、選択欄は閉じない（Task 2。`isComposing` を見る）。
- 端末に残した「最近使ったもの」が壊れている・一覧に無い文字を含む → 無視して開ける（Task 1 の単体）。
- 保存先が使えない（プライベートウィンドウなど） → 選ぶことはできる（Task 1・2）。
- 当たりの無い検索 → 「見つかりませんでした」と出て、消すと元に戻る（Task 2 の E2E）。

### Task 1: 絵文字の一覧・検索・最近使ったもの

**Files:** Create `packages/shared/src/emojis.ts`; Modify `packages/shared/src/index.ts`; Test `tests/emojis.test.ts`

**Interfaces:** Produces
- `STARTER_EMOJIS: readonly string[]`（今の 24）、`EMOJI_GROUPS: readonly { id: string; label: string; emojis: readonly string[] }[]`（8 つ）、`EMOJIS: readonly string[]`（重複なし）
- `emojiSchema = z.enum(EMOJIS)`、`projectEmojiSchema = emojiSchema.nullable()`
- `emojiName(emoji: string): string`、`searchEmojis(query: string): string[]`
- `RECENT_EMOJI_LIMIT = 16`、`parseRecentEmojis(stored: string | null): string[]`、`addRecentEmoji(recent: readonly string[], emoji: string): string[]`

- [ ] 失敗するテストを書く: 300 以上・重複なし・24 種類を含む・全部に名前がある／ZWJ・肌の色・国旗・Unicode 10 以降の文字が無い／`length <= 16`（DB の CHECK）／`searchEmojis("かいもの")`・`"買い物"`・`"カイモノ"` に 🛒／空白だけの検索は空／空白で区切ると両方に当たるものだけ／壊れた JSON・配列でない値・一覧に無い文字は落とす／先頭に足して 16 個まで、重複しない。
- [ ] 実装し、`bunx vitest run tests/emojis.test.ts tests/calendar-task-actions.test.ts` が通る。
- [ ] コミット。

### Task 2: Web の選択欄

**Files:** Create `apps/web/src/components/EmojiPicker.tsx`, `apps/web/src/lib/recent-emojis.ts`; Modify `apps/web/src/components/ProjectDialog.tsx`, `apps/web/src/index.css`; Test `e2e/emoji-picker.spec.ts`（今の `e2e/calendar-task-actions.spec.ts` も変えずに通す）

**Interfaces:** Produces `EmojiPicker({ id, legend, value, allowNone, disabled, onChoose, onClose })`

- [ ] 最初は「よく使う」。最近使ったものと、今の 24 種類（最近と重ならないもの）を出す。分類のボタンは `aria-pressed`。検索中は分類をまたいで結果だけを出す。
- [ ] E2E: 検索して選び保存する／Enter で保存されない／当たりなしの文言／次に開くと「最近使ったもの」に出る／360px で横にはみ出さず、ボタンは 44px 以上。
- [ ] コミット。

### Task 3: アプリの選択画面

**Files:** Create `apps/native/src/components/EmojiPicker.tsx`, `apps/native/src/lib/recent-emojis.ts`; Modify `apps/native/src/app/project/[id].tsx`; Test `tests/native-recent-emojis.test.ts`

**Interfaces:** Produces `EmojiPicker({ value, allowNone, disabled, onChoose })`（`ModalSheet` の中に置く）

- [ ] Web と同じ並び・文言。検索でシートの高さが変わらないよう、一覧の高さを決める。`keyboardShouldPersistTaps="handled"` で、キーボードを出したまま選べる。
- [ ] 保存先のテスト: 覚えて読み直せる／壊れた値と、例外を投げる保存先でも動く。
- [ ] `bun run check-types`・`bun run build:native`。コミット。

### Task 4: 文書と全体の検証

- [ ] 使い方のページと `docs/OPERATIONS.md` の絵文字の説明を合わせる。`AGENTS.md` の検証を全部通す。
- [ ] `pr-flow review` の指摘に対応してから push し、PR を作る。
