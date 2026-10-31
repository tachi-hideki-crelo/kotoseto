# ホストの譲渡と退会 実装計画（PR 3/4）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** プロジェクトのホストを他のメンバーに譲れるようにし、Web とアプリから本人が退会できるようにする（ストア審査の「アカウント削除」の要件）。

**Architecture:** マイグレーション 0025 で `user.deleted_at` を足す。サーバーは `packages/api/src/account.ts`（新規）に退会の準備と実行を、`packages/api/src/projects.ts` にホストの譲渡を置く。プロジェクトの削除と退出の SQL は、プロジェクト ID の一覧（`json_each(?)`）を受け取る形に切り出し、単体の削除・退出と退会の両方から使う。退会は 1 回の D1 バッチ（`atomic`）で行い、`user` の行は消さずに匿名にする。画面は Web（設定のダイアログ、`/account-deletion` の案内ページ）とアプリ（設定から開く画面）に足す。

**Tech Stack:** Cloudflare Workers、D1、R2、oRPC、Better Auth 1.7.5、drizzle（スキーマ定義のみ）、vitest＋Miniflare、Playwright、React、Expo

**Spec:** `docs/superpowers/specs/2026-10-29-store-readiness-design.md`（3章・4章）

## Global Constraints

- 退会の確認の文字列: `退会する`（完全一致。前後の空白は除く）。
- 匿名にした `user`: `name='退会したユーザー'`、`email='deleted-<user.id>@deleted.invalid'`、`image=NULL`、`email_verified=0`、`deleted_at=<Date.now()>`。
- `OWNER_EMAIL`（小文字にして比べる）のアカウントは退会できない。文言: `このアカウントはサービスの管理者のため、退会できません`。
- ホストの譲渡の通知: `kind='host'`、タイトル `<前のホストの名前>さんから、プロジェクト「<プロジェクト名>」のホストを引き継ぎました`、`event_key='host:<operationId>'`。表示名は Web とアプリで `ホストの引き継ぎ`、プッシュの本文は `プロジェクトのホストを引き継ぎました`。
- 決定と実際が食い違ったときの文言（`CONFLICT`）: `プロジェクトのメンバーが変わりました。退会の画面を開き直してください`。
- D1 は 1 文あたりのバインド変数が 100 個まで。プロジェクトの数に比例してバインド変数が増える文を作らない（プロジェクト ID の一覧は `JSON.stringify` した 1 個の値にし、`json_each(?)` で展開する）。
- 退会の処理は、既存の `atomic`（操作 ID による再送の重複防止）を使う。
- Apple のトークンの取り消しは PR4（Sign in with Apple）で足す。この PR では Google だけを取り消す。
- 画面の文言・ユーザーに見える文章は日本語。コード・識別子・コミットメッセージは英語。
- 本番への反映は `bun run db:migrate:remote`（0025）の後にマージ・デプロイする。

## Review Focus

- 退会する人が、ほかの人のプロジェクトで担当していたタスク・作った定期タスク・送った招待: 担当は外れ、定期タスクは止まり、未使用の招待は取り消され、投稿とタスクと添付は残ること（Task 4）。
- 準備のあとで、自分だけのプロジェクトに誰かが参加した／譲る相手が退出した: 何も消さずに `CONFLICT` を返すこと（Task 4）。
- たくさんのプロジェクト（120 件）を持つ人の退会: バインド変数の上限で失敗しないこと（Task 4）。
- 退会したあとに残った古いクッキー・開発用のセッション切り替え: どちらでもアプリのデータに入れないこと（Task 1）。
- 退会した人を相手にした、ほかの人の「ともだち」の行: `contact_user_id` が外れ、メールアドレスで招待し直せること（Task 4）。

## 決定（Rulings）

計画を書く中で、設計書に無い・設計書と食い違う点を、次のように決めた。

