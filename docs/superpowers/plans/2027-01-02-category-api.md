# カテゴリの DB と API（段階 2） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** プロジェクトごとのカテゴリを保存し、タスクに 3 つまで付けられるようにする。画面には出さない。

**Architecture:** カテゴリは表 `task_categories` に置き、タスクは ID の配列を `tasks.category_ids`（JSON）に持つ。保存のたびに、書き込みと同じ処理の中で「そのプロジェクトにあるカテゴリ」だけに絞る。省略された入力は「変えない」と扱い、古いアプリを守る。絞り込みの決まりは `packages/shared` の 1 つの関数にまとめ、画面とサーバーで使う。

**Tech Stack:** Cloudflare D1、Drizzle、oRPC、Zod、Vitest（Miniflare）

**Spec:** `docs/superpowers/specs/2027-01-01-task-categories-design.md` の「データ」「API」「絞り込み」「安全」と段階 2

## Global Constraints

- 名前は 1〜20 文字、1 プロジェクトに 30 個、1 タスクに 3 つ、絞り込みの ID は 200 まで。
- 作成・変更・並べ替え・コピーは参加者、削除はホストだけ。確認は書き込みと同じ処理の中でも行う。
- 絵文字は `EMOJIS`、色は `PROJECT_COLORS` にあるものだけ。
- マイグレーション `0033` は 1 つ。今あるデータを変えず、`tasks` を作り直さない（Drizzle に CHECK を書くと作り直しの SQL が出るので、CHECK は SQL だけに書く）。
- ウィジェットの絞り込みの API は段階 5。列だけ先に作る。

## Review Focus

- 見えない文字だけの名前・見えない文字で区別した同じ名前 → 断る（Task 1・2）。
- ほかのプロジェクトのカテゴリの ID をタスクや下書きに書いて名前を探る → 付かず、存在も分からない（Task 3）。
- カテゴリの削除と、それを付けたタスク・定期タスクの保存がほぼ同時 → 消えた ID は残らない（Task 3）。
- 返事が失われた削除・作成の再送 → 同じ結果を返す（Task 2）。
- 絞り込みに残った、全部消えたカテゴリ → 「すべて」と同じ（Task 4）。

### Task 1: 共有の決まりとマイグレーション

**Files:** Create `packages/shared/src/categories.ts`, `packages/db/migrations/0033_task_categories.sql`; Modify `packages/shared/src/index.ts`, `packages/db/src/schema/app.ts`; Test `tests/category-rules.test.ts`, `tests/task-categories-migration.test.ts`

**Interfaces:** Produces
- `TaskCategory { id; projectId; name; emoji; color; position; version }`、`MAX_TASK_CATEGORIES = 3`、`MAX_PROJECT_CATEGORIES = 30`、`NO_CATEGORY = "none"`
- `categoryNameSchema`、`categoryNameKey(name): string`、`categoryFieldsSchema`（name・emoji・color）、`taskCategoryIdsSchema`
- `categoryFilter(selected: readonly string[], categories: readonly TaskCategory[]): { none: boolean; ids: ReadonlySet<string> } | null`
- `Task.categoryIds?`、`TaskFields.categoryIds?`、`TaskDraftFields.categoryIds?`、`RecurringTaskEdit.categoryIds?`、`ViewConfig.categoryIds?`、`Snapshot.categories?`
- `filterTasks(tasks, view, userId, now?, categories?)`

- [ ] 決まりとマイグレーションのテストを書き、失敗を確かめてから実装する。既存の行のあるDBに当てて、タスクが変わらず `category_ids` が `[]` になること。

### Task 2: カテゴリの操作

**Files:** Create `packages/api/src/categories.ts`; Modify `packages/api/src/routers/index.ts`, `packages/api/src/services.ts`（`snapshot`）; Test `tests/categories.test.ts`

**Interfaces:** Produces `readCategories(ctx)`、`createCategory`・`updateCategory`・`deleteCategory`・`reorderCategories`・`copyCategories`、`categories.*` の API

- [ ] 5 つの操作の正常・拒否・再送・上限・同じ名前・同時の書き込みのテスト → 実装。

### Task 3: タスク・下書き・定期タスクへの保存

**Files:** Modify `packages/api/src/services.ts`, `packages/api/src/recurring.ts`, `packages/api/src/drafts.ts`, `packages/api/src/widget-calendar.ts`, `packages/api/src/task-day.ts`, `apps/server/src/recurring.ts`; Test `tests/categories.test.ts`

**Interfaces:** Produces `keptCategoriesSql(ids, project)`（そのプロジェクトにあるものだけ）、`matchedCategoriesSql(ids)`（同じ名前へ付け替え。値は `[利用者, 移動先, ...ids の値]`）、`toTask(row): Task`

- [ ] 省略・4 つ目・重複・ほかのプロジェクト・移動・下書きから・メモから・定期タスクの作成と追加・削除で外れる、のテスト → 実装。

### Task 4: 絞り込みと古いアプリのビュー

**Files:** Modify `packages/api/src/task-day.ts`, `packages/api/src/projects.ts`; Test `tests/categories.test.ts`

- [ ] `filterTasks` と `tasks.forDay` が同じ結果になること、`categoryIds` を省略したビューの保存で絞り込みが残ることのテスト → 実装。

### Task 5: 文書と検証

- [ ] `docs/OPERATIONS.md` に、決まりと「この変更を公開する順番（マイグレーション 0033）」を書く。`AGENTS.md` の検証を全部通す。`pr-flow review` → PR。**本番への適用は、持ち主の許可を得てから。**
