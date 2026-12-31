# ウィジェットの表示を残す（段階 1） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 24 時間を過ぎても前回の内容を 7 日まで見せ、一時的な失敗でウィジェットを消さない。

**Architecture:** スナップショットに `staleAt`（24 時間後）を足し、`expiresAt` を 7 日後にする。Android は描画のときに時刻と比べ、iOS は先に作る時系列（日付の変わり目・24 時間後・7 日後）で切り替える。サーバーは変えない。

**Tech Stack:** Expo SDK 58、expo-widgets、Jetpack Glance、Vitest、JUnit

**Spec:** `docs/superpowers/specs/2026-12-31-widget-auto-refresh-design.md` の段階 1

## Global Constraints

- 24 時間未満は今と同じ表示。24 時間〜7 日は「12/30 18:30 時点」を添える。7 日以上は「アプリを開いて同期してください」。時刻は日本時間。
- 端末に置く操作用の Cookie の期限（24 時間）は延ばさない。
- ログアウト・別の人・ログインが無効のときは、今と同じくすぐ消す（鍵がまだ無いため）。
- この段階では、自動更新・鍵・更新ボタンの通信は作らない。Android の「タップで更新」はアプリを開く（開くと同期する）。

## Review Focus

- 前の版が保存した、`staleAt` の無いスナップショット → 元の期限のまま消える（Task 2）。
- 古い内容のまま月が変わったカレンダー → 前の月の名前と日付のまま出て、矢印はその月から動く（Task 2）。
- iOS で日付が変わった → 今日の強調が正しい日に移る（Task 1）。
- 別の人でログインし直した直後に、ウィジェットの取得だけ失敗した → 前の人の内容は残らない（Task 3）。
- 削除済みのタスクを完了にしようとした → ほかの内容は残り、そのタスクだけ消える（Task 2）。

### Task 1: スナップショットの期限と iOS の時系列

**Files:** Modify `apps/native/src/lib/widgets-data.ts`, `apps/native/src/lib/widgets.ios.tsx`, `apps/native/src/lib/widget-session.ts`; Test `tests/native-widget-data.test.ts`, `tests/native-widget.test.ts`, `tests/native-widget-session.test.ts`

**Interfaces:** Produces
- `widgetStaleMs = 24 * 3600_000`、`widgetLifetimeMs = 7 * 24 * 3600_000`
- `WidgetPayload` に `staleAt: number` と `staleLabel: string`（保存時は空）
- `widgetTimeline(payload: WidgetPayload, now: number): { date: Date; props: WidgetPayload }[]`

- [ ] `widgetPayload` は `staleAt = now + 86400000`、`expiresAt = now + 604800000`、`staleLabel = ""`。空の payload は `staleAt: 0`。
- [ ] `widgetTimeline`: 先頭は `now`、日本時間の 0 時ごと、`staleAt`、最後は `expiresAt` に空の payload。`staleAt` 以降だけ `staleLabel` が「10/10 19:00 時点」。`isToday` は各時点の日付に合わせる。タスクとメモは iOS が描く 3 件だけ持つ。
- [ ] iOS の描画: `staleLabel` があれば内容の下に出す。無ければ出さない。
- [ ] 持ち主の印（`widget-session.ts`）の期限も 7 日。6 日後の起動では消えず、7 日を過ぎると消える。
- [ ] `bunx vitest run tests/native-widget-data.test.ts tests/native-widget.test.ts tests/native-widget-session.test.ts` が通る。コミット。

### Task 2: Android の表示と失敗の扱い

**Files:** Modify `WidgetActionModel.kt`, `KotosetoGlanceModule.kt`, `KotosetoWidgetActions.kt`; Test `WidgetActionModelTest.kt`

**Interfaces:** Produces（どれも `WidgetActionModel.kt`）
- `widgetStaleLabel(updatedAt: String?, staleAt: Long, now: Long): String`
- `widgetSnapshotMonth(monthDate: String?, today: String): String`
- `clearsWidgets(status: Int?): Boolean`（401 だけ true）

- [ ] 上の 3 つの単体テストを書き、`staleAt` が 0・未来・ちょうど・過去の場合を確かめる。
- [ ] `readSlot` が `staleLabel` を持たせ、`WidgetLayout` が内容の下に「○時点・タップで更新」（小さいサイズは「○時点」）を出す。
- [ ] 403・404 では内容を消さず、完了のときは表示を取り直す。端末の Cookie が切れているだけのときも消さない。
- [ ] 完了のあとの取り直しは、`staleAt` と `expiresAt` を取り直した時刻から数え直す。
- [ ] `:kotoseto-glance:testReleaseUnitTest` が通る。コミット。

### Task 3: 同期の失敗でウィジェットを消さない

**Files:** Create `apps/native/src/lib/widget-sync.ts`; Modify `apps/native/src/lib/workspace.tsx`; Test `tests/native-widget-sync.test.ts`

**Interfaces:** Produces `syncWidgets<T>(options: { read: () => Promise<T>; publish: (data: T) => Promise<void>; clear: () => Promise<void>; isCurrent: () => boolean; unauthorized: (cause: unknown) => boolean }): Promise<void>`

- [ ] 取得の失敗: 認証の失敗なら消し、それ以外は残す。書き込みの失敗: 消す（前の人の内容が残るのを防ぐ）。`isCurrent()` が false なら何もしない。
- [ ] `workspace.tsx` がこれを使う。`docs/MOBILE.md` の 24 時間の説明を直す。
- [ ] lint・型チェック・`bun run test`・`bun run build:native`。コミット。
