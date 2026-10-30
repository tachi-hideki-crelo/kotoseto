# 登録の公開 実装計画（PR 1/4）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 招待が無くても誰でも登録・ログインしてプロジェクトを作れるようにし、審査用のアカウントでログインできるようにする。

**Architecture:** Better Auth の `user.create.before` から招待の確認を外し、`bootstrapOwner` を全員向けの `bootstrapWorkspace` に置き換える。招待リンク（トークン）での受け入れはメールアドレスの一致を求めない。審査用のアカウントは、セッション作成のフックで確認コードを省く。

**Tech Stack:** Cloudflare Workers、D1、Better Auth 1.7.5、oRPC、vitest＋Miniflare、React（Web）、Expo（アプリ）

**Spec:** `docs/superpowers/specs/2026-10-29-store-readiness-design.md`（1章「登録の公開」と2章「審査用のアカウント」）

## Global Constraints

- サーバーのテストは `apps/server/dist/index.js` を Miniflare で動かす。テストの前に `bun run --cwd apps/server build` が要る（`bun run test` が自動で行う）。
- 利用者に見える文言は日本語。コードとコミットメッセージは英語。
- 外部キーと CHECK 制約を壊さない（D1 は外部キーを強制する）。
- 書き込みは今までどおり `atomic` と `replayOperation` で行い、操作 ID による重複防止を保つ。
- 回数制限: `/sign-up/email` は 10 分に 5 回、`/sign-in/email` と `/sign-in/social` は 10 分に 20 回（同じ IP）。
- 審査用のアカウントは `REVIEW_ACCOUNT_EMAIL` の1件だけ。効くのは `/sign-in/email` だけで、Google と Apple には効かせない。

## Review Focus

- 招待した本人が自分の招待リンクを開いた場合: `friends` の `friend_not_self` 制約に当たって 500 にならず、何も消費しないこと（Task 3 のテストで確かめる）。
- すでにメンバーの人が、ほかの人宛ての招待リンクを開いた場合: 招待を消費せず、本来の相手が後から使えること（Task 3）。
- `workspace-main` がまだ無い環境で、持ち主より先に一般の人が開いた場合: エラーにならず、プロジェクトの作成だけができない状態になること（Task 2）。
- 審査用のメールアドレスの大文字・小文字の違い: 同じアドレスとして扱うこと（Task 4）。
- 403 の汎用文言: 「招待されたメールアドレスで」という古い案内が、どの画面にも残らないこと（Task 5）。

---

### Task 1: 招待なしの登録と回数制限

**Files:**
- Modify: `packages/auth/src/index.ts`（`databaseHooks.user.create.before`、`rateLimit`）
- Test: `tests/integration.test.ts`（`"enforces invite-only registration for both owner and invited emails"` を置き換える）

**Interfaces:**
- Produces: `createAuth(...).options.rateLimit.customRules` に3つの規則。`user.create.before` は招待を確かめない。

- [ ] **Step 1: 既存のテストを、次のテストに置き換える**

```ts
it("allows registration without an invitation and limits sign-up attempts", async () => {
  // createAuth と env の作り方は、置き換える前のテストと同じ
  const validateRegistration = auth.options.databaseHooks?.user?.create?.before;
  await expect(
    validateRegistration?.({ ...user, email: "uninvited@example.test" }),
  ).resolves.toHaveProperty("data");
  expect(auth.options.rateLimit?.customRules).toMatchObject({
    "/sign-up/email": { window: 600, max: 5 },
    "/sign-in/email": { window: 600, max: 20 },
    "/sign-in/social": { window: 600, max: 20 },
  });
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run --cwd apps/server build && bunx vitest run tests/integration.test.ts -t "allows registration without an invitation"`
Expected: FAIL（`FORBIDDEN` で拒否される）

- [ ] **Step 3: 実装する**

`user.create.before` を消す（`user` の `create` フックごと）。`rateLimit` に `customRules` を足す（`enabled`、`storage`、`window: 60`、`max: 60` はそのまま）。

- [ ] **Step 4: 成功を確かめる**

