# 添付容量のホスト別上限 実装計画（PR 2/4）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 添付の容量を「ホストが持つ全プロジェクトの合計」で数え、ホストごとの上限（既定 1GiB）と、アプリ全体の安全上限を守る。

**Architecture:** 新しい表 `storage_limits` と、`projects.host_id` の補完と索引をマイグレーション 0023 で入れる。上限の SQL と使用量の取得は `packages/api/src/storage.ts` にまとめ、アップロードの予約の INSERT（`apps/server/src/files.ts`）の条件と、新しい API `storage.usage` の両方から使う。Web とアプリの設定画面に使用量を出す。

**Tech Stack:** Cloudflare Workers、D1、R2、oRPC、drizzle（スキーマ定義のみ）、vitest＋Miniflare、Playwright、React、Expo

**Spec:** `docs/superpowers/specs/2026-10-29-store-readiness-design.md`（5章）

## Global Constraints

- 既定のホスト上限: `1073741824`（1GiB）。移行時の引き上げ: ホストとして 1GiB 以上使っている人には、`max(floor(使用量×1.5), 5368709120)`。
- アプリ全体の上限: 環境変数 `STORAGE_TOTAL_LIMIT_BYTES`。既定は `107374182400`（100GiB）。正の整数でない値は既定として扱う。
- アイコン（`profile_avatars`）はホストの容量に数えない。アプリ全体の合計には数える。
- 準備中（`ready=0`）の予約も数える。
- 上限の確認は、予約の INSERT 1文の中で行う（同時のアップロードでも超えないように）。
- 上限を超えても、今ある添付は消さない。
- 文言（そのまま使う）:
  - ホスト本人: `添付の容量が上限（<上限>）に達しています。不要な添付を削除してください`
  - メンバー: `このプロジェクトのホストの添付の容量が上限に達しています`
  - アプリ全体: `現在アップロードを受け付けられません。時間をおいてお試しください`（ログ `storage_total_limit`）
  - ホストが決まらない: `このプロジェクトはホストが決まっていないため、添付を追加できません`
  - 設定の表示: `<使用量> / <上限> 使用中（ホストのプロジェクトの合計）`
- 本番への反映は `bun run db:migrate:remote` の後に deploy（マイグレーションを先に流す）。

## Review Focus

- ホストを決められない古いプロジェクト（管理者が0人または2人以上）へのアップロード: 「ホストが決まっていない」文言で止まり、500 にならないこと（Task 3）。
- 上限ちょうどのサイズ: `使用量 + サイズ == 上限` は受け付け、1バイト超えたら拒否すること（Task 3）。
- 同じアップロード ID の再送: 上限に近い状態でも、予約済みの再送は今までどおり成功すること（`reuse` の経路。Task 3）。
- 添付の削除で容量が空くこと: 削除後の使用量が減り、次のアップロードが通ること（Task 3）。
- 使用量の表示の端数: 0 バイト、1MiB 未満、1GiB ちょうど、1.5GiB の表示（Task 2）。

---

### Task 1: マイグレーション 0023（`storage_limits`、`host_id` の補完、索引）

**Files:**
- Create: `packages/db/migrations/0023_storage_limits.sql`
- Modify: `packages/db/src/schema/app.ts`（`storageLimits` の表、`projects` に `index("project_host_idx").on(t.hostId)`）
- Modify: `tests/integration.test.ts:~195`（`beforeAll` のマイグレーションの一覧の最後に `0023_storage_limits.sql` を足す）
- Create: `tests/storage-limits.test.ts`（Miniflare の準備は `tests/project-lifecycle.test.ts:79-111` と同じ。ただしマイグレーションは 0022 まで → seed → このテストの古いデータ → 0023 の順に流す。バインディングに `STORAGE_TOTAL_LIMIT_BYTES: "1000000"` を入れる）

**Interfaces:**
- Produces: 表 `storage_limits(user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE, bytes INTEGER NOT NULL CHECK(bytes>0), updated_at TEXT NOT NULL)`。drizzle の `storageLimits`（`userId`、`bytes`、`updatedAt`）。索引 `project_host_idx`。

- [ ] **Step 1: 失敗するテストを書く**

0023 を流す前に、次を入れておく:
- 管理者が2人のプロジェクト `project-two-admins`
- `project-web` に `size=2147483648` の添付の行 `legacy-big`