1. **ともだちの行**: 設計書は「相手の行の `contact_user_id` は外部キーで NULL になる」としているが、`user` の行を消さないので外部キーは働かない。`UPDATE friends SET contact_user_id=NULL WHERE contact_user_id=?` を明示して流す。
2. **招待の送り主の名前**: `invitations.inviter_name` に名前が残るので、`inviter_id` が退会者の行は `退会したユーザー` に書き換える。
3. **`operations` の行**: 過去の操作の結果（名前などを含みうる）を消す。ただし退会の操作そのものの行は残す（`DELETE FROM operations WHERE user_id=? AND id<>?`）。
4. **退会の再送**: 退会が済むとセッションが消えるので、同じ操作 ID で再送しても `UNAUTHORIZED` になる。画面は「退会が済んだかどうか分からない」状態を作らないよう、応答が来たら成功として扱い、通信が失敗したときは「通信を確認して、もう一度お試しください。ログイン画面に戻った場合は、退会は完了しています」と出す。
5. **未確認アカウントの自動削除**（`cleanupUnconfirmedUsers`）: 匿名にした行のうち、参照の無いものはこの処理で物理削除されうる。個人情報はもう無いので、そのままでよい（テストで、参照が残る行は消えないことだけ確かめる）。
6. **E2E 用の利用者**: ほかの E2E を壊さないよう、退会の E2E 専用の利用者 `demo-leaver`（`leaver@example.test`）を `scripts/seed.sql` と `DEV_USER_IDS` に足す。
7. **ホストの譲渡の通知**: 画面内の通知に加え、既存のプッシュの仕組みが未読の通知を拾うので、プッシュの本文にも `host` の分岐を足す。
8. **iOS のブランチ（`feat/ios-app`）との重なり**: `apps/native/src/app/settings.tsx` と `apps/native/src/app/project/[id].tsx` は iOS の作業でも変わっている。アプリの変更は新しいファイル（`account-deletion.tsx`）に寄せ、既存の 2 ファイルへの変更は「行を 1 つ足す」「ボタンと確認を足す」に留める。

---

### Task 1: マイグレーション 0025（`user.deleted_at`）と、退会者を入れない確認

**Files:**
- Create: `packages/db/migrations/0025_account_deletion.sql`
- Modify: `packages/db/src/schema/auth.ts`（`user` に `deletedAt: integer("deleted_at", { mode: "timestamp_ms" })`）
- Generate: `bun run db:generate` の差分（`packages/db/src/migrations/<ts>_account_deletion/`）
- Modify: `apps/server/src/security.ts`（`getIdentity` の本番と開発の両方の経路、`DEV_USER_IDS` に `demo-leaver`）
- Modify: `packages/auth/src/index.ts`（`hooks.before` の確認済みセッションの SELECT）
- Modify: `apps/server/src/security.ts:28`（WebSocket の接続の再確認の SELECT）
- Modify: `scripts/seed.sql`（`demo-leaver`、`leaver@example.test`、名前 `退会テスト用`、`email_verified=1`。`workspace-main` のメンバーにする）
- Modify: `tests/integration.test.ts` などマイグレーションの一覧を手で持つテスト（`grep -l "0024_storage_limits.sql" tests` で探し、0025 を足す）
- Create: `tests/account-deletion.test.ts`（Miniflare の準備は `tests/project-lifecycle.test.ts:79-111` と同じ）

**Interfaces:**
- Produces: 列 `user.deleted_at INTEGER`（NULL なら有効）。drizzle の `user.deletedAt`。

- [ ] **Step 1: 失敗するテストを書く**

```ts
describe("deleted accounts", () => {
  it("rejects a deleted user's dev session", async () => {
    await db.prepare("UPDATE user SET deleted_at=? WHERE id='demo-leaver'").bind(Date.now()).run();
    await expect(client("demo-leaver").snapshot()).rejects.toMatchObject({ status: 401 });
    await db.prepare("UPDATE user SET deleted_at=NULL WHERE id='demo-leaver'").run();
    expect((await client("demo-leaver").snapshot()).workspace?.id).toBe("workspace-main");
  });
});
```

- [ ] **Step 2:** `bun run --cwd apps/server build && bunx vitest run tests/account-deletion.test.ts` → FAIL（列が無い）