Run: Step 2 と同じ
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/auth/src/index.ts tests/integration.test.ts
git commit -m "feat: allow sign-up without an invitation and tighten auth rate limits"
```

### Task 2: 全員をワークスペースに入れる

**Files:**
- Modify: `packages/api/src/services.ts:264-287`（`bootstrapOwner` → `bootstrapWorkspace`、呼び出し元は `snapshot` の1か所）
- Modify: `scripts/seed.sql`（ワークスペースに入っていない開発用の利用者 `demo-newcomer` を足す）
- Modify: `apps/server/src/security.ts:57`（開発用の利用者の許可リストに `demo-newcomer` を足す）
- Create: `tests/open-registration.test.ts`（Miniflare の準備は `tests/project-lifecycle.test.ts:79-111` と同じ。全マイグレーションを `readdir` で順に流し、その後に seed）

**Interfaces:**
- Produces: `bootstrapWorkspace(ctx: Context): Promise<void>`。開発用の利用者 `demo-newcomer`（`newcomer@example.test`、名前「新しい利用者」、`email_verified=1`、ワークスペースもプロジェクトも無し）。

- [ ] **Step 1: 失敗するテストを書く**

```ts
describe("open registration workspace", () => {
  it("adds a newly registered user to the main workspace without exposing other projects", async () => {
    const snapshot = await newcomer.snapshot();
    expect(snapshot.workspace?.id).toBe("workspace-main");
    expect(snapshot.projects).toEqual([]);
    const { id } = await newcomer.projects.create({
      workspaceId: "workspace-main", name: "はじめてのプロジェクト",
      color: "#62866b", operationId: op(),
    });
    expect((await newcomer.snapshot()).projects.map((p) => p.id)).toEqual([id]);
    expect((await newcomer.snapshot()).people.map((p) => p.id)).toEqual(["demo-newcomer"]);
  });
  it("does nothing for a non-owner while the main workspace does not exist", async () => {
    const ctx = {
      env: { DB: emptyDb, OWNER_EMAIL: "owner@example.test" },
      user: { id: "first-user", email: "first@example.test" },
    } as unknown as Context;
    await expect(bootstrapWorkspace(ctx)).resolves.toBeUndefined();
    expect(
      (await emptyDb.prepare("SELECT COUNT(*) AS n FROM workspace_members").first<{ n: number }>())?.n,
    ).toBe(0);
  });
});
```

`emptyDb` は、同じ Miniflare に2つ目の D1（`d1Databases: ["DB", "EMPTY_DB"]`）を作り、マイグレーションだけを流して seed を入れないもの。

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run --cwd apps/server build && bunx vitest run tests/open-registration.test.ts`
Expected: FAIL（`snapshot.workspace` が null）

- [ ] **Step 3: 実装する**

持ち主は今までどおり `workspace-main` を作って入る。それ以外の人は `INSERT OR IGNORE INTO workspace_members(workspace_id,user_id) SELECT id,? FROM workspaces WHERE id='workspace-main'` だけを行う。

- [ ] **Step 4: 成功を確かめる**

