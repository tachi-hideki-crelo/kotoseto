# 通報とブロック PR 2（Web の画面） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Web で、投稿と人を通報し、人をブロックし、設定から解除できるようにする。ブロック中の人の投稿と通報した投稿を畳み、ログイン画面に同意の文と利用停止の文を出す。

**Architecture:** 新しい部品 `SafetyMenu`（通報とブロックのダイアログを 1 つにまとめたもの）を、投稿・メンバー一覧・友だち・届いた招待から使う。投稿を畳む判定は `ChatMessage` と `SourceDialog` が、スナップショットの `blockedUserIds` と、この端末に覚えた通報済みの投稿 ID で行う。サーバーの変更は、利用停止のエラーコードと、届いた招待の相手の ID の 2 つだけ。

**Tech Stack:** React、TanStack Query、oRPC クライアント（`apps/web/src/lib/api.ts`）、sonner、vitest、Playwright。

**Spec:** `docs/superpowers/specs/2026-11-01-report-block-design.md`（2 ブロック、3 通報、5 同意の文、PR の分け方の 2）

## Global Constraints

- 通報の理由は `REPORT_REASONS` と `REPORT_REASON_LABELS`（`@taskroom/shared`）をそのまま使い、選択肢は固定にする。
- 詳しい内容は任意で、`maxLength={1000}`。
- 「この人もブロックする」は最初からオン。すでにブロック中の相手には出さず、`block: false` で送る。
- 送ったあとの文: `通報を受け付けました。できるだけ早く確認します。`
- 畳んだ文: `ブロック中のユーザーの投稿`（通報しただけの投稿は `通報した投稿`）。押すと、その場で中身と添付が出る。
- ログイン画面の文: `登録すると、利用規約とプライバシーポリシーに同意したことになります。`（利用規約とプライバシーポリシーは、それぞれリンク。新しいタブで開く）
- ブロックしたことは相手に知らせない。解除は「設定 → ブロック中のユーザー」から。
- `blockedUserIds` が無い古いサーバーでも、何も畳まずに動く。
- 投稿の通報とブロックは、他人の、消されていない投稿だけに出す。
- この PR で `apps/native` は変えない（PR 3）。

## 計画で決めたこと

1. **メニューは Modal で作る。** Web に既存のポップアップメニューが無く、チャットの一覧や Modal の中では、絶対配置だと切れる。`...` のボタンで `Modal` を開き、その中で「通報する」「ブロックする」を選ぶ。スマートフォンでもそのまま使える。
2. **Google の拒否は、ログイン画面で見せる。** Better Auth は、コールバックの `APIError` に `code` があれば `errorURL?error=<code>&error_description=...` へ戻す。今は `errorCallbackURL` が無く、`/api/auth/error` の画面に出てしまう。`code: "ACCOUNT_SUSPENDED"` を付け、ログインの要求に `errorCallbackURL` を渡す。`error_description` は URL から誰でも入れられるので、画面に出さない。
3. **通報済みの投稿は `localStorage` に、利用者ごとに覚える。** 設計の「この端末だけで覚える」のとおり。読めない環境では、開いている間だけメモリーで覚える。新しい順に 500 件まで。
4. **操作の成功のあとの再読み込みの失敗は、エラーにしない。** 通報もブロックも保存済みで、サーバーからの同期の知らせでも追いつくため。
5. **畳んでいる間は、スレッドのボタンと通報・ブロックのボタンだけを残す。** タスクにするボタンは出さない。名前とアイコンは出す（設計が畳むのは投稿と添付）。

## Review Focus

- ブロック中の人の投稿が、検索の結果、スレッドの最初の投稿と返信、「元のチャット」のどこでも畳まれる。スレッドは開ける（Task 3 の E2E）。
- `userId` が無い友だち（メールアドレスだけの行）と、`inviter` が `null` の招待では、メニューを出さず、落ちない（Task 4 の E2E）。
- ネットワークの失敗のあとにもう一度送っても、同じ `operationId` で、ブロックも通報も二重にならない。連打しても 1 回しか送らない（Task 4 の E2E）。
- `localStorage` が例外を投げる環境でも、通報は成功し、その投稿は開いている間は畳まれる（Task 3 の単体テスト）。
- 上限（1 日 20 件）や「見つかりません」のエラーで、ダイアログが閉じず、入力が残り、文が出る（Task 4 の E2E）。

