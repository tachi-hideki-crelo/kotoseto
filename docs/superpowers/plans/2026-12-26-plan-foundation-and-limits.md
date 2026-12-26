# プランの土台と上限 実装計画（課金の PR 1/4）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** フリーとプラスの上限と保存期間をサーバーで守る仕組みを、切り替えを切ったまま（今の動きのまま）本番に入れられる形で作る。

**Architecture:** 購入の状態は新しい表 `subscriptions` に持ち、プランの判定と上限の SQL を `packages/api/src/plan.ts` の 1 か所にまとめる。上限の数値は `packages/shared/src/plans.ts` の定数だけに置く。完了したタスクの保存は、毎日の整理が `projects.retention_tier` を実際のプランに合わせて更新し（短くなるときは 30 日の猶予を付ける）、消す処理はその列だけを見る。

**Tech Stack:** Bun、Cloudflare Workers、D1、oRPC、drizzle（スキーマ定義のみ）、vitest＋Miniflare、Playwright、React、Expo

**Spec:** `docs/superpowers/specs/2026-12-06-plans-and-billing-design.md`（「進め方」の 1）

## Global Constraints

- 切り替えは環境変数 `PLAN_LIMITS_ENABLED`。値が `"true"` のときだけ効く。この PR では `wrangler.jsonc` に入れない。切っている間は、上限・保存期間（1 年）・画面が今のまま。
- 上限（フリー／プラス）: ホストのプロジェクト 3／無制限、人数（ホストを含む）5／10、添付 1GiB／10GiB、定期タスク（ホストの合計。止めたものも数える）3／無制限、完了したタスク 6 か月／36 か月、Google カレンダー連携 ×／〇、ウィジェットのスロット 1・2／1〜4、ビュー 4／12（Web とスマホで別々に数える）。
- 今ある安全のための上限（定期タスクは 1 プロジェクト 100 件、ビュー 12 件）と、`storage_limits` の行の優先は変えない。
- プロジェクトの上限（人数・添付・定期タスク・保存）はホストのプラン、それ以外は本人のプランに従う。`host_id` が NULL ならフリー。
- 数えて足す上限は、`atomic()` のガードか、1 文の INSERT の中で確かめる。バッチの前の確認は、文を返すためだけに使う。
- 譲渡はプランや上限で止めない。上限を超えていても、今あるものは使える。
- サーバーのエラーの文は「上限に当たったこと」だけにする。「プラスにすると増やせる」は Web だけが出す。アプリには、値段・購入の案内・プランの画面を出さない（ウィジェットの「プラスで使えます」だけは、設計書の決定なので出す）。
- 作業は `feat/plan-foundation` ブランチで行う（`docs/plans-and-billing-design` から切る。設計書と計画も同じ PR に入れる）。main へ直接 push しない。`git add` はファイルを指定する。
- 本番へは `bun run db:migrate:remote` を先に流してからデプロイする（実行は持ち主の許可を得てから）。

## Review Focus

- 通信が切れて、同じ `operationId` で再送したとき: 3 つ目のプロジェクトの作成や 5 人目の参加が済んでいれば、上限のエラーではなく、最初の結果が返る（Task 3）。
- 同じ相手を招待し直したとき: 返事待ちの招待が 2 通あっても、1 人分としか数えない（Task 3）。
- ホストがいない古いプロジェクト: フリーとして数え、500 にも無制限にもならない（Task 4）。
- プラスを買った日の整理や、プランの反映に失敗した日の整理: 3 年残るはずのタスクを半年で消さない（Task 6）。
- 切り替えを入れたあとに切ったとき: プラスのプロジェクトの、1 年を過ぎた履歴が消えない（Task 6）。

## ファイルの分担

| ファイル | 役割 |
|---|---|
| `packages/shared/src/plans.ts`（新） | プランの型、上限の定数、エラーに付ける情報の型、保存期間の計算と文 |
| `packages/api/src/plan.ts`（新） | 切り替え、プランを決める SQL、上限の SQL、上限のエラー、`plan.status` |
| `apps/server/src/retention.ts`（新） | 保存の区分の更新、30 日の猶予、通知、ホストへのメール |
| `scripts/plan.ts`（新） | 持ち主が手でプラスを付ける・外す |
| `apps/web/src/lib/plan-limit.ts`、`components/PlanSettings.tsx`（新） | Web の案内とプランの画面 |
| `tests/helpers/plan-worker.ts`（新） | 切り替えの入／切を選べる Miniflare |

---

### Task 1: 購入の状態の表と、プランを決める SQL

**Files:**
- Create: `packages/db/migrations/0029_plans.sql`、`packages/shared/src/plans.ts`、`packages/api/src/plan.ts`、`tests/helpers/plan-worker.ts`
- Generate: `packages/db/src/migrations/<timestamp>_plans/`（`packages/db` で `bunx drizzle-kit generate --name plans`）
- Modify: `packages/db/src/schema/app.ts`（`storageLimits` の下）、`packages/shared/src/index.ts`（`export * from "./plans"`）、`packages/api/src/context.ts`（`Env.PLAN_LIMITS_ENABLED?: string`）、`packages/api/src/account.ts`（`PERSONAL_TABLES` の `"storage_limits"` の次に `"subscriptions"`）
- Test: `tests/plans.test.ts`、`tests/plans-migration.test.ts`（`tests/user-guides-migration.test.ts` と同じ形）

**Interfaces:**
- Produces（`packages/shared/src/plans.ts`）:

```ts
export type Plan = "free" | "plus";
export const PLAN_LIMITS = {
  free: { projects: 3, members: 5, storageBytes: 1073741824, recurring: 3, widgets: 2, views: 4, calendar: false, retentionMonths: 6 },
  plus: { projects: null, members: 10, storageBytes: 10737418240, recurring: null, widgets: 4, views: 12, calendar: true, retentionMonths: 36 },
} as const; // null は無制限
export type PlanLimitKind = "projects" | "members" | "storage" | "recurring" | "widgets" | "views" | "calendar";
// self: 本人がプラスにすれば増える。host: ホストがプラスにすれば増える。none: もうプラス。
export type PlanLimitErrorData = { planLimit: PlanLimitKind; upgrade: "self" | "host" | "none" };
export function planLimitErrorData(error: unknown): PlanLimitErrorData | null; // error.data を zod で確かめる
export function retentionCutoff(now: Date, months: number): string; // 日本時間で months か月前（無い日は月末）の UTC の ISO 文字列
```

- Produces（`packages/api/src/plan.ts`。`services.ts` は import しない。循環を避けるため）:

```ts
export function planLimitsEnabled(env: Pick<Env, "PLAN_LIMITS_ENABLED">): boolean;
export function planSql(userExpr: string, now?: Date): string; // 'plus' | 'free' を返す SQL
export type CountedLimit = "projects" | "members" | "storageBytes" | "recurring" | "widgets" | "views";
export function planLimitSql(env: Env, limit: CountedLimit, userExpr: string): string; // 数値を返す SQL
export function plusOnlySql(env: Env, userExpr: string): string; // 使えるなら 1
export async function readPlan(env: Env, userId: string | null): Promise<Plan>;
export function planLimitError(input: { kind: PlanLimitKind; message: string; plan: Plan; owner: boolean }): ORPCError<"FORBIDDEN", PlanLimitErrorData>;
```

- `planSql`・`planLimitSql`・`plusOnlySql` は `userExpr` を**ちょうど 1 回**だけ埋め込む（`?` を含むので、数が変わるとバインドがずれる）。切っている間は `subscriptions` を参照しない SQL（`CASE WHEN <userExpr> IS NULL THEN n ELSE n END`）にし、値は今の上限にする: projects・members・recurring は `1000000000`、storageBytes は `1073741824`、widgets は 4、views は 12。
- Produces（`tests/helpers/plan-worker.ts`）: `startPlanWorker(options?: { enabled?: boolean; vars?: Record<string, string> }): Promise<{ mf: Miniflare; db: D1Database; client: (user?: string) => AppRouterClient; upload: (project: string, size: number, user?: string) => Promise<Response>; dispose: () => Promise<void> }>`（`enabled` の既定は `true`。全マイグレーション → `scripts/seed.sql` → `scripts/seed-hosts.sql`。`tests/storage-limits.test.ts` の `beforeAll` を写す）、`setPlus(db, userId, over?: { source?: "manual" | "revenuecat"; active?: 0 | 1; expiresAt?: string | null })`、`clearPlus(db, userId)`、`addUsers(db, projectId, count): Promise<string[]>`（利用者を作り、メンバーに足す）

- [ ] **Step 1: 失敗するテストを書く**

```ts
// tests/plans.test.ts（要点。start〜 は plan-worker を使う）
const planOf = (user: string) =>
  db.prepare(`SELECT ${planSql("?")} AS plan`).bind(user).first<{ plan: string }>();

it.each([
  ["行が無い", null, "free"],
  ["有効・期限なし", { active: 1, expiresAt: null }, "plus"],
  ["期限が先", { active: 1, expiresAt: "2999-01-01T00:00:00.000Z" }, "plus"],
  ["期限が過ぎた", { active: 1, expiresAt: "2020-01-01T00:00:00.000Z" }, "free"],
  ["無効", { active: 0, expiresAt: null }, "free"],
])("%s", async (_name, row, expected) => { /* setPlus → planOf → clearPlus */ });

it("手で付けたプラスは、revenuecat の行が無効でも残る", async () => {
  await setPlus(db, "demo-owner", { source: "manual" });
  await setPlus(db, "demo-owner", { source: "revenuecat", active: 0 });
  expect((await planOf("demo-owner"))?.plan).toBe("plus");
});
it("切っている間は subscriptions の表が無くても動き、今の上限を返す", async () => {
  const bare = /* 表が 1 つも無い D1 */;
  const row = await bare
    .prepare(`SELECT ${planLimitSql(off, "views", "?")} AS v, ${planLimitSql(off, "storageBytes", "?")} AS s, ${plusOnlySql(off, "?")} AS c`)
    .bind("x", null, "x").first();
  expect(row).toEqual({ v: 12, s: 1073741824, c: 1 });
});
it.each([
  ["2027-08-31T03:00:00.000Z", 6, "2027-02-28T03:00:00.000Z"],
  ["2028-08-31T03:00:00.000Z", 6, "2028-02-29T03:00:00.000Z"],
  ["2027-07-15T18:00:00.000Z", 6, "2027-01-15T18:00:00.000Z"],
  ["2027-07-15T18:00:00.000Z", 36, "2024-07-15T18:00:00.000Z"],
])("retentionCutoff(%s, %i)", (now, months, expected) => {
  expect(retentionCutoff(new Date(now), months)).toBe(expected);
});
```

  `tests/plans-migration.test.ts`: 0029 と drizzle の出力で、`subscriptions` と `projects` の `sqlite_master` が同じになること。今ある `projects` の行が `retention_tier='free'`・ほか 2 列 NULL になること。

- [ ] **Step 2: 失敗を確かめる** — Run: `bun run test tests/plans.test.ts tests/plans-migration.test.ts` ／ Expected: FAIL（`plans` のモジュールが無い）
- [ ] **Step 3: マイグレーションとスキーマを書く**