- [ ] **Step 3: 実装**
  - `0025_account_deletion.sql`: `ALTER TABLE \`user\` ADD \`deleted_at\` integer;`
  - `getIdentity`: 開発の経路の利用者の SELECT と、本番の経路の確認済みセッションの SELECT（`security.ts:79`）に `deleted_at IS NULL` の条件を足す（本番は `JOIN user u ON u.id=session.user_id`）。
  - `security.ts:28` と `packages/auth/src/index.ts` の確認済みセッションの SELECT にも、同じ条件を足す。

- [ ] **Step 4:** テストが通る。`bunx vitest run` 全体も通る。

- [ ] **Step 5: Commit** `feat: add user.deleted_at and refuse deleted accounts`

---

### Task 2: ホストの譲渡の API と通知の種類 `host`

**Files:**
- Modify: `packages/api/src/projects.ts`（`transferHost` を追加）
- Modify: `packages/api/src/routers/index.ts`（`projects.transferHost`）
- Modify: `packages/shared/src/index.ts:470`（通知の `kind` に `"host"`）
- Modify: `apps/server/src/push.ts:7,218`（型と本文）
- Modify: `apps/web/src/App.tsx:1468`（`ホストの引き継ぎ`。押したら、そのプロジェクトを開く）
- Modify: `apps/native/src/app/index.tsx:1197`（`host: "ホストの引き継ぎ"`。押したら、そのプロジェクトを開く）
- Test: `tests/project-lifecycle.test.ts`（`describe("host transfer")` を足す）

**Interfaces:**
- Produces: `transferHost(ctx, input: { projectId: string; userId: string; operationId: string }): Promise<{ projectId: string; hostId: string }>`。ルーター `projects.transferHost`（入力は `operationSchema.extend({ projectId: idSchema, userId: idSchema })`、`runService` の名前は `"project.transferHost"`）。
- Produces: `transferStatements(ctx, projectId: string, toUserId: string, operationId: string): D1PreparedStatement[]`（Task 4 が流用する。前のホストの名前とプロジェクト名は SQL の中で読む）。
- Produces: `transferGuard(ctx, projectId: string, toUserId: string): { query: string; values: unknown[] }`（`projectHostGuard` ＋ 相手がメンバーであること）。

- [ ] **Step 1: 失敗するテストを書く**

```ts
describe("host transfer", () => {
  it("only the host can transfer, only to another member, and the old host stays admin", async () => {
    const { id } = await owner.projects.create({ workspaceId: "workspace-main", name: "譲渡", color: "#62866b", operationId: op() });
    // demo-member joins through an invitation link (see invite() in tests/open-registration.test.ts)
    await expect(member.projects.transferHost({ projectId: id, userId: "demo-member", operationId: op() })).rejects.toMatchObject({ status: 403 });
    await expect(owner.projects.transferHost({ projectId: id, userId: "demo-outsider", operationId: op() })).rejects.toMatchObject({ status: 404 });
    await expect(owner.projects.transferHost({ projectId: id, userId: "demo-owner", operationId: op() })).rejects.toMatchObject({ status: 400 });
    const operationId = op();
    expect(await owner.projects.transferHost({ projectId: id, userId: "demo-member", operationId })).toEqual({ projectId: id, hostId: "demo-member" });
    expect(await owner.projects.transferHost({ projectId: id, userId: "demo-member", operationId })).toEqual({ projectId: id, hostId: "demo-member" });
    const roles = await db.prepare("SELECT user_id AS u, role FROM project_members WHERE project_id=? ORDER BY user_id").bind(id).all();
    expect(roles.results).toEqual([{ u: "demo-member", role: "admin" }, { u: "demo-owner", role: "admin" }]);
    const notice = await db.prepare("SELECT kind,title FROM notifications WHERE user_id='demo-member' AND event_key=?").bind(`host:${operationId}`).first();
    expect(notice).toEqual({ kind: "host", title: "立 秀樹さんから、プロジェクト「譲渡」のホストを引き継ぎました" });
    await expect(owner.projects.transferHost({ projectId: id, userId: "demo-member", operationId: op() })).rejects.toMatchObject({ status: 403 });
  });
  it("its batch guard no longer holds once the target has left", async () => {
    // transferGuard is evaluated inside the batch; a target that left between the pre-check and the batch makes it 0.
    const guard = transferGuard({ env: { DB: db }, user: { id: "demo-owner" } } as unknown as Context, id, "demo-member");
    expect(await db.prepare(`SELECT (${guard.query}) AS ok`).bind(...guard.values).first()).toEqual({ ok: 1 });
    await db.prepare("DELETE FROM project_members WHERE project_id=? AND user_id='demo-member'").bind(id).run();
    expect(await db.prepare(`SELECT (${guard.query}) AS ok`).bind(...guard.values).first()).toEqual({ ok: 0 });
  });
});
```