---

### Task 1: サーバーの小さな変更と、退会の文

**Files:**
- Modify: `packages/shared/src/index.ts`（`SUSPENDED_MESSAGE`、`ACCOUNT_SUSPENDED_CODE` を置く）
- Modify: `packages/auth/src/index.ts:23,284`
- Modify: `packages/api/src/friends.ts`（届いた招待の `inviter` に `id`）
- Modify: `ACCOUNT_DELETION_KEPT` の定義（`AccountDeletionInfo.tsx` の import 先）
- Test: `tests/suspension.test.ts`、`tests/block-invitations.test.ts`

**Interfaces:**
- Produces: `ACCOUNT_SUSPENDED_CODE = "ACCOUNT_SUSPENDED"`、`SUSPENDED_MESSAGE`（どちらも `@taskroom/shared`）。`@taskroom/auth` は `SUSPENDED_MESSAGE` を再 export し続ける（`apps/server/src/index.ts` は変えない）。`received` の `inviter.id: string`。

- [ ] **Step 1: 失敗するテストを書く**

```ts
// tests/suspension.test.ts
it("refuses a suspended sign-in with a code the login screen can read", async () => {
  // 既存のメールとパスワードの拒否のテストと同じ準備
  expect(await response.json()).toMatchObject({
    code: "ACCOUNT_SUSPENDED",
    message: SUSPENDED_MESSAGE,
  });
});
// tests/block-invitations.test.ts
it("names the inviter's id on a received invitation", async () => {
  const { invitations } = await received(recipient);
  expect(invitations[0].inviter?.id).toBe(inviterId);
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run test -- tests/suspension.test.ts tests/block-invitations.test.ts`
Expected: FAIL（`code` が違う、`inviter.id` が `undefined`）

- [ ] **Step 3: 実装する**

`session.create.before` を `new APIError("FORBIDDEN", { code: ACCOUNT_SUSPENDED_CODE, message: SUSPENDED_MESSAGE })` にする。`inviter` に `id: i.inviterId` を足す。`ACCOUNT_DELETION_KEPT` の末尾に次を足す: `運営者への通報の記録は、対応のために残り、閉じてから1年で消します。`（この定数を使う `apps/native` の画面にも同じ文が出る。プライバシーポリシーと同じ内容なので、そのまま出す）

- [ ] **Step 4: 通ることを確かめる**

