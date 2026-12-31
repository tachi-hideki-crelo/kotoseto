# ウィジェット専用の鍵と API（段階 2） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ログインの Cookie を使わずに、ウィジェットが自分の表示内容を読み、タスクを完了にできる鍵と API を作る。

**Architecture:** 表 `widget_keys` に鍵のハッシュだけを置く。発行は今のログインの RPC、利用は `/api/native/widget/*` の 4 つだけ。読み取りと完了は、今の `readWidgets`・`readWidgetCalendar`・`updateTask` をそのまま使う。

**Tech Stack:** Hono、oRPC、better-auth 1.7.27、D1、Vitest + Miniflare

**Spec:** `docs/superpowers/specs/2026-12-31-widget-auto-refresh-design.md` の段階 2

## Global Constraints

- 鍵は 256 ビットの乱数。サーバーは SHA-256 のハッシュだけを保存する。ログ・エラー・URL に出さない。
- 期限は発行から 90 日。使っても延びない。利用者 1 人につき 10 個まで（古いものから消す）。
- 鍵が無効なら 401 だけを返し、理由は分けない。鍵は `/api/native/widget/*` 以外では認証にならない。
- 応答の `refreshAfterMinutes` は `WIDGET_REFRESH_MINUTES`（既定 60、30〜1440）。
- 今の API と、配布済みのアプリの動きは変えない（応答には足すだけ）。
- 本番の DB へのマイグレーションは、マージより前に、持ち主の許可を得て当てる。

## Review Focus

- ログインの期限が切れて行が消えた → 鍵は使え続ける（Task 1）。
- そのあとでパスワードを再設定・利用停止・退会した → 鍵は使えない（Task 1）。
- ログアウトと同時に発行した → 鍵は残らない（発行の SQL が、有効なログインの行を条件にする。Task 1）。
- 鍵付きの要求に、別の人の Cookie も付いている → 鍵の持ち主として扱う（Task 2）。
- 完了の応答が失われて再送した → 二重に処理せず成功を返す（Task 2）。

### Task 1: 表・発行・失効

**Files:** Create `packages/db/migrations/0032_widget_keys.sql`、`packages/api/src/widget-key.ts`; Modify `packages/db/src/schema/app.ts`、`packages/api/src/routers/index.ts`、`packages/api/src/account.ts`、`packages/api/src/message-deletion.ts`、`scripts/moderation.ts`、`packages/auth/src/index.ts`、`apps/server/src/jobs.ts`; Test `tests/widget-key.test.ts`、`tests/suspension.test.ts`

**Interfaces:** Produces
- RPC `widgets.issueKey({ installationId: uuid, platform: "ios" | "android" }): { key: string; expiresAt: number }`
- `findWidgetKey(env: Env, authorization: string | null): Promise<{ keyId: string; user: Person } | null>`
- `revokeWidgetKey(env: Env, keyId: string): Promise<void>`

- [ ] 設計書の「無効にするとき」の表の行ごとに、使えていた鍵が 401 になるテスト。期限切れでログインの行だけが消えたときは使えるテスト。
- [ ] 発行し直すと前の鍵が 401、別の人が同じ端末 ID で発行すると前の人の鍵が 401、11 個目で最も古い鍵が 401。

### Task 2: 読み取りと完了の API

**Files:** Modify `packages/api/src/mobile.ts`、`packages/api/src/context.ts`、`apps/server/src/security.ts`、`apps/server/src/index.ts`、`apps/server/wrangler.jsonc`; Test `tests/widget-key.test.ts`

**Interfaces:** Produces
- `GET /api/native/widget/content?slots=1,3` → `readWidgets` の形に `refreshAfterMinutes`。`widgets.read` にも `month`（集計した月）と、枠ごとの `projectName` を足す
- `GET /api/native/widget/calendar?slot=2&month=2026-12`
- `POST /api/native/widget/complete` `{ taskId, operationId }` → `{ success: true }`
- `DELETE /api/native/widget/key` → `{ success: true }`

- [ ] 指定した枠だけが返り、ほかの枠を問い合わせない。参加していないプロジェクトの内容は返らず、完了は 403。鍵で RPC を呼ぶと 401。
- [ ] 回数の制限は利用者ごとに 1 分 60 回。無効な鍵は IP ごとの制限に数える。

### Task 3: 文書と検証

- [ ] `docs/OPERATIONS.md` にマイグレーションの順番・設定・失効の仕組み、`docs/MOBILE.md` に鍵、設計書に決めたことの差を書く。
- [ ] lint・型チェック・`bun run test`・ビルド。`pr-flow review --level high`。