2 つ目のテストの `id` は、譲渡前の新しいプロジェクト（`demo-member` が参加済み）を作って使う。

- [ ] **Step 2:** FAIL を確かめる。

- [ ] **Step 3: 実装**
  - 事前の確認: `replayOperation`、`projectHost(ctx, projectId)`、自分自身なら `BAD_REQUEST`（`自分自身にはホストを譲れません`）、相手がメンバーでなければ `NOT_FOUND`（`このメンバーはすでにプロジェクトから離れています`）。
  - guard: `transferGuard`。
  - `transferStatements` の 3 文: `UPDATE projects SET host_id=? WHERE id=?`、`UPDATE project_members SET role='admin' WHERE project_id=? AND user_id=?`、`INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) SELECT ?,?,p.id,'host',(SELECT name FROM user WHERE id=?)||'さんから、プロジェクト「'||p.name||'」のホストを引き継ぎました','host:'||?,? FROM projects p WHERE p.id=?`。
  - 完了後に `notify(ctx, projectId)` と `notify(ctx, \`user:${toUserId}\`)`。
  - 容量の上限は確かめない（設計書 3章）。

- [ ] **Step 4:** テストが通る。`bun run check-types` が通る（Web とアプリの通知の表示が `host` を扱っていること）。

- [ ] **Step 5: Commit** `feat: let a project host hand the host role to another member`

---

### Task 3: プロジェクトの削除と退出の SQL を、ID の一覧で動く形に切り出す

振る舞いは変えない。Task 4 で、たくさんのプロジェクトを 1 回のバッチで扱うための準備。

**Files:**
- Modify: `packages/api/src/projects.ts:419-560`

**Interfaces:**
- Produces: `projectDeletionStatements(ctx, projectIds: string[], now: string): D1PreparedStatement[]` — `deleteProject` の 11 文を、`project_id IN (SELECT value FROM json_each(?))` の形にしたもの（バインドは `JSON.stringify(projectIds)`）。
- Produces: `departureStatements(ctx, projectIds: string[], userId: string): D1PreparedStatement[]` — 今の 6 文を同じ形にしたもの。**最初の文は今までどおり `project_members` の DELETE のまま**にする（`removeMember` と `leaveProject` は `checkAffectedAfterFirst` で、最初の文の `changes()` を確かめているため）。
- 既存の呼び出しは `[projectId]` を渡す。

- [ ] **Step 1:** 既存のテスト（`tests/project-lifecycle.test.ts`、`tests/integration.test.ts`、`tests/open-registration.test.ts`）が通ることを先に確かめる。
- [ ] **Step 2:** 切り出す。どちらの関数も、`projectIds` の長さによらずバインド変数の数が一定であること。
- [ ] **Step 3:** 同じテストがすべて通る。
- [ ] **Step 4: Commit** `refactor: run project deletion and departure over a list of projects`

---

### Task 4: 退会の API（`account.prepareDeletion`、`account.delete`）

**Files:**
- Create: `packages/api/src/account.ts`
- Modify: `packages/api/src/routers/index.ts`（`account: { prepareDeletion, delete }`）
- Modify: `packages/shared/src/index.ts`（`accountDeletionInput` の zod スキーマと、`AccountDeletionPlan` の型）
- Test: `tests/account-deletion.test.ts`