```ts
describe("storage limit migration", () => {
  it("backfills hosts, keeps ambiguous projects hostless and raises heavy users' limits", async () => {
    const host = (id: string) => db.prepare("SELECT host_id AS h FROM projects WHERE id=?").bind(id).first<{ h: string | null }>();
    expect((await host("project-web"))?.h).toBe("demo-owner");
    expect((await host("project-private"))?.h).toBe("demo-outsider");
    expect((await host("project-two-admins"))?.h).toBeNull();
    expect(await db.prepare("SELECT user_id AS u, bytes FROM storage_limits").all()).toMatchObject({
      results: [{ u: "demo-owner", bytes: 5368709120 }],
    });
    await db.prepare("DELETE FROM attachments WHERE id='legacy-big'").run();
    await db.prepare("DELETE FROM storage_limits").run();
  });
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run --cwd apps/server build && bunx vitest run tests/storage-limits.test.ts`
Expected: FAIL（0023 が無い）

- [ ] **Step 3: マイグレーションとスキーマを書く**

`--> statement-breakpoint` で区切った次の4文:
1. `CREATE TABLE storage_limits ...`
2. `UPDATE projects SET host_id=(SELECT CASE WHEN COUNT(*)=1 THEN MAX(user_id) END FROM project_members WHERE project_id=projects.id AND role='admin') WHERE host_id IS NULL`
3. `CREATE INDEX project_host_idx ON projects(host_id)`
4. ホストごとの合計が 1073741824 以上の人を `INSERT INTO storage_limits ... SELECT p.host_id, MAX(CAST(SUM(a.size)*3/2 AS INTEGER), 5368709120), strftime('%Y-%m-%dT%H:%M:%fZ','now') ... GROUP BY p.host_id HAVING SUM(a.size)>=1073741824`

スキーマを直したら `bun run db:generate` を実行し、drizzle の差分（`packages/db/src/migrations/`）が上の表・索引と一致することを確かめる。

- [ ] **Step 4: 成功を確かめる**

Run: `bun run test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/db tests/storage-limits.test.ts tests/integration.test.ts
git commit -m "feat: add per-host storage limits table and backfill project hosts"
```

### Task 2: 容量の計算と `storage.usage` API

**Files:**
- Create: `packages/api/src/storage.ts`
- Create: `packages/shared/src/storage.ts`（`packages/shared/src/index.ts` から再エクスポート）
- Modify: `packages/api/src/context.ts`（`Env` に `STORAGE_TOTAL_LIMIT_BYTES?: string`）
- Modify: `packages/api/src/routers/index.ts`（`profile` の隣に `storage: { usage }`）
- Test: `tests/storage-limits.test.ts`、`tests/shared.test.ts`

**Interfaces:**
- Produces（`packages/api/src/storage.ts`）:
  - `DEFAULT_STORAGE_LIMIT_BYTES = 1073741824`
  - `storageTotalLimit(env: Pick<Env, "STORAGE_TOTAL_LIMIT_BYTES">): number`
  - `hostUsageSql`: ホストの ID を1つ受ける SQL 片（`(SELECT COALESCE(SUM(a.size),0) FROM attachments a JOIN projects p ON p.id=a.project_id WHERE p.host_id=?)`）
  - `hostLimitSql`: ホストの ID を1つ受ける SQL 片（`COALESCE((SELECT bytes FROM storage_limits WHERE user_id=?),1073741824)`）
  - `totalUsageSql`: 引数なしの SQL 片（attachments と profile_avatars の合計）
  - `storageUsage(ctx: Context): Promise<{ usedBytes: number; limitBytes: number }>`（ログイン中の人をホストとして数える）
  - `uploadBlock(ctx: Context, projectId: string, size: number): Promise<{ reason: "no_host" | "host_limit" | "total_limit"; isHost: boolean; limitBytes: number } | null>`
- Produces（`packages/shared/src/storage.ts`）: `formatStorageBytes(bytes: number): string`
- Produces（router）: `storage.usage()` → `{ usedBytes: number; limitBytes: number }`

- [ ] **Step 1: 失敗するテストを書く**

`tests/shared.test.ts`:

```ts
it("formats storage sizes for the settings screen", () => {
  expect(formatStorageBytes(0)).toBe("0MB");
  expect(formatStorageBytes(300 * 1024)).toBe("0.3MB");
  expect(formatStorageBytes(320 * 1024 * 1024)).toBe("320MB");
  expect(formatStorageBytes(1073741824)).toBe("1GB");
  expect(formatStorageBytes(1610612736)).toBe("1.5GB");
});
```

`tests/storage-limits.test.ts`:

```ts
describe("storage usage", () => {
  it("counts every attachment in projects the user hosts, including members' uploads", async () => {
    // demo-member が project-web（ホスト demo-owner）へ 1 件上げる
    expect(await owner.storage.usage()).toMatchObject({ limitBytes: 1073741824 });
    expect((await owner.storage.usage()).usedBytes).toBe(/* 上げたサイズ */);
    expect((await member.storage.usage()).usedBytes).toBe(0);
  });
  it("falls back to 100GiB when the total limit setting is missing or invalid", () => {
    expect(storageTotalLimit({})).toBe(107374182400);
    expect(storageTotalLimit({ STORAGE_TOTAL_LIMIT_BYTES: "-1" })).toBe(107374182400);
    expect(storageTotalLimit({ STORAGE_TOTAL_LIMIT_BYTES: "1000000" })).toBe(1000000);
  });
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run --cwd apps/server build && bunx vitest run tests/shared.test.ts tests/storage-limits.test.ts`
Expected: FAIL

- [ ] **Step 3: 実装する**

`formatStorageBytes` の規則:
- 1GiB 未満は MiB 単位で表示する。10MB 未満は小数1桁、それ以上は整数。
- 1GiB 以上は GiB 単位で小数1桁にする。
- どちらも末尾の `.0` は付けない（`0MB`、`1GB`）。

`uploadBlock` は、予約が失敗した後に呼ぶ。次の順で判定する。
1. ホストが NULL → `no_host`
2. ホストの使用量＋サイズが上限を超える → `host_limit`
3. 全体の使用量＋サイズが全体の上限を超える → `total_limit`
4. どれでもない → `null`

- [ ] **Step 4: 成功を確かめる**

Run: Step 2 と同じ
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/storage.ts packages/api/src/context.ts packages/api/src/routers/index.ts packages/shared/src tests/shared.test.ts tests/storage-limits.test.ts
git commit -m "feat: compute per-host storage usage and expose storage.usage"
```

### Task 3: アップロードの予約でホスト上限を守る

**Files:**
- Modify: `apps/server/src/files.ts:112-139`（予約の INSERT の条件と、失敗時の文言）
- Modify: `apps/server/src/profile-avatars.ts:72`（`5 * 1024 * 1024 * 1024` を `storageTotalLimit(ctx.env)` に）
- Modify: `apps/server/wrangler.jsonc`（`vars` に `"STORAGE_TOTAL_LIMIT_BYTES": "107374182400"`）
- Test: `tests/storage-limits.test.ts`

**Interfaces:**
- Consumes: Task 2 の `hostUsageSql`、`hostLimitSql`、`totalUsageSql`、`storageTotalLimit`、`uploadBlock`、`formatStorageBytes`

- [ ] **Step 1: 失敗するテストを書く**

アップロードは `tests/integration.test.ts:47-63` の `upload` と同じ形の関数で行う。本文は `"%PDF-1.7\n"` に続けて任意の長さ。

```ts
describe("per-host upload limits", () => {
  it("accepts an upload that exactly reaches the host limit and rejects one byte more", async () => {
    // storage_limits に demo-owner = (現在の使用量 + 100) を入れる
    expect((await upload(id(), "project-web", "demo-owner", pdf(100))).status).toBe(200);
    const over = await upload(id(), "project-web", "demo-owner", pdf(1));
    expect(over.status).toBe(403);
    expect(await over.text()).toContain("添付の容量が上限（");
  });
  it("charges a member's upload to the host and shows the member message", async () => {
    const res = await upload(id(), "project-web", "demo-member", pdf(1));
    expect(await res.text()).toContain("このプロジェクトのホストの添付の容量が上限に達しています");
  });
  it("replays an already reserved upload ID even when the host is at the limit", async () => {
    // 上限ぎりぎりで予約済みの ID を、同じ内容でもう一度送る → 200
  });
  it("frees space when an attachment is deleted", async () => {
    // 添付をタスクから外して削除の処理（tests/integration.test.ts の削除と同じ手順）→ usage が減り、次の upload が 200
  });
  it("blocks uploads to a project whose host cannot be determined", async () => {
    // project-two-admins の管理者として上げる → 403、「ホストが決まっていない」文言
  });
  it("enforces the total limit and logs it without blocking other checks", async () => {
    // storage_limits の demo-owner を大きくし、size=(1000000 − 現在の全体の合計) のダミー行を入れて全体をちょうど上限にする
    // → upload は 403、「現在アップロードを受け付けられません」。ダミー行を消す
  });
});
```

`storage_limits` を書き換えるテストは、終わったら元に戻す。

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run --cwd apps/server build && bunx vitest run tests/storage-limits.test.ts -t "per-host upload limits"`
Expected: FAIL