Run: `bun run test -- tests/suspension.test.ts tests/block-invitations.test.ts tests/account-deletion-schema.test.ts`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add packages tests
git commit -m "feat(auth): give the suspended sign-in a code and name the inviter's id"
```

### Task 2: ログイン画面の同意の文と、利用停止の文

**Files:**
- Modify: `apps/web/src/lib/auth-callback.ts`
- Modify: `apps/web/src/components/AuthPanel.tsx:56-60,344-362`
- Modify: `apps/web/src/index.css:5196`付近（`.legal-consent`）
- Test: `tests/auth-callback.test.ts`、`e2e/legal-pages.spec.ts`

**Interfaces:**
- Consumes: Task 1 の `ACCOUNT_SUSPENDED_CODE`、`SUSPENDED_MESSAGE`
- Produces: `oauthLoginError(search: string): string | null`、`withoutOAuthError(href: string): string`

- [ ] **Step 1: 失敗するテストを書く**

```ts
// tests/auth-callback.test.ts
it("reads only the code of a Google sign-in error", () => {
  expect(oauthLoginError("?error=ACCOUNT_SUSPENDED&error_description=x")).toBe(SUSPENDED_MESSAGE);
  expect(oauthLoginError("?error=access_denied&error_description=偽の文")).toBe(
    "Googleでログインできませんでした。もう一度お試しください。",
  );
  expect(oauthLoginError("?project=p1")).toBeNull();
});
it("drops only the error parameters from the address", () => {
  expect(withoutOAuthError("https://a.test/?error=X&error_description=y&project=p1#h"))
    .toBe("/?project=p1#h");
});
```

```ts
// e2e/legal-pages.spec.ts（ログアウトの cookie は turnstile-signup.spec.ts と同じ）
test("the login screen states the consent with both links", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("登録すると、")).toContainText(
    "登録すると、利用規約とプライバシーポリシーに同意したことになります。",
  );
});
test("a suspended Google sign-in comes back with the suspension text", async ({ page }) => {
  await page.goto("/?error=ACCOUNT_SUSPENDED&error_description=偽の文");
  await expect(page.getByRole("alert")).toHaveText(
    "このアカウントは利用停止中です。お問い合わせ: info@crelo.dev",
  );
  await expect(page.getByText("偽の文")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});
test("a suspended password sign-in shows the server's text", async ({ page }) => {
  // /api/config で emailReady を true にし、/api/auth/sign-in/email を 403 と
  // { code, message: SUSPENDED_MESSAGE } で返す（turnstile-signup.spec.ts の route と同じ作り）
  // ログインを送って、role=alert にその文が出ることを確かめる
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run test -- tests/auth-callback.test.ts`、`bun run test:e2e -- e2e/legal-pages.spec.ts`
Expected: FAIL

- [ ] **Step 3: 実装する**

- `flow.google` の `/sign-in/social` に `errorCallbackURL: `${location.origin}/`` を足す（`callbackURL` はそのまま）。
- `AuthPanel` の初期値に `useState(() => oauthLoginError(location.search))` を持ち、マウント時に `history.replaceState` で URL から消す。`state.error` が無いときだけ、`role="alert"` の `auth-error` で出す。ログインをやり直したら（`flow` の操作を始めたら）消す。
- `.legal-links` の 2 つのリンクを `<small className="legal-consent">登録すると、<a>利用規約</a>と<a>プライバシーポリシー</a>に同意したことになります。</small>` に置き換える（`href`、`target="_blank"`、`rel="noreferrer"` はそのまま）。Google とメールの両方で、すべてのモードで出す。既存の `legal-pages` のリンクのテストが通ること。

- [ ] **Step 4: 通ることを確かめる**

Run: Step 2 と同じ。Expected: PASS（`legal-pages.spec.ts` の全件）

- [ ] **Step 5: コミットする**

```bash
git add apps/web tests e2e
git commit -m "feat(web): state the consent on login and show a suspended Google sign-in"
```

### Task 3: 投稿を畳む

**Files:**
- Create: `apps/web/src/lib/reported-messages.ts`
- Create: `apps/web/src/components/MessageFold.tsx`
- Modify: `apps/web/src/components/ChatMessage.tsx`、`apps/web/src/components/SourceDialog.tsx`、`apps/web/src/index.css`
- Test: `tests/reported-messages.test.ts`（新規）、`e2e/report-block.spec.ts`（新規）

**Interfaces:**
- Produces:
  - `rememberReportedMessage(userId: string, messageId: string): void`
  - `isReportedMessage(userId: string, messageId: string): boolean`
  - `useReportedMessage(userId: string, messageId: string): boolean`（`lib/login-screen.ts` と同じ `useSyncExternalStore` の作り）
  - `messageFoldLabel(input: { own: boolean; deleted: boolean; blocked: boolean; reported: boolean }): string | null`（`reported-messages.ts` に置く。自分の投稿と消された投稿は `null`、ブロックを優先）
  - `<MessageFold label={string}>{children}</MessageFold>`: 押すまで `children` を出さない。`<button aria-expanded>` に label と「表示する」。

- [ ] **Step 1: 失敗するテストを書く**

```ts
// tests/reported-messages.test.ts
it("remembers a reported message per user", ...);
it("keeps the newest 500", ...);
it("keeps working in memory when localStorage throws", () => {
  // getItem と setItem が例外を投げる localStorage を vi.stubGlobal で入れる
  rememberReportedMessage("u1", "m1");
  expect(isReportedMessage("u1", "m1")).toBe(true);
});
it("labels a fold", () => {
  const base = { own: false, deleted: false, blocked: false, reported: false };
  expect(messageFoldLabel({ ...base, blocked: true, reported: true })).toBe("ブロック中のユーザーの投稿");
  expect(messageFoldLabel({ ...base, reported: true })).toBe("通報した投稿");
  expect(messageFoldLabel({ ...base, blocked: true, own: true })).toBeNull();
  expect(messageFoldLabel({ ...base, blocked: true, deleted: true })).toBeNull();
  expect(messageFoldLabel(base)).toBeNull();
});
```

```ts
// e2e/report-block.spec.ts（client と login は chat-threads.spec.ts と同じ作り。
// demo-owner が demo-member をブロックする。afterEach で blocks.remove を呼ぶ。
// playwright は workers: 1 なので、ほかの spec と重ならない）
test("folds a blocked person's post, reply, and search result, and reveals it in place", ...);
//   API で demo-member の投稿と返信を作り、blocks.add してから開く
//   本文が見えず「ブロック中のユーザーの投稿」が出る。押すと本文が出る。
//   スレッドを開ける。返信も畳まれる。検索の結果も畳まれる。
test("folds a blocked person's post in the source dialog", ...);
test("shows everything when the server sends no blockedUserIds", ...);
//   /api/rpc の同期の応答から blockedUserIds を消す route を入れる
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run test -- tests/reported-messages.test.ts`、`bun run test:e2e -- e2e/report-block.spec.ts`
Expected: FAIL

- [ ] **Step 3: 実装する**

`ChatMessage` で `snapshot.blockedUserIds?.includes(message.authorId)` と `useReportedMessage` から label を作り、label があるときは本文と `AttachmentList` を `MessageFold` で包む。開くまでは「タスクにする」を出さない（計画で決めたこと 5）。`SourceDialog` も本文と添付を同じように包む（通報済みの判定も同じ）。

- [ ] **Step 4: 通ることを確かめる**

Run: Step 2 と同じ。Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add apps/web tests e2e
git commit -m "feat(web): fold posts from blocked people and reported posts"
```

### Task 4: 通報とブロックのダイアログ

**Files:**
- Create: `apps/web/src/components/SafetyMenu.tsx`
- Modify: `apps/web/src/components/ChatMessage.tsx`、`ProjectDialog.tsx:341`付近、`FriendsDialog.tsx:170,220`付近、`apps/web/src/index.css`
- Test: `e2e/report-block.spec.ts`

**Interfaces:**
- Consumes: Task 1 の `inviter.id`、Task 3 の `rememberReportedMessage`
- Produces:
```ts
export function SafetyMenu(props: {
  snapshot: Snapshot;
  targetUserId: string;
  targetName: string;      // 退会済みなどは「元メンバー」
  messageId?: string;      // あれば投稿の通報
  disabled: boolean;
  triggerLabel: string;
}): JSX.Element;
```

- [ ] **Step 1: 失敗するテストを書く**

```ts
// e2e/report-block.spec.ts
test("reports a post and blocks the author by default", ...);
//   API で作った demo-member の投稿の「このメッセージの通報・ブロック」→ 通報する
//   理由の選択肢が 4 つで固定。詳しい内容の maxlength が 1000。
//   「この人もブロックする」がオンのまま送る → toast の文が出る
//   投稿が「ブロック中のユーザーの投稿」に畳まれる。blocks.list に demo-member がいる
test("reports a post without blocking and folds only that post", ...);
//   チェックを外して送る → 「通報した投稿」に畳まれる。同じ人の別の投稿は畳まれない。
//   再読み込みしても畳まれたまま
test("offers no menu on my own post or a deleted post", ...);
test("blocks a person from the member list, friends, and a received invitation", ...);
//   ブロックの確認の文を確かめる。ブロックのあと、メニューに「ブロックする」が出ない。
//   通報のダイアログに「この人もブロックする」が出ない
test("offers no menu on a friend without an account", ...);
test("keeps the form and shows the error when a report is refused", ...);
//   reports.create の応答を route で 上限のエラーにする
//   文が role=alert で出て、ダイアログと入力が残る
test("retries a failed report with the same operation id and sends one request per tap", ...);
//   1 回目だけ route で abort。もう一度送る → 2 回の operationId が同じ。
//   送信中はボタンが無効
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run test:e2e -- e2e/report-block.spec.ts`
Expected: FAIL

- [ ] **Step 3: 実装する**

`SafetyMenu` は `MoreHorizontal` のアイコンボタンと、`view: "closed" | "menu" | "report" | "block"` の 1 つの `Modal`。

- ブロックの確認の文: `{name}をブロックしますか？`、`相手の投稿は畳んで表示され、相手からの通知と招待が届かなくなります。タスクやプロジェクトの共有はそのままです。相手には知らされません。解除は「設定」→「ブロック中のユーザー」からできます。`
- 成功の toast: ブロックは `ブロックしました`、通報は Global Constraints の文。
- `operationId` は、ダイアログの送信内容（理由、詳しい内容、ブロック）が変わったら作り直し、失敗のあとの同じ内容の再送では同じものを使う（`useRef`）。
- 成功のあと: 投稿の通報なら `rememberReportedMessage`。`refreshWorkspaceSnapshot` と、`["friends", uid]`・`["friend-candidates", uid]`・`["received-invitations", uid]`・`["blocks", uid]` の `invalidateQueries` を行う。この失敗はエラーにしない（計画で決めたこと 4）。
- 失敗: `errorMessage` を `role="alert"` で出し、入力を残す。

置き場所:
- `ChatMessage`: `!own && !message.deletedAt` のとき、`message-actions` の中。`triggerLabel="このメッセージの通報・ブロック"`、`targetName={person?.name ?? "元メンバー"}`。
- `ProjectDialog`: `p.id !== snapshot.user.id` の行の最後。`triggerLabel={`${p.name}の通報・ブロック`}`。
- `FriendsDialog`: `friend.userId` がある行と、`invite.inviter` がある招待。

- [ ] **Step 4: 通ることを確かめる**

Run: `bun run test:e2e -- e2e/report-block.spec.ts`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add apps/web e2e
git commit -m "feat(web): report and block from posts, members, friends, and invitations"
```

### Task 5: 設定のブロック中のユーザー

**Files:**
- Create: `apps/web/src/components/BlockedUsersSettings.tsx`
- Modify: `apps/web/src/components/SettingsDialog.tsx:44,103`付近
- Test: `e2e/report-block.spec.ts`

**Interfaces:**
- Produces: `<BlockedUsersSettings snapshot={Snapshot} disabled={boolean} />`（`queryKey: ["blocks", snapshot.user.id]`、`api.blocks.list()`）

- [ ] **Step 1: 失敗するテストを書く**

```ts
test("lists blocked people in settings and unblocks one", ...);
//   openSettings → 「ブロック中のユーザー」→ 名前が出る
//   「{name}のブロックを解除」→ 行が消え、「ブロック中のユーザーはいません。」が出る
//   チャットに戻ると投稿が畳まれていない
test("shows the error and a retry when the list cannot be read", ...);
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run test:e2e -- e2e/report-block.spec.ts`
Expected: FAIL

- [ ] **Step 3: 実装する**

`section` に `"blocked"` を足す。「アカウント」の見出しの下、「退会」の前に `SettingsRow`（title `ブロック中のユーザー`、description `ブロックした人の確認と解除`、icon `UserX`）。行は `member-row` と `Avatar`。解除は `api.blocks.remove`、成功のあと Task 4 と同じ再読み込み。読み込みの失敗の出し方は `FriendsDialog` の一覧と同じ。

- [ ] **Step 4: 通ることを確かめる**

Run: `bun run test:e2e -- e2e/report-block.spec.ts e2e/settings-profile-navigation.spec.ts`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add apps/web e2e
git commit -m "feat(web): list blocked people in settings and unblock them"
```

### Task 6: 文書と全体の確認

**Files:**
- Modify: `docs/STATUS.md`、`docs/OPERATIONS.md`（「通報とブロック」に、画面の場所を 1 行）

- [ ] **Step 1: 文書を直す**

`docs/STATUS.md` の先頭に、この PR の内容と、未確認のこと（本番の確認。下の Step 3）を書く。

- [ ] **Step 2: 全体を確かめる**

Run: `bun run ci:build`（`apps/native/expo-env.d.ts` があれば、一時的に scratchpad へ動かして、終わったら戻す）、`bun run test:e2e`
Expected: すべて成功

- [ ] **Step 3: コミットする**

```bash
git add docs
git commit -m "docs: note the report and block screens on the web"
```

本番の確認（マージとデプロイのあと。持ち主がターミナルで動かし、Claude が案内する）: テスト用のアカウントで利用停止 → メールのログインと Google のログインの文 → 解除 → 画面から通報 → `info@crelo.dev` のメール → `show` → 投稿の `delete-message` → `close`。ブロックと設定からの解除も、本番の画面で 1 回通す。