**Interfaces:**
- Consumes: `transferStatements`（Task 2）、`projectDeletionStatements`・`departureStatements`（Task 3）。
- Produces（shared）:
  ```ts
  export type AccountDeletionPlan = {
    blocked: boolean; // OWNER_EMAIL のアカウント
    shared: { projectId: string; name: string; members: { id: string; name: string }[] }[]; // ホストで、ほかのメンバーもいる
    solo: { projectId: string; name: string }[]; // ホストで、自分だけ
  };
  export const accountDeletionInput: z.ZodType<{
    decisions: ({ projectId: string; action: "transfer"; userId: string } | { projectId: string; action: "delete" })[];
    confirmation: string;
    operationId: string;
  }>;
  ```
  `decisions` は最大 500 件。
- Produces（API）: `prepareDeletion(ctx): Promise<AccountDeletionPlan>`、`deleteAccount(ctx, input): Promise<{ deleted: true }>`。ルーターの名前は `account.prepareDeletion`（入力なし）と `account.delete`。

- [ ] **Step 1: 失敗するテストを書く**（`tests/account-deletion.test.ts` に足す）

利用者は `demo-leaver`。各テストの前に、`demo-leaver` がホストのプロジェクト（自分だけのもの・`demo-member` も参加しているもの 2 つ）と、`demo-owner` のプロジェクトへの参加（担当タスク・投稿・添付の行・自分が作った定期タスク・未使用の招待を持つ）を作る。参加は招待リンクの受け入れで行う（`tests/open-registration.test.ts` の `invite()` と同じやり方）。退会のテストは 1 人を消すので、`describe` ごとに Miniflare を作り直すか、テストの順番で状態を引き継ぐ。

```ts
it("returns shared and solo host projects", async () => {
  const plan = await leaver.account.prepareDeletion();
  expect(plan.blocked).toBe(false);
  expect(plan.shared.map((p) => p.projectId).sort()).toEqual([sharedA, sharedB].sort());
  expect(plan.shared[0].members.map((m) => m.id)).toEqual(["demo-member"]);
  expect(plan.solo.map((p) => p.projectId)).toEqual([solo]);
});
it("blocks the owner account", async () => {
  expect((await owner.account.prepareDeletion()).blocked).toBe(true);
  await expect(owner.account.delete({ decisions: [], confirmation: "退会する", operationId: op() })).rejects.toMatchObject({ status: 403 });
});
it("rejects a wrong confirmation and missing or extra decisions", async () => {
  await expect(leaver.account.delete({ decisions: all, confirmation: "退会", operationId: op() })).rejects.toMatchObject({ status: 400 });
  await expect(leaver.account.delete({ decisions: all.slice(1), confirmation: "退会する", operationId: op() })).rejects.toMatchObject({ status: 409 });
  await expect(leaver.account.delete({ decisions: [...all, { projectId: "project-web", action: "delete" }], confirmation: "退会する", operationId: op() })).rejects.toMatchObject({ status: 409 });
});
it("changes nothing when someone joins a solo project after preparing", async () => {
  // demo-member accepts a link to `solo`, then leaver deletes with the old plan → 409 and every row is intact
});
it("deletes the account", async () => {
  const result = await leaver.account.delete({ decisions: [{ projectId: sharedA, action: "transfer", userId: "demo-member" }, { projectId: sharedB, action: "delete" }], confirmation: " 退会する ", operationId: op() });
  expect(result).toEqual({ deleted: true });
  // sharedA: host demo-member, leaver not a member; sharedB and solo: gone (with tasks, messages, attachments → file_deletions)
  // demo-owner's project: leaver not a member, task assignee NULL, leaver's message and attachment rows remain,
  //   leaver's recurring task inactive, leaver's pending invitation revoked, invitations.inviter_name='退会したユーザー'
  // user row: name/email/image/email_verified/deleted_at as in Global Constraints
  // no rows left for leaver in: session, account, verification, personal_notes, page_layouts, mobile_page_layouts,
  //   widget_slots, notifications, push_devices, friends(user_id), user_profiles, profile_avatars (object keys in file_deletions),
  //   google_calendar_connections, google_calendar_events, workspace_members, storage_limits, operations (except this one)
  // friends rows of others with contact_user_id=leaver → NULL
  // PRAGMA foreign_key_check returns no rows
  await expect(leaver.snapshot()).rejects.toMatchObject({ status: 401 });
});
it("lets the same email register again", async () => {
  // POST /api/auth/sign-up/email with leaver@example.test succeeds (AUTH_EMAIL_ENABLED off in this test env is fine:
  // assert the user row with that email is new and deleted_at IS NULL)
});
it("handles 120 host projects in one batch", async () => {
  // a fresh user hosts 120 solo projects and 1 shared one; delete succeeds
});
it("keeps an anonymized row that is still referenced through the unconfirmed-user cleanup", async () => {
  // run cleanupUnconfirmedUsers(env, far future) and assert the row with a remaining message still exists
});
```