- [ ] **Step 3: 実装する**

予約の INSERT の `WHERE` を、次の条件の AND にする。
- 対象のプロジェクトのホストが NULL でない
- `hostUsageSql + size <= hostLimitSql`
- `totalUsageSql + size <= storageTotalLimit(env)`
- 今あるメンバーと削除待ちの条件

ホストの ID は `(SELECT host_id FROM projects WHERE id=?)` で埋める。

予約が失敗し、同時の再送でもないときは `uploadBlock` を呼んで文言を選ぶ。`null` のときは今の文言のままにする。`total_limit` のときは `console.error(JSON.stringify({ event: "storage_total_limit" }))` を出す。エラーコードは今までどおり `FORBIDDEN`。

- [ ] **Step 4: 成功を確かめる**

Run: `bun run test`
Expected: PASS（`tests/integration.test.ts` のアップロードのテストを含む）

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/files.ts apps/server/src/profile-avatars.ts apps/server/wrangler.jsonc tests/storage-limits.test.ts
git commit -m "feat: enforce per-host and total storage limits on upload"
```

### Task 4: 設定画面に使用量を出す

**Files:**
- Create: `apps/web/src/components/StorageUsageRow.tsx`
- Modify: `apps/web/src/components/SettingsDialog.tsx:85-91`（「アカウント」の「プロフィール」の下）
- Modify: `apps/native/src/app/settings.tsx:51-56`（同じ位置）
- Create: `e2e/storage-usage.spec.ts`
- Modify: `docs/OPERATIONS.md`（「容量と費用の確認」の節）、`docs/STATUS.md`（冒頭に節を足す）

**Interfaces:**
- Consumes: `api.storage.usage()`、`formatStorageBytes`
- Produces: Web は `role="group"` と `aria-label="添付の容量"` の行。押しても何も起きない。読み込み中は「読み込んでいます」、失敗したら「容量を読み込めませんでした」。データの取り方は `GoogleCalendarSettings.tsx` の `api` と `useEffect` の形に合わせる。アプリは `SettingsMenu.tsx` の見た目に合わせ、押せない行にする。

- [ ] **Step 1: 失敗する E2E を書く**

```ts
test("shows the attachment storage used by the host's projects", async ({ page }) => {
  await page.goto("/");
  const dialog = await openSettings(page);
  await expect(dialog.getByRole("group", { name: "添付の容量" })).toContainText("/ 1GB 使用中（ホストのプロジェクトの合計）");
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run build && bunx playwright test e2e/storage-usage.spec.ts`
Expected: FAIL

- [ ] **Step 3: Web とアプリの行を作り、文書を直す**

`docs/OPERATIONS.md` には次を書く。
- 上限を変える SQL（`INSERT INTO storage_limits ... ON CONFLICT(user_id) DO UPDATE`）
- `STORAGE_TOTAL_LIMIT_BYTES` の意味
- ログ `storage_total_limit` の見方

- [ ] **Step 4: 成功を確かめる**

Run: `bunx playwright test e2e/storage-usage.spec.ts && bun run lint && bun run check-types`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components apps/native/src/app/settings.tsx e2e/storage-usage.spec.ts docs/OPERATIONS.md docs/STATUS.md
git commit -m "feat: show attachment storage usage in settings"
```

### Task 5: 仕上げと PR

- [ ] **Step 1:** `bun run ci:build` が成功する。
- [ ] **Step 2:** `bun run test:e2e` が成功する。結果を PR の説明に書く。
- [ ] **Step 3:** `/code-review` の指摘に対応してから push し、PR を作る。PR の説明に「本番ではデプロイの前に `bun run db:migrate:remote` を実行する」と書く。