```sql
-- One row per user and source, so an update from RevenueCat never replaces a
-- plan the operator granted by hand. Deleted with the account (PERSONAL_TABLES).
CREATE TABLE `subscriptions` (
	`user_id` text NOT NULL,
	`source` text NOT NULL,
	`active` integer NOT NULL,
	`expires_at` text,
	`trial` integer DEFAULT false NOT NULL,
	`store` text,
	`will_renew` integer DEFAULT false NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `subscriptions_pk` PRIMARY KEY(`user_id`, `source`),
	CONSTRAINT `fk_subscriptions_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "subscription_source" CHECK("source" IN ('manual','revenuecat'))
);
--> statement-breakpoint
ALTER TABLE `projects` ADD `retention_tier` text DEFAULT 'free' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `retention_grace_until` text;
--> statement-breakpoint
ALTER TABLE `projects` ADD `retention_mail` text;
```

  `store` は `'stripe' | 'app_store' | 'play_store' | null`、`retention_mail` は最後にメールした段階（`'start' | 'soon' | null`）。どちらも drizzle の `text({ enum })` で型だけ付ける。

- [ ] **Step 4: `plans.ts`・`plan.ts`・テストの補助を、Interfaces のとおりに実装する** — `planSql` は `active=1 AND (expires_at IS NULL OR expires_at > now)` の行が 1 つでもあれば `'plus'`。`now` を渡されたら `toISOString()` の文字列、無ければ `strftime('%Y-%m-%dT%H:%M:%fZ','now')` を使う。
- [ ] **Step 5: 通ることを確かめる** — Run: `bun run test tests/plans.test.ts tests/plans-migration.test.ts tests/account-deletion-schema.test.ts` ／ Expected: PASS
- [ ] **Step 6: Commit** — `feat(db): add subscriptions and plan limit helpers`

---

### Task 2: 持ち主がプラスを手で付けるスクリプト

**Files:**
- Create: `scripts/plan.ts`
- Modify: `package.json`（`"plan": "bun scripts/plan.ts"`）
- Test: `tests/plan-script.test.ts`（`tests/moderation-script.test.ts` の D1 の動かし方に合わせる）

**Interfaces:**
- Consumes: `scripts/moderation.ts` の `inlineSql`・`wranglerRunner`・`terminalConfirm`・`oneLineText`・`CONFIRM_QUESTION`・`ABORTED_MESSAGE`・`UNREADABLE_CHECK_MESSAGE`・型 `SqlRunner`・`Confirm`・`Outcome`
- Produces: `parsePlanCommand(argv: string[]): PlanCommand`、`runPlanCommand(command: PlanCommand, now: Date, run: SqlRunner, confirm?: Confirm): Promise<Outcome>`
- 使い方: `bun run plan show <メール> [--local]`、`bun run plan grant <メール> [--until YYYY-MM-DD] [--local]`、`bun run plan revoke <メール> [--local]`

- [ ] **Step 1: 失敗するテストを書く** — テスト名と確かめること:
  - `grant は manual の行を作り、2 回目は期限だけを変える`: 行が 1 つ、`active=1`、`expires_at` は `--until 2027-03-31` で `2027-03-31T14:59:59.999Z`（日本時間のその日の終わり）、`--until` 無しで `null`
  - `revoke は manual の行だけを消し、revenuecat の行を残す`
  - `知らないメール・退会済み（deleted_at あり）では code 1 で、何も書かない`
  - `本番への書き込みは確認が無ければ中止する`: `confirm` が `false` のとき `ABORTED_MESSAGE`、`subscriptions` は 0 行
  - `メールの大文字・小文字を区別しない`、`不正なメールと過去の --until を断る`
- [ ] **Step 2: 失敗を確かめる** — Run: `bun run test tests/plan-script.test.ts` ／ Expected: FAIL
- [ ] **Step 3: 実装する** — 対象は `lower(email)=lower(?) AND deleted_at IS NULL`。書き込みの前に、対象の名前とメールアドレスを表示して y/N を聞く（`--local` では聞かない）。確認の読み取りが数値を返さなければ、何も書かない。
- [ ] **Step 4: 通ることを確かめる** — 同じコマンド ／ Expected: PASS
- [ ] **Step 5: Commit** — `feat: add an operator script to grant Plus`

---

### Task 3: プロジェクト数と人数の上限

**Files:**
- Modify: `packages/api/src/projects.ts`（`createProject`、`createInvitation`、`acceptInvitationRecord`）
- Test: `tests/plan-limits.test.ts`（新）

**Interfaces:**
- Consumes: Task 1 の `planLimitsEnabled`・`planLimitSql`・`readPlan`・`planLimitError`・`PLAN_LIMITS`、`services.ts` の `replayOperation`
- Produces: `tests/plan-limits.test.ts` の `expectLimit(promise, kind, upgrade)`（`error.code === "FORBIDDEN"` と `planLimitErrorData(error)` を確かめる。Task 4・5 も使う）

エラーの文（そのまま使う）:
- projects: `ホストになれるプロジェクトは3つまでです`
- members（招待するとき）: `このプロジェクトの人数は<上限>人までです（返事待ちの招待も数えます）`
- members（参加するとき）: `このプロジェクトは人数の上限に達しています。ホストに確認してください`

- [ ] **Step 1: 失敗するテストを書く**

```ts
it("フリーは 3 つまで。プラスは 4 つ目も作れる", async () => {
  await expectLimit(create("demo-owner"), "projects", "self"); // seed で 3 つホストしている
  await setPlus(db, "demo-owner");
  await expect(create("demo-owner")).resolves.toHaveProperty("id");
});
it("3 つ目を作った operationId の再送は、最初の結果を返す", async () => {
  /* demo-newcomer で 3 つ作り、3 つ目を同じ入力で再送 */
  expect(again).toEqual(third);
});
it("同時に作っても 3 つを超えない", async () => {
  /* 2 つ持つ利用者で Promise.allSettled を 2 本。成功は 1 つ、行は 3 つ */
});
it("招待は、メンバーと返事待ちの合計で 5 人まで", async () => {
  /* project-web（2 人）に 2 人足して 4 人。1 通目は通り、別の相手への 2 通目は members / self */
});
it("同じ相手への招待し直しは、1 人分と数える", async () => {
  /* 4 人 + a@example.test 宛てが返事待ち。A@example.test 宛ては通り、b@example.test 宛ては止まる */
});
it("期限切れ・取り消し済みの招待は数えない", async () => {
  /* 4 人 + expires_at が過去の招待 + revoked=1 の招待。新しい招待が通る */
});
it("最後の 1 枠に 2 人が同時に参加しても、5 人を超えない", async () => {
  /* 招待を 2 通作ってからメンバーを直接 1 人足して 4 人に。Promise.allSettled で参加。成功 1、人数 5 */
});
it("満員の参加は members / host で断り、招待は使われずに残る", async () => {
  /* accepted_by が NULL。ホストをプラスにすると同じ招待で参加できる */
});
it("プラスのホストの 11 人目は members / none", async () => {
  /* 10 人にして招待 → expectLimit(…, "members", "none") */
});
it("すでにメンバーの人が by-id で受けても、満員を理由に断らない", async () => {
  /* 5 人のプロジェクトで、メンバー宛ての招待を acceptReceived → 成功し、人数は 5 のまま */
});
it("受け取る人が 3 つホストしていても、満員のプロジェクトでも、譲渡は止まらない", async () => {
  /* transferHost が成功し、host_id が変わる。受け取った人の次の作成は projects / self */
});
it("切っている間は、4 つ目のプロジェクトも 6 人目の参加も今のまま通る", async () => { /* enabled: false の worker */ });
```

- [ ] **Step 2: 失敗を確かめる** — Run: `bun run test tests/plan-limits.test.ts` ／ Expected: FAIL（上限が無いので作れてしまう）
- [ ] **Step 3: 実装する** — 3 つとも「`replayOperation` で前の結果があれば返す → 切り替えが入っていれば数えて `planLimitError` → `atomic` のガードに同じ条件」の順。ガードに足す条件:
  - 作成: `(SELECT COUNT(*) FROM projects WHERE host_id=?) < planLimitSql(env,"projects","?")`
  - 招待: `(SELECT COUNT(*) FROM project_members WHERE project_id=?) + (SELECT COUNT(DISTINCT lower(email)) FROM invitations WHERE project_id=? AND revoked=0 AND accepted_by IS NULL AND expires_at>? AND lower(email)<>?) < planLimitSql(env,"members","(SELECT host_id FROM projects WHERE id=?)")`
  - 参加: `(EXISTS(すでにメンバー) OR メンバー数 < 同じ上限)`
- [ ] **Step 4: 通ることを確かめる** — Run: `bun run test tests/plan-limits.test.ts tests/project-lifecycle.test.ts tests/friends-invitations.test.ts tests/account-deletion.test.ts` ／ Expected: PASS
- [ ] **Step 5: Commit** — `feat(api): enforce project and member limits by plan`

---

### Task 4: 添付の容量と定期タスクの上限

**Files:**
- Modify: `packages/api/src/storage.ts`（`hostLimitSql`、`storageUsage`、`uploadBlock`）、`packages/api/src/task-move.ts`（`hostLimitSql` の 3 か所と `moveBlocked`）、`apps/server/src/files.ts`、`apps/server/src/index.ts`（`app.onError`）、`packages/api/src/services.ts`（`createTask` の定期タスクのガード）
- Test: `tests/plan-limits.test.ts`

**Interfaces:**
- Consumes: Task 1、Task 3 の `expectLimit`
- Produces: `hostLimitSql(env: Env, host: string): string`（`host` は 1 回だけ埋め込む: `(SELECT COALESCE(l.bytes, <planLimitSql(env,"storageBytes","h.id")>) FROM (SELECT <host> AS id) h LEFT JOIN storage_limits l ON l.user_id=h.id)`）。`UploadBlock` に `plan: Plan` を足す。`/api/files` のエラーの JSON は、`planLimitErrorData(error)` があるときだけ `data` を含む（ほかのエラーの `data` は出さない）。

- [ ] **Step 1: 失敗するテストを書く**
  - `ホストの上限はフリー 1GiB、プラス 10GiB。storage_limits の行があればそれを優先する`: `storage.usage()` の `limitBytes` が `1073741824` → `10737418240` → 行の値
  - `上限を超えたアップロードは、403 と data を返す`: ホスト本人は `{ planLimit: "storage", upgrade: "self" }`、メンバーは `"host"`、プラスのホストは `"none"`。大きい `attachments` の行を直接入れて 1GiB 近くにする。文は今のまま
  - `ホストがいないプロジェクトへのアップロードは、今の文のまま data 無し`
  - `フリーのホストは、全プロジェクトの合計で定期タスク 3 件まで。止めたものも数える`: 2 つのプロジェクトに分けて 3 件（1 件は `active=0`）、4 件目は recurring / self。メンバーが作るときは recurring / host
  - `上限を超えていても、今ある定期タスクの再開と自動追加は動く`: 5 件ある状態で `recurringTasks` の再開が通り、`generateRecurringTasks` がタスクを作る
  - `ホストがいないプロジェクトは、そのプロジェクトの 3 件まで`: `host_id=NULL` にして 4 件目が recurring / host（500 にならない）
  - `プラスでも、1 プロジェクト 100 件の上限は残る`
- [ ] **Step 2: 失敗を確かめる** — Run: `bun run test tests/plan-limits.test.ts` ／ Expected: FAIL
- [ ] **Step 3: 実装する** — 定期タスクのガードに足す条件: `(SELECT COUNT(*) FROM recurring_tasks r JOIN projects p ON p.id=r.project_id WHERE p.id=? OR p.host_id=(SELECT host_id FROM projects WHERE id=?)) < planLimitSql(env,"recurring","(SELECT host_id FROM projects WHERE id=?)")`。前の確認は、今の 100 件の確認と同じく `operations` に同じ ID があれば飛ばす。文: `定期タスクは3件までです（ホストのプロジェクトの合計）`。
- [ ] **Step 4: 通ることを確かめる** — Run: `bun run test tests/plan-limits.test.ts tests/storage-limits.test.ts tests/recurring-tasks.test.ts` ／ Expected: PASS
- [ ] **Step 5: Commit** — `feat(api): apply plan limits to storage and recurring tasks`

---

### Task 5: ビュー・ウィジェット・Google カレンダー連携

**Files:**
- Modify: `packages/api/src/projects.ts`（`saveLayout`）、`packages/api/src/mobile.ts`（`saveWidgetSlot`、`readWidgets`）、`packages/api/src/widget-calendar.ts`（`calendarFilter`）、`packages/api/src/google-calendar.ts`（`calendarStatus`、`saveCalendarSettings`、`queueCalendarProject`、`dispatchDueCalendars`、`syncCalendarUser`）、`packages/shared/src/google-calendar.ts`（`GoogleCalendarStatus`）
- Test: `tests/plan-limits.test.ts`、`tests/google-calendar.test.ts`（切り替えを入れた `env` のテストを足す）

**Interfaces:**
- Consumes: Task 1、Task 3 の `expectLimit`
- Produces: `readWidgets` の各スロットに `locked: boolean`。`GoogleCalendarStatus.planAllowed: boolean`（切っている間は `true`）。

エラーの文: `ビューは4件までです`、`この表示枠は、今のプランでは使えません`、`Googleカレンダー連携は、今のプランでは使えません`

- [ ] **Step 1: 失敗するテストを書く**
  - `フリーのビューは 4 件まで。Web とスマホを別々に数える`: 3 → 4 は通り、5 件目は views / self。`platform: "mobile"` は別に 4 件まで
  - `6 件ある人がフリーになっても、テーマの変更と 5 件への削減は通り、7 件目は止まる`
  - `フリーはスロット 3 の保存を断り、設定の行は変えない`
  - `フリーのスロット 3・4 は locked で、中身が空、題名が「プラスで使えます」。設定の値は残って返る`: `tasks`・`days`・`ranges`・`notes` が `[]`、`addButton` が `false`、`kind`・`projectId`・`name` は保存した値。プラスにすると `locked: false` で中身が戻る
  - `フリーのスロット 3 のカレンダーは、403 ではなく空で返る`（`/api/native/widgets/3/calendar` と `/day` が 200。Android のウィジェットは 403 を「アクセス権を確認してください」と出すため）
  - カレンダー: `フリーは有効にできない（calendar / self）が、無効にはできる`、`フリーの間は、定期の同期も、プロジェクトの更新からの同期も、Google を呼ばない（行と書き出し済みの予定は残る）`、`プラスに戻ると、設定し直さずに同期する`、`status の planAllowed`
- [ ] **Step 2: 失敗を確かめる** — Run: `bun run test tests/plan-limits.test.ts tests/google-calendar.test.ts` ／ Expected: FAIL
- [ ] **Step 3: 実装する**
  - ビューのガード: `(?<=planLimitSql(env,"views","?") OR ?<=COALESCE((SELECT json_array_length(data,'$.views') FROM <table> WHERE user_id=? AND workspace_id=?),0))`
  - `calendarFilter` は、使えないスロットのとき `filters.push("0")` を足すだけにする
  - カレンダーは、対象を選ぶ 2 つの SELECT と `syncCalendarUser` の UPDATE の WHERE に `plusOnlySql(env, <user_id の列>)` を足す
- [ ] **Step 4: 通ることを確かめる** — Run: `bun run test tests/plan-limits.test.ts tests/google-calendar.test.ts tests/layout-writes.test.ts tests/integration.test.ts` ／ Expected: PASS
- [ ] **Step 5: Commit** — `feat(api): gate views, widget slots and calendar sync by plan`

---

### Task 6: 完了したタスクの保存期間と 30 日の猶予

**Files:**
- Create: `apps/server/src/retention.ts`
- Modify: `apps/server/src/jobs.ts`（`cleanupCompletedTasks`）、`apps/server/src/push.ts`、`packages/db/src/schema/app.ts` と `packages/shared/src/index.ts`（通知の `kind` に `"retention"`）、`tests/completed-history.test.ts` と `tests/integration.test.ts`（個別に流しているマイグレーションの一覧に `0029_plans` を足す。整理が `retention_tier` を読むため）
- Test: `tests/plan-retention.test.ts`（新）

**Interfaces:**
- Consumes: `planSql(userExpr, now)`、`planLimitsEnabled`、`retentionCutoff`、`PLAN_LIMITS`、`taskCompletionSql`
- Produces: `reconcileRetention(env: Env, now: Date): Promise<void>`、`RETENTION_GRACE_DAYS = 30`、`RETENTION_WARNING_DAYS = 8`（Cron の時刻のずれがあっても、消える 7 日以上前に知らせるため）

動き（切り替えが入っているとき。1 つのバッチで、この順に行う）:
1. ホストがプラスのプロジェクト: `retention_tier='plus'`、猶予と `retention_mail` を NULL
2. 猶予の期限が過ぎたプロジェクト: `retention_tier='free'`、猶予と `retention_mail` を NULL
3. `retention_tier='plus'` で猶予が無く、ホストがフリーのプロジェクト: 猶予の期限を `now + 30 日`
4. 猶予中のプロジェクトの全メンバーに、`INSERT OR IGNORE` で通知を入れる。`event_key` は `retention:start:<projectId>:<期限>:<userId>`、残り 8 日以内なら `retention:soon:…` も。題名: `「<プロジェクト名>」で、完了から半年を過ぎたタスクは、<M月D日>から削除されます`（日本時間）

譲渡の処理（`transferStatements`）は変えない。フリーの人へ譲られたプロジェクトは、次の整理の 3 で猶予に入る。

- [ ] **Step 1: 失敗するテストを書く**

```ts
it("フリーは半年、プラスは 3 年で消える", async () => {
  /* now=2027-07-15T18:00Z。フリー: 1/15T18:00Z ちょうど→消える、+1ms→残る。
     プラス: 2024-07-15T18:00Z→消える、+1ms→残る。invalid の日時・未完了→残る */
});
it("プラスを買った日の整理は、半年を過ぎたタスクを消さない", async () => {
  /* retention_tier='free' のまま setPlus → cleanupCompletedTasks → 7 か月前のタスクが残り、tier は plus */
});
it("プランの反映に失敗したら、何も消さずに失敗する", async () => {
  /* subscriptions を一時的に rename。cleanupCompletedTasks は reject、タスクの数は同じ */
});
it("プラスが終わると 30 日の猶予に入り、過ぎてから半年の保存になる", async () => {
  /* 0 日目: 期限が 30 日後、2 年前のタスクは残る。29 日目: 残る。30 日目: 消え、tier は free */
});
it("猶予の始まりと、消える 7 日以上前に、メンバー全員へ 1 回ずつ知らせる", async () => {
  /* 0〜30 日目を毎日動かす。各メンバーに start 1 件・soon 1 件。soon の作成日時は期限の 7 日以上前 */
});
it("猶予中にプラスへ戻ると、猶予が消える。もう一度やめると、また 30 日と通知が付く", async () => {
  /* 戻った日: tier=plus・期限 NULL。やめた日: 新しい期限、start の通知は各メンバー 2 件目 */
});
it("フリーの人への譲渡と、退会による譲渡でも、30 日の猶予が付く", async () => {
  /* projects.transferHost と account.delete のそれぞれのあと、整理 → 期限が 30 日後、2 年前のタスクは残る */
});
it("切り替えを入れたあとに切っても、プラスのプロジェクトの 2 年前のタスクは消えない", async () => {
  /* 入れて整理 → 切って整理。プラスの 2 年前は残り、フリーの 13 か月前は消える */
});
it("切っている間は、今と同じく 1 年で消え、猶予も通知も付かない", async () => {
  /* 7 か月前は残り、1 年ちょうどは消える。retention_tier は全部 free、kind='retention' は 0 件 */
});
it("2000 件を超える分は次の回に進め、backlog を警告する", async () => {
  /* 期限切れ 2001 件: 戻り値は 2000、console.warn に completed_task_cleanup_backlog、次の回は 1 */
});
it("保存期間の通知は、日本時間の 9 時から 21 時の間だけ端末へ送る", async () => { /* dispatchPush を 18:00Z と 00:00Z で */ });
```

- [ ] **Step 2: 失敗を確かめる** — Run: `bun run test tests/plan-retention.test.ts` ／ Expected: FAIL
- [ ] **Step 3: 実装する**
  - `cleanupCompletedTasks` は、入っているとき先に `reconcileRetention` を `await` する（失敗したら消さない）。消す対象の SELECT だけを差し替え、3 つの DELETE・件数の区切り・ログは今のものを使う:

```sql
-- CROSS JOIN で projects を外側に固定する（JOIN だと、SQLite がタスク全件を走査する）
SELECT t.id FROM projects p CROSS JOIN tasks t ON t.project_id=p.id
WHERE t.status='done' AND COALESCE(t.completed_at,t.updated_at)<=CASE p.retention_tier WHEN 'plus' THEN <36か月前> ELSE <6か月前> END
ORDER BY COALESCE(t.completed_at,t.updated_at),t.id LIMIT 2000
```

  - 今の `taskExpirySql`・`completedTaskExpiresAt`・索引 `task_retention_idx` は、切っている間に使うので残す。売り始めて安定したあとの PR で消す。
  - 切っているときは、今の条件に `AND project_id NOT IN (SELECT id FROM projects WHERE retention_tier='plus')` だけを足す。
  - `dispatchPush` の対象を選ぶ INSERT に、時間帯の外では `n.kind<>'retention'` の条件を足す。本文は `完了したタスクの保存期間が変わります`。
- [ ] **Step 4: 索引が使われることを確かめる** — テストの中で消す対象の SELECT を `EXPLAIN QUERY PLAN` し、`SEARCH t USING` と `task_history_idx` を含み、`SCAN t` を含まないこと。
- [ ] **Step 5: 通ることを確かめる** — Run: `bun run test tests/plan-retention.test.ts tests/completed-history.test.ts tests/native-push.test.ts tests/scheduled.test.ts tests/integration.test.ts tests/reports.test.ts` ／ Expected: PASS
- [ ] **Step 6: Commit** — `feat(server): keep completed tasks by plan with a 30-day grace period`

---

### Task 7: ホストへのメール

**Files:**
- Modify: `apps/server/src/retention.ts`、`apps/server/src/jobs.ts`（`dailyMaintenance` の `completed_tasks` の次に `retention_mail`）、`packages/auth/src/email.ts`（`MailPool` に `"retention"`、1 日 10 通、`SERVICE_CEILING` は `SERVICE_CAP - 20`）
- Test: `tests/plan-retention.test.ts`

**Interfaces:**
- Produces: `mailRetentionNotices(env: Env, now: Date): Promise<number>`（送った数。切っているとき、`emailReady` でないときは 0）

- [ ] **Step 1: 失敗するテストを書く** — `fetch` を差し替えて確かめる:
  - `ホストごとに 1 通にまとめ、猶予中のプロジェクトと日付を並べる`（3 プロジェクトで 1 通、宛先はホストだけ）
  - `始まりと 7 日前に 1 通ずつ。毎日動かしても増えない`
  - `送信に失敗したら、次の日にもう一度送る`（`retention_mail` は成功したときだけ変わる）
  - `1 日 10 通を超えた分は、次の日に送る。ログインの確認コードの枠は減らさない`
  - `退会済み・利用停止のホストには送らない`
- [ ] **Step 2: 失敗を確かめる** — Run: `bun run test tests/plan-retention.test.ts` ／ Expected: FAIL
- [ ] **Step 3: 実装する** — 段階は残り 8 日以内なら `soon`、それ以外は `start`。`retention_mail` と違う段階のプロジェクトを、ホスト 10 人分まで取る。`reserveMail(..., "retention", { perRecipient: false })` が断ったらそこで止める。冪等キーは `retention:<hostId>:<段階>:<最も早い期限>`。ログに名前やアドレスを入れない。
  - 件名: `【コトセト】完了したタスクの保存期間が変わります`
  - 本文（プロジェクトは 20 件まで、残りは `ほか N 件`）:

```text
次のプロジェクトで、完了したタスクの保存期間が3年から半年に変わります。
完了から半年を過ぎたタスクは、書いてある日から削除されます。