コメントの部分は、上の期待どおりに `expect` を書く。

- [ ] **Step 2:** FAIL を確かめる。

- [ ] **Step 3: 実装**（`packages/api/src/account.ts`）
  - `prepareDeletion`: ホストのプロジェクトは `projectHostSql = ?` で探す（`projects p` のエイリアス）。
  - `deleteAccount` の事前の確認:
    1. `replayOperation`（kind `"account.delete"`）。
    2. 持ち主なら `FORBIDDEN`（Global Constraints の文言）。
    3. `confirmation.trim() !== "退会する"` なら `BAD_REQUEST`（`確認のため「退会する」と入力してください`）。
    4. 今の `prepareDeletion` と照らし、`shared` の全プロジェクトにちょうど 1 つずつ決定があり、それ以外の決定が無く、譲る相手がそのプロジェクトのメンバー（自分以外）であること。違えば `CONFLICT`。
  - 集合（どれも `JSON.stringify` した 1 個の値）:
    - `transfers`: `[{ projectId, userId }]`
    - `deletions`: 削除を選んだもの ＋ `solo`
    - `departures`: 自分が参加している全プロジェクトから `deletions` を除いたもの（譲るものも含む）
  - guard（`atomic` の第 4 引数。`json_each` で書く）:
    - 自分がホストで、ほかのメンバーもいるプロジェクトが、すべて `transfers` か削除の決定に入っている。
    - `transfers` と `deletions` のすべてで、ホストが自分。
    - `solo` のすべてで、自分以外のメンバーがいない。
    - `transfers` の相手が、すべてそのプロジェクトのメンバー。
    - 自分が参加しているプロジェクトが、`departures ∪ deletions` とちょうど一致する。
  - ログインの許可の取り消し（バッチの前、失敗しても続ける）: `account` の Google の行の `refresh_token`（なければ `access_token`）を、`better-auth/crypto` の `symmetricDecrypt({ key: env.BETTER_AUTH_SECRET, data })` で戻し（Better Auth 1.7.5 の `encryptOAuthTokens` の実装と同じ関数か、`node_modules/better-auth` で確かめる。戻せなければ値をそのまま使う）、`https://oauth2.googleapis.com/revoke` に `token=<値>` を `application/x-www-form-urlencoded` で POST する。5 秒で打ち切る。失敗したら `console.warn(JSON.stringify({ event: "token_revoke_failed", provider: "google" }))`（値やエラーの本文は出さない）。
  - バッチの文（この順）:
    1. 各 `transfers` に `transferStatements`（`transfers` の数だけ並ぶ。1 件あたりのバインド変数は一定）
    2. `projectDeletionStatements(ctx, deletions, now)`
    3. `departureStatements(ctx, departures, userId)`
    4. 個人のデータの削除（設計書 4章の一覧 ＋ 決定 1〜3）。アイコンの R2 の実体は `INSERT INTO file_deletions(object_key,created_at,size) SELECT object_key,?,size FROM profile_avatars WHERE user_id=? ON CONFLICT(object_key) DO NOTHING` のあとに行を消す。`user_profiles` は `profile_avatars` より先に消す。`verification` は `identifier=<元のメールアドレス> OR value=<user.id>` を消す（Better Auth の再設定用の行の形を確かめ、テストで再設定の行が残らないことを見る）。`session` を消すと `login_confirmation_challenges` は連鎖で消える。`project_completion_preferences`・`task_completion_preferences`・`chat_read_states` は、`project_members` の行が消えると連鎖で消える（テストで 0 行を確かめる）。
    5. `user` を匿名にする（Global Constraints）。
  - 完了後: 影響したプロジェクト（`transfers`・`deletions`・`departures`）すべてに `notify(ctx, projectId)`、それらのメンバーと自分に `notify(ctx, \`user:${id}\`)`。
  - ログ: `console.warn(JSON.stringify({ event: "account_deleted" }))`（ID やメールアドレスは出さない）。