Run: Step 2 と同じ。続けて `bun run test` で、seed の追加がほかのテストを壊していないことを確かめる。
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services.ts scripts/seed.sql apps/server/src/security.ts tests/open-registration.test.ts
git commit -m "feat: join every user to the main workspace on first load"
```

### Task 3: 招待リンクはメールアドレスが違っても受け入れる

**Files:**
- Modify: `packages/api/src/projects.ts:234-310`（`acceptInvitationRecord`）
- Modify: `tests/integration.test.ts:1421`（テスト名を `"binds invitations to expiry, and prevents removed members using their old invite"` にし、`outsider` が拒否される3行を消す）
- Test: `tests/open-registration.test.ts`

**Interfaces:**
- Consumes: Task 2 の `demo-newcomer`
- Produces: トークンでの受け入れはメールアドレスを確かめない。`acceptReceived`（ID での受け入れ）は今までどおり確かめる。

- [ ] **Step 1: 失敗するテストを書く**

```ts
describe("invitation links", () => {
  it("lets a signed-in user with a different email accept a link once", async () => {
    const project = await owner.projects.create({ workspaceId: "workspace-main", name: "リンク招待", color: "#62866b", operationId: op() });
    const invite = await owner.invitations.create({ projectId: project.id, email: "someone-else@example.test", operationId: op() });
    const token = new URL(invite.url).hash.slice(8);
    expect((await newcomer.invitations.accept({ token, operationId: op() })).projectId).toBe(project.id);
    await expect(outsider.invitations.accept({ token, operationId: op() })).rejects.toMatchObject({ status: 403 });
  });
  it("links the inviter's friend entry by the invited email", async () => {
    // friends に (id, user_id='demo-owner', email='friend-link@example.test', contact_user_id=NULL, created_at) を直接入れ、
    // 同じアドレス宛てに招待 → newcomer がリンクで受け入れる → その行の contact_user_id が 'demo-newcomer'
  });
  it("does not consume the link when the inviter or an existing member opens it", async () => {
    // owner が自分の招待リンクを開く → 成功（projectId を返す）、invitations.accepted_by は NULL のまま、500 にならない
    // demo-member（既にメンバー）が開く → 同じく accepted_by は NULL のまま
    // その後 newcomer が受け入れられる
  });
  it("still requires the email to match when accepting from the received list", async () => {
    // owner が newcomer@example.test 以外へ招待 → newcomer.invitations.acceptReceived({ id }) は 403
  });
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run --cwd apps/server build && bunx vitest run tests/open-registration.test.ts -t "invitation links"`
Expected: FAIL

- [ ] **Step 3: 実装する**

- メールアドレスの比較と、`atomic` の条件の `lower(email)=?` は、`"id" in input` のときだけにする。
- 受け入れる人がすでにそのプロジェクトのメンバーなら、`atomic` を呼ばずに `invitationResult` を返す（招待者本人も、ホストなのでメンバーに当たる）。
- `friends` の更新は `email=lower(invite.email)` で照合し、`AND user_id!=?`（受け入れた人）を足す。
- トークンでの拒否の文言は「招待リンクが期限切れか、すでに使われています。」にする。ID での受け入れは今の文言のまま。

- [ ] **Step 4: 成功を確かめる**

Run: `bun run test`
Expected: PASS（`tests/integration.test.ts` と `tests/friends-invitations.test.ts` を含む）

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/projects.ts tests/integration.test.ts tests/open-registration.test.ts
git commit -m "feat: accept invitation links regardless of the signed-in email"
```

### Task 4: 審査用のアカウント

**Files:**
- Modify: `packages/auth/src/index.ts`（`AuthConfig` に `REVIEW_ACCOUNT_EMAIL?: string`、`databaseHooks.session.create.before`）
- Modify: `packages/api/src/context.ts`（`Env` に `REVIEW_ACCOUNT_EMAIL?: string`）
- Modify: `docs/OPERATIONS.md`（「登録・ログインの確認メール」の節の後に「審査用のアカウント」の節を足す）
- Test: `tests/integration.test.ts`（`describe("authentication, rate limit and backup verification")` の中）

**Interfaces:**
- Produces: `session.create.before(session, context)` が、`context?.path === "/sign-in/email"` で、かつ `session.userId` の利用者のメールアドレスが `REVIEW_ACCOUNT_EMAIL` と（大文字・小文字を区別せず）一致するときだけ、`emailConfirmed: true` を返し、`console.warn(JSON.stringify({ event: "review_account_login" }))` を出す。

- [ ] **Step 1: 失敗するテストを書く**

```ts
it("skips the confirmation code only for the review account's password sign-in", async () => {
  // env に AUTH_EMAIL_ENABLED="true"、RESEND_API_KEY、AUTH_MAIL_FROM（confirmationEnabled が真になる値）と
  // REVIEW_ACCOUNT_EMAIL="Review@Example.test" を入れて createAuth。user 行 review-user / review@example.test を DB に入れる
  const create = auth.options.databaseHooks?.session?.create?.before;
  const session = { userId: "review-user" } as never;
  expect(await create?.(session, { path: "/sign-in/email" } as never)).toMatchObject({ data: { emailConfirmed: true } });
  expect(await create?.(session, { path: "/callback/google" } as never)).toMatchObject({ data: { emailConfirmed: false } });
  expect(await create?.({ userId: "demo-member" } as never, { path: "/sign-in/email" } as never)).toMatchObject({ data: { emailConfirmed: false } });
  // REVIEW_ACCOUNT_EMAIL を外した createAuth では、review-user でも false
});
```

`confirmationEnabled` を真にする env の値は `packages/auth/src/email.ts` で確かめる。

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run --cwd apps/server build && bunx vitest run tests/integration.test.ts -t "review account"`
Expected: FAIL

- [ ] **Step 3: 実装し、`docs/OPERATIONS.md` に手順を書く**

手順の中身:
1. 持ち主が受け取れるアドレス（例 `crelo1119+review@gmail.com`）で、普通に登録して確認コードを1回通す。
2. パスワードは12文字以上にする。
3. `bunx wrangler secret put REVIEW_ACCOUNT_EMAIL` で登録する。
4. 審査の申請欄に、アドレスとパスワードを書く。
5. 審査が済んだら `bunx wrangler secret delete REVIEW_ACCOUNT_EMAIL` で消す。
6. ログの `review_account_login` で、使われたことを確かめる。

- [ ] **Step 4: 成功を確かめる**

Run: Step 2 と同じ
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/auth/src/index.ts packages/api/src/context.ts docs/OPERATIONS.md tests/integration.test.ts
git commit -m "feat: let the store review account sign in without a confirmation code"
```

### Task 5: ログイン画面の文言と文書

**Files:**
- Modify: `apps/web/src/components/AuthPanel.tsx:306`
- Modify: `apps/native/src/components/AuthPanel.tsx:344-346`
- Modify: `packages/shared/src/auth-flow.ts:46`
- Modify: `README.md`（冒頭の「招待制のWebアプリ」と「現在の範囲」の招待の行）
- Modify: `docs/STATUS.md`（冒頭に「登録の公開（2026-10-30）」の節を足す）
- Test: `tests/auth-flow.test.ts`

**Interfaces:**
- 文言: 画面の注記は「はじめての方は「新規登録」から登録できます。」。403 の汎用文言は「このアカウントではログインできません。別の方法でお試しください。」。

- [ ] **Step 1: 失敗するテストを書く**

```ts
it("does not mention invitations when a login is forbidden", async () => {
  const { flow, request } = setup();
  request.mockRejectedValueOnce(new AuthRequestError(403, "Forbidden"));
  await flow.credentials("test@example.test", "test-password-123", "Test");
  expect(flow.state.error).toBe("このアカウントではログインできません。別の方法でお試しください。");
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bunx vitest run tests/auth-flow.test.ts`
Expected: FAIL

- [ ] **Step 3: 文言と文書を直す**

`grep -rn "招待されたメールアドレス" apps packages` が何も返さない状態にする。

- [ ] **Step 4: 成功を確かめる**

Run: `bunx vitest run tests/auth-flow.test.ts && bun run lint && bun run check-types`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/AuthPanel.tsx apps/native/src/components/AuthPanel.tsx packages/shared/src/auth-flow.ts README.md docs/STATUS.md tests/auth-flow.test.ts
git commit -m "feat: update login copy for open registration"
```

### Task 6: 仕上げと PR

- [ ] **Step 1: 全体の検証**

Run: `bun run ci:build`
Expected: 成功

- [ ] **Step 2: E2E**

Run: `bun run test:e2e`
Expected: 成功。結果を PR の説明に書く。

- [ ] **Step 3: レビューと PR**

`/code-review` を実行して指摘に対応してから push し、PR を作る（`CLAUDE.md` の流れ）。本番に出すときは、マージの前に `bun run db:migrate:remote` を実行する（レビュー対応で `0023_login_confirmed.sql` を追加したため）。