・<プロジェクト名>（<YYYY年M月D日>から）

残しておきたい内容は、その日までに控えてください。
<APP_ORIGIN>
```

- [ ] **Step 4: 通ることを確かめる** — Run: `bun run test tests/plan-retention.test.ts tests/reports.test.ts tests/auth-flow.test.ts` ／ Expected: PASS
- [ ] **Step 5: Commit** — `feat(server): email hosts before completed tasks are removed`

---

### Task 8: Web のプランの画面と案内

**Files:**
- Create: `apps/web/src/components/PlanSettings.tsx`、`apps/web/src/lib/plan-limit.ts`、`e2e/plan-limits.spec.ts`
- Modify: `packages/api/src/plan.ts`、`packages/api/src/routers/index.ts`（`plan.status`）、`packages/api/src/services.ts`（`snapshot`）、`packages/shared/src/index.ts`（`Snapshot.plan`）、`packages/shared/src/plans.ts`、`apps/web/src/lib/api.ts`、`apps/web/src/App.tsx`、`apps/web/src/components/SettingsDialog.tsx`・`GoogleCalendarSettings.tsx`・`CompletedTaskHistory.tsx`・`TaskOverview.tsx`・`common.tsx`（アップロードのエラー）、`scripts/e2e-server.ts`
- Test: `tests/plans.test.ts`、`tests/web-plan-limit.test.ts`（新）

**Interfaces:**
- Produces（shared）:

```ts
export interface PlanStatus {
  plan: Plan; expiresAt: string | null; trial: boolean; willRenew: boolean;
  usage: { projects: number; recurring: number; storageBytes: number; storageLimitBytes: number; webViews: number; mobileViews: number };
}
// Snapshot に plan?: Plan を足す。切っている間は無い（古い保存データにも無い）。
export function viewLimit(plan: Plan | undefined): number; // undefined は 12
export function retentionDescription(plan: Plan | undefined): string;
export function retentionNotice(plan: Plan | undefined): string;
```

- Produces（API）: `plan.status(): Promise<PlanStatus | null>`（切っている間は `null`）
- Produces（Web）: `onPlanLimit(listener: (data: PlanLimitErrorData) => void): () => void`、`reportPlanLimit(error: unknown): void`

保存期間の文（`undefined` のときは今の文をそのまま返す）:
- description: `完了したタスクの保存期間は、プロジェクトにより半年または3年です`
- notice: `タスク保存期間は、プロジェクトにより完了から半年または3年です。期間を過ぎたタスクは、古い順にチーム全員の共有データから削除されます。`（見出しの `1年間保存` は `半年または3年保存`）

- [ ] **Step 1: 失敗するテストを書く**
  - `plan.status`: 切っている間は `null` で、`snapshot` に `plan` が無い。フリーの demo-owner は `usage.projects` が 3。プラスは `expiresAt` が入る。2 つの出どころがともに有効なら、期限が遅い方（期限なしが最優先）を返す
  - `tests/web-plan-limit.test.ts`: `planLimit` の `data` があるエラーだけ listener を呼ぶ、解除すると呼ばない、`viewLimit` と 2 つの文の入／切
  - `e2e/plan-limits.spec.ts`（`test.skip(process.env.E2E_PLAN_LIMITS !== "1")`）: demo-owner が 4 つ目のプロジェクトを作ると、上限の文と「プランを見る」が出て、押すとプランの画面が開く。プランの画面に `フリー`・`3 / 3`・`月 ¥480`・`年 ¥4,800` が出て、購入のボタンが無い。ビューが 4 件のとき「ビューを追加」で案内が出る。カレンダー連携の画面で ON にできない
- [ ] **Step 2: 失敗を確かめる** — Run: `bun run test tests/plans.test.ts tests/web-plan-limit.test.ts` ／ Expected: FAIL
- [ ] **Step 3: 実装する**
  - `api.ts` の `RPCLink` に `interceptors: [onError(reportPlanLimit)]`。`common.tsx` のアップロードは、応答の `data` を付けたエラーを投げて `reportPlanLimit` を呼ぶ。`errorMessage` は変えない（サーバーの文をそのまま出す）。
  - `App.tsx` で `onPlanLimit` を受け、`id: "plan-limit"` の toast を出す。`self`: `プラスにすると、上限を増やせます` と「プランを見る」（設定をプランの画面で開く）。`host`: `ホストがプラスにすると、上限が増えます`（ボタン無し）。`none`: 出さない。
  - `SettingsDialog` に `initialSection?: "plan"` と「プラン」の行を足す（アカウントの下。`snapshot.plan` があるときだけ）。`PlanSettings` は、今のプランと期限、使っている量と上限、2 つのプランの比較（保存期間はホストのプランで決まることも書く）、値段 `月 ¥480 ／ 年 ¥4,800（税込）` を出す。
  - 「ビューを追加」は、`viewLimit(snapshot.plan)` に達したら、フリーのときはメニューの代わりに `self` の案内を出し、12 件では今までどおり押せなくする。
  - カレンダーの画面は、`planAllowed` が `false` のとき `Googleカレンダー連携は、プラスで使えます` を出し、ON にする操作だけ止める（OFF にする操作は残す）。
  - 通知の `retention`: 見出しは `保存期間のお知らせ`、押すとプロジェクトを開く（チャットへは移さない）。
  - `e2e-server.ts` は、`E2E_PLAN_LIMITS=1` のとき `--var PLAN_LIMITS_ENABLED:true` を足す。
- [ ] **Step 4: 通ることを確かめる** — Run: `bun run test tests/plans.test.ts tests/web-plan-limit.test.ts` → PASS。Run: `bun run build && E2E_PLAN_LIMITS=1 bunx playwright test e2e/plan-limits.spec.ts` → PASS。Run: `bunx playwright test e2e/storage-usage.spec.ts e2e/completed-history.spec.ts e2e/summary-details.spec.ts e2e/summary-cards.spec.ts e2e/google-calendar-settings.spec.ts e2e/view-scope.spec.ts` → PASS（切っている間の画面が今のまま）
- [ ] **Step 5: 画面を見て確かめる** — 組み込みのブラウザで、プランの画面と案内を、PC 幅とスマホ幅、明るい表示と暗い表示で見る。
- [ ] **Step 6: Commit** — `feat(web): add the plan screen and limit prompts`

---

### Task 9: アプリ（iOS・Android）の表示

**Files:**
- Modify: `apps/native/src/app/index.tsx`（ビューの追加、通知）、`apps/native/src/app/widgets.tsx`、`apps/native/src/app/google-calendar.tsx`、`apps/native/src/lib/widgets-data.ts`、`apps/native/src/components/CompletedTaskHistory.tsx`・`TaskCollectionSheet.tsx`
- Test: `tests/native-widget-data.test.ts`、`tests/native-plan-copy.test.ts`（新）

**Interfaces:**
- Consumes: `snapshot.plan`、`viewLimit`、`retentionDescription`、`retentionNotice`、`locked`、`planAllowed`

- [ ] **Step 1: 失敗するテストを書く**
  - `locked の表示枠は、名前やプロジェクト名を付けず「プラスで使えます」と出す`: `widgetPayload(widgetDisplayData(...))` の `title` が `プラスで使えます`、`name` が `""`、`tasks` が `[]`
  - `古いサーバーの応答（locked が無い）でも、今までどおり表示する`
  - `tests/native-plan-copy.test.ts`: `apps/native/src` に `¥`・`プランを見る`・`プラスにすると` が無いこと（購入の案内を誤って入れないため）
- [ ] **Step 2: 失敗を確かめる** — Run: `bun run test tests/native-widget-data.test.ts tests/native-plan-copy.test.ts` ／ Expected: 1 つ目が FAIL（3 つ目は初めから通る。後の変更を見張るためのもの）
- [ ] **Step 3: 実装する**
  - ビューの追加のボタンは `viewLimit(snapshot.plan)` 未満のときだけ出す（今の 12 件の扱いと同じ）。
  - ウィジェットの設定で `locked` の枠は、今の設定を見せたまま、保存を止めて `この表示枠は、今のプランでは使えません` と出す。
  - カレンダーは `planAllowed` が `false` のとき `Googleカレンダー連携は、今のプランでは使えません` を出し、ON にする操作だけ止める。
  - 通知の `retention` は、プロジェクトを開くだけにする。保存期間の文は shared の関数に替える。
  - ネイティブのコード（Kotlin・Swift）は変えない。
- [ ] **Step 4: 通ることを確かめる** — Run: `bun run test tests/native-widget-data.test.ts tests/native-plan-copy.test.ts && bun run check-types && bun run build:native` ／ Expected: PASS
- [ ] **Step 5: iOS のシミュレーターで見る** — 切り替えを入れたローカルのサーバーにつなぎ、ウィジェットの設定・カレンダー連携・ビューの追加・完了履歴を見る。つなげないときは、理由を PR に書く。
- [ ] **Step 6: Commit** — `feat(native): show plan limits without purchase prompts`

---

### Task 10: 文書と全体の確認

**Files:**
- Modify: `docs/OPERATIONS.md`、`docs/STATUS.md`、`CLAUDE.md`

- [ ] **Step 1: 3 年分の量を測る** — 手元の SQLite に、実際のスキーマ（索引込み）で、説明文 200 文字の完了したタスクを 10 万件入れ、1 件あたりのバイト数を出す。1 人 1 日 5 件として、10GB に届くプラスとフリーの人数を計算する。
- [ ] **Step 2: `docs/OPERATIONS.md` に書く** — 切り替えの入れ方と順番（持ち主にプラスを付ける → 事前の知らせ → 入れる）、切ったときの動き、`bun run plan` の使い方、`storage_limits` の行がプラスの 10GiB より優先されること、保存期間と猶予の仕組み、Step 1 の結果と、D1 が 5GB を超えたら対策を考えること。「プライバシーポリシーに書いた保存期間」には、切り替えを入れる PR で「1 年」を直すと書く。
- [ ] **Step 3: `CLAUDE.md` のレビューの説明を直す** — `~/Desktop/Crelo/全体/templates/repo-CLAUDE.md` に合わせ、3 組（Gemini・GPT・SWE-2）と今のモデル名にする。単体テストの回し方の節は残す。
- [ ] **Step 4: 全体を確かめる** — Run: `bun run lint && bun run check-types && bun run build && bun run build:native && bun run test` ／ Expected: すべて成功。Run: `bun run test:e2e:only` ／ Expected: すべて成功（`plan-limits.spec.ts` は skip）
- [ ] **Step 5: Commit** — `docs: describe plan limits, grants and retention`
- [ ] **Step 6: PR を出す** — `/code-review` → 指摘に対応 → push → `gh pr create`（日本語。実行したテストと E2E の結果、切り替えは切ったままであること、本番のマイグレーション 0029 が要ることを書く）。そのあとは `CLAUDE.md` の流れに従う。