- [ ] **Step 4:** テストが通る。`bunx vitest run` 全体が通る。

- [ ] **Step 5: Commit** `feat: let users delete their account`

---

### Task 5: Web の画面（ホストの譲渡、退会、案内ページ）と E2E

**Files:**
- Modify: `apps/web/src/components/ProjectDialog.tsx`（メンバーの行に「ホストを譲る」。`action.kind` に `"transfer"`）
- Create: `apps/web/src/components/AccountDeletionDialog.tsx`
- Modify: `apps/web/src/components/SettingsDialog.tsx`（「アカウント」の下に「退会」の行）
- Modify: `apps/web/src/App.tsx`（ダイアログを開く。完了後は `logout` と同じ後始末をして `/` へ。サインアウトの失敗は無視する）
- Create: `apps/web/src/components/AccountDeletionInfo.tsx`
- Modify: `apps/web/src/main.tsx`（`/account-deletion` のルート。ログイン不要）
- Create: `e2e/account-deletion.spec.ts`、`e2e/host-transfer.spec.ts`
- Create: `packages/shared/src/account-deletion.ts`（画面の段の進み方の純粋な関数。Web とアプリの両方から使う）
- Create: `tests/account-deletion-steps.test.ts`

**Interfaces:**
- Consumes: `api.projects.transferHost`、`api.account.prepareDeletion`、`api.account.delete`。
- Produces: `canContinue(plan: AccountDeletionPlan, choices: Record<string, { action: "transfer"; userId: string } | { action: "delete" } | undefined>): boolean`（`shared` の全プロジェクトが選ばれ、譲る相手がそのプロジェクトのメンバー）、`confirmationMatches(text: string): boolean`（前後の空白を除いて `退会する`）、`decisionsFrom(plan, choices)`（`accountDeletionInput` の `decisions`）。

- [ ] **Step 0:** 上の 3 つの関数のテストを `tests/account-deletion-steps.test.ts` に書き（未選択・一部選択・全部選択、メンバーでない相手、`" 退会する "`・`"退会"`）、FAIL → 実装 → PASS。

- [ ] **Step 1: E2E を先に書く**
  - `host-transfer.spec.ts`: `demo-owner` で新しいプロジェクトを作り、`demo-member` を招待リンクで参加させる → 設定でメンバーの「ホストを譲る」→ 確認ダイアログ `「佐藤 美咲」にホストを譲りますか？` → 「譲る」→ 一覧で `佐藤 美咲` が「ホスト」になり、自分の行の「追放」ボタンが出ない。`demo-member` に切り替えると、通知に「ホストの引き継ぎ」が出る。
  - `account-deletion.spec.ts`: `demo-leaver` で、自分だけのプロジェクトと、`demo-member` が参加したプロジェクト 2 つを作る → 設定 → 退会 → 1 つ目は「佐藤 美咲に譲る」、2 つ目は「削除する」を選ぶ（選び終えるまで「次へ」が押せない）→ 確認の画面に消えるもの・残るもの・Google カレンダー・バックアップの注意が出る → 「退会する」と入力するまで確定のボタンが押せない → 確定 → ログイン画面に戻る。`demo-member` に切り替えると、譲られたプロジェクトが残り、削除したものは無い。
  - `/account-deletion` をログインせずに開くと、退会の手順の案内と「ログインして退会する」のリンク（`/?settings=account-deletion`。ログイン後に設定の退会を開く。`SettingsDialog.tsx:55` の `settings=google-calendar` と同じ仕組み）が出る。
- [ ] **Step 2:** `bun run test:e2e:only e2e/host-transfer.spec.ts e2e/account-deletion.spec.ts` → FAIL
- [ ] **Step 3: 実装**
  - 退会のダイアログは 3 段（ホストのプロジェクト → 確認 → 確定）。設計書 4章の文言をそのまま使う。`plan.blocked` のときは理由だけを出す。
  - `CONFLICT` が返ったら、準備をやり直して 1 段目に戻し、その文言を出す。
  - 通信の失敗の文言は決定 4。
  - 案内ページは、設計書 4章の内容（手順、消えるもの・残るもの、Google カレンダーの専用カレンダー、バックアップの約35日）を静的に書く。
- [ ] **Step 4:** 2 つの E2E と、既存の `e2e/project-lifecycle.spec.ts`・`e2e/settings-profile-navigation.spec.ts`・`e2e/storage-usage.spec.ts` が通る。`bun run check-types` と `bun run lint` が通る。
- [ ] **Step 5: Commit** `feat(web): host transfer, account deletion and the deletion info page`

---

### Task 6: アプリの画面（ホストの譲渡、退会）

**Files:**
- Modify: `apps/native/src/app/project/[id].tsx`（メンバーの行に「ホストを譲る」。`action.kind` に `"transfer"`。既存の `ConfirmActionSheet` を使う）
- Create: `apps/native/src/app/account-deletion.tsx`
- Modify: `apps/native/src/app/settings.tsx`（「アカウント」に「退会」の行を 1 つ足す）
- Modify: `apps/native/src/lib/workspace.tsx`（`forgetAccount()`: `logout` と同じ後始末をし、`authClient.signOut()` の失敗を無視する。サインアウトに失敗しても、端末に残ったセッションのクッキーが消えることを確かめる。消えなければ Better Auth の Expo の保存先を直接消す）

**Interfaces:**
- Consumes: Task 4 の API と `AccountDeletionPlan`。
- Consumes: `packages/shared/src/account-deletion.ts`（Task 5）。

- [ ] **Step 1:** 実装する。画面の文言・段の進み方は Web と同じ（`CONFLICT` で 1 段目に戻る、決定 4 の通信失敗の文言）。完了したら `forgetAccount()` のあと、ログイン画面へ戻す。
- [ ] **Step 2:** `bun run check-types`、`bun run lint`、`bunx vitest run`、アプリの JavaScript の書き出し（`docs/MOBILE.md` の確認の手順）が通る。
- [ ] **Step 3:** iOS シミュレーターか Android エミュレーターで、退会とホストの譲渡を 1 回ずつ通す（ローカルのサーバーに向ける）。動かせないときは、その理由を PR に書く。
- [ ] **Step 4: Commit** `feat(native): host transfer and account deletion`

---

### Task 7: 文書と PR

**Files:**
- Modify: `docs/OPERATIONS.md`（退会の仕組み、消えるもの・残るもの、バックアップから消えるまで最長約35日、`token_revoke_failed`・`account_deleted` のログ、Google Play の「データ削除」欄に `https://kotoseto.com/account-deletion` を登録すること）
- Modify: `docs/STATUS.md`（0025 と、本番ではデプロイの前に `bun run db:migrate:remote`）

- [ ] **Step 1:** 文書を直す。
- [ ] **Step 2:** `bun run ci:build` が通る。
- [ ] **Step 3:** `/code-review` の指摘に対応してから push し、PR を作る。PR の説明に、実行した E2E と結果、アプリの確認の結果、「本番ではマージの前に `bun run db:migrate:remote` を実行する」を書く。
- [ ] **Step 4: Commit** `docs: document account deletion and host transfer`
