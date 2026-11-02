# 通報とブロック 実装計画（PR 1/3 サーバー）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 利用者どうしのブロックと、投稿・人の通報をサーバーに入れ、持ち主が手順書のコマンドで投稿の削除と利用停止をできるようにする（App Store の審査ガイドライン 1.2）。

**Architecture:** マイグレーション 0026 で `user_blocks`・`reports`・`user.suspended_at`・`notifications.actor_id` を足す。ブロックは `packages/api/src/blocks.ts`、通報は `packages/api/src/reports.ts`（新規）に置き、oRPC の `blocks.*`・`reports.*` として出す。通知・未読・招待・友だちの既存の SQL に「ブロックしていない」条件を足す。投稿の論理削除の SQL は `packages/api/src/message-deletion.ts` に切り出し、本人の削除と持ち主のコマンド（`scripts/moderation.ts`、`wrangler d1 execute --remote`）の両方から使う。画面は PR 2（Web）と PR 3（アプリ）で作る。

**Tech Stack:** Cloudflare Workers、D1、oRPC、zod v4、Better Auth、drizzle（スキーマ定義のみ）、Resend、vitest＋Miniflare、Bun

**Spec:** `docs/superpowers/specs/2026-11-01-report-block-design.md`（1〜5章。画面の部分を除く）

## Global Constraints

- 通報の理由: `spam`（スパム）、`harassment`（嫌がらせ・いじめ）、`inappropriate`（性的・暴力的など不適切な内容）、`other`（その他）。括弧の中がメールに書く表示名。
- 通報の詳しい内容: 前後の空白を除いて 1000 文字まで。1 人あたり直近 24 時間で 20 件まで。
- 文言（完全一致）:
  - 対象が無い・見る権限が無い: `見つかりません`（`NOT_FOUND`。ブロックと通報で共通）
  - 自分をブロック・通報: `自分はブロックできません` / `自分は通報できません`（`BAD_REQUEST`）
  - 通報の上限: `通報の数が上限に達しました。時間をおいてください。`（`TOO_MANY_REQUESTS`）
  - 利用停止: `このアカウントは利用停止中です。お問い合わせ: info@crelo.dev`（`FORBIDDEN`）
  - 通報のメールの件名: `【コトセト】通報 <理由の表示名>`
  - 削除した投稿の本文: `このメッセージは削除されました。`（今の値のまま）
- `REPORT_MAIL_TO` は `apps/server/wrangler.jsonc` の `vars` に `info@crelo.dev`。dev・test の設定には入れない。
- ログは既存の流儀（`console.warn(JSON.stringify({ event: "snake_case", ... }))`）。通報の中身・メールアドレスをログに書かない。
- ブロックされた側の応答・エラー・招待の作成結果は、ブロックが無いときと区別できないこと。
- D1 の 1 文あたりのバインド変数は 100 個まで。件数に比例して変数が増える文を作らない。
- 画面の文言・ユーザーに見える文章は日本語。コード・識別子・コミットメッセージは英語。
- 本番への反映は `bun run db:migrate:remote`（0026）の後にマージ・デプロイする。

## Review Focus

- 退会したあとの人（`退会したユーザー`）が書いた、残っている投稿の投稿者をブロック・通報する: 投稿のプロジェクトに自分がいれば成功すること（Task 2、Task 5）。
- ブロックした相手が、ブロックの前に送った、まだ受け入れていない招待のリンク（`#invite=`）: リンクから自分で参加するのは止めない。メールアドレスあての招待も取り消さず、「届いた招待」に出さないだけにすること（Task 4）。
- 利用停止の人が Google でログインし直す: セッションの作成で拒否され、ログインできないこと（Task 6）。
- 同じ通報を、通信のやり直しで 2 回送る（同じ `operationId`）／違う `operationId` で 2 回送る: どちらも通報は 1 件、メールは 1 通であること（Task 5）。
- 持ち主のコマンドに、引用符や改行を含むメモ・理由を渡す: SQL が壊れず、そのままの文字が保存されること（Task 7）。

## 決定（Rulings）

計画を書く中で、設計書に無い・設計書と食い違う点を、次のように決めた。

1. **日時の型**: `user.suspended_at` は、同じ表の `deleted_at` に合わせて integer（ミリ秒）にする。`user_blocks.created_at`・`reports.created_at`・`reports.closed_at` は、ほかのアプリの表に合わせて ISO 文字列の text にする。
2. **`notifications.actor_id`**: 外部キーにしない（退会しても `user` の行は残るので不要。退会の外部キーのテストにも影響しない）。
3. **ブロックできる相手**: 「同じプロジェクトにいる」「友だち」「その人からの招待が届いている」「自分がいるプロジェクトにその人の投稿がある」のどれか。設計書の「相手が退会済みでもできる」は、4 つ目で満たす。通報の「人」も同じ条件にする。
4. **通報のメールの送信の上限**: 既存の `reserveMail` は宛先ごとに 1 分 1 通・1 時間 5 通で、宛先が持ち主の 1 つだけの通報では足りない。プール `report`（1 日 20 通）を足し、`reserveMail` に `{ perRecipient: false }` を渡せるようにする（サービス全体の 1 日 90 通は数える）。上限を超えたら送らず、ログに `report_mail_skipped` を出す（通報は保存したまま）。
5. **ブロックした相手からの招待**: 招待の行は作り、`mail_status` は `sent` にする（相手の画面で、ふつうに送れたように見せるため）。実際にはメールを送らず、受け取る人への同期の知らせも送らない。
6. **ブロックでは招待を取り消さない**: 取り消すと、相手の画面で再送が失敗したりリンクが断られたりして、ブロックを知られてしまう。相手が自分のメールアドレスあて（`lower(email)=自分`）に送った、受け入れていない招待は、行も状態も変えず、ブロックした側の「届いた招待」に出さないだけにする（Task 4）。
7. **ログの名前**: 設計書の `report.mail_failed` は、既存の流儀に合わせて `report_mail_failed` にする。
8. **持ち主のコマンドの文字の入れ方**: `wrangler d1 execute --command` はバインド変数を受け付けない。ID は `^[\w-]{1,100}$` だけを受け付け、メモと理由は 500 文字まで・制御文字を拒否し、`'` を `''` にして SQL の文字列にする。SQL の雛形は `?` で書き、`inlineSql(template, values)` で埋める（雛形は Worker と共通）。
9. **ソーシャルログインの利用停止の文**: Google のコールバックで拒否したときは、Better Auth がエラーの種類だけを付けてログイン画面へ戻す。文の表示は PR 2・3 で行い、この PR ではセッションを作らないことだけを確かめる。

---

### Task 1: マイグレーション 0026 とスキーマ

**Files:**
- Create: `packages/db/migrations/0026_report_block.sql`
- Modify: `packages/db/src/schema/app.ts`（`userBlocks`、`reports` を足す。`notifications` に `actorId: text("actor_id")`）
- Modify: `packages/db/src/schema/auth.ts`（`user` に `suspendedAt: integer("suspended_at", { mode: "timestamp_ms" })`）
- Generate: `bun run db:generate`（`packages/db/src/migrations/<ts>_report_block/`）の SQL を 0026 に写す
- Modify: `tests/chat-unread.test.ts:65-81`、`tests/completed-history.test.ts:63-80`、`tests/integration.test.ts:~206`（マイグレーションの一覧に 0026 を足す）
- Modify: `tests/account-deletion-schema.test.ts`（`KEPT` に `reports.reporter_id`、`reports.target_user_id`、`user_blocks.blocker_id`、`user_blocks.blocked_id` を、理由とともに足す）
- Modify: `packages/shared/src/index.ts:520-539`（`Snapshot` に `blockedUserIds?: string[]`）

**Interfaces:**
- Produces: 表 `user_blocks(blocker_id, blocked_id, created_at)`（主キー 2 列、両方 `REFERENCES user(id) ON DELETE CASCADE`、`CHECK(blocker_id<>blocked_id)`、索引 `user_block_blocked_idx(blocked_id)`）。表 `reports`（列・制約は設計書 1章のとおり。索引 `report_status_idx(status, created_at)`、`report_reporter_idx(reporter_id, created_at)`）。`user.suspended_at`、`notifications.actor_id`。

- [ ] **Step 1: 失敗するテストを書く** — `tests/report-block-schema.test.ts` に `it("creates the report and block tables")`。マイグレーションを流した D1 で次を確かめる。
  - `INSERT INTO user_blocks VALUES('demo-owner','demo-owner',?)` が CHECK で失敗する。
  - `reports.reason` に `'abuse'` を入れると失敗する。
  - `PRAGMA table_info(user)` に `suspended_at` があり、`PRAGMA table_info(notifications)` に `actor_id` がある。
- [ ] **Step 2: 失敗を確かめる** — `bun run test -- tests/report-block-schema.test.ts`。Expected: FAIL（`no such table: user_blocks`）。
- [ ] **Step 3: スキーマとマイグレーションを書く**（上の Files のとおり）。
- [ ] **Step 4: 通ることを確かめる** — `bun run test -- tests/report-block-schema.test.ts tests/account-deletion-schema.test.ts tests/integration.test.ts`。Expected: PASS（外部キーの検査 `integration.test.ts:2474-2497` も通る）。
- [ ] **Step 5: コミット** — `feat(db): add user_blocks, reports, suspension and notification actor`

### Task 2: ブロックの API と同期

**Files:**
- Create: `packages/api/src/blocks.ts`
- Modify: `packages/api/src/routers/index.ts`（`blocks` を足す）
- Modify: `packages/api/src/services.ts:343-457`（スナップショットに `blockedUserIds`）
- Modify: `packages/api/src/account.ts:217-266`（`personalDataStatements` に `DELETE FROM user_blocks WHERE blocker_id=? OR blocked_id=?`）
- Test: `tests/blocks.test.ts`（Miniflare の準備は `tests/account-deletion.test.ts:16-80` と同じ）

**Interfaces:**
- Produces:
  - `relatedPersonSql`: `EXISTS(...)` の SQL 片と、その引数を返す `relatedPerson(viewerId: string, userId: string, viewerEmail: string): { sql: string; values: unknown[] }`。決定 3 の 4 つの条件。Task 5 も使う。
  - `blockStatements(ctx: Context, blockedId: string): D1PreparedStatement[]` — 設計書 2章の 1、2、4（入れる、通知を消す、友だちを消す。招待は取り消さない）。Task 5 も使う。
  - oRPC: `blocks.list()` → `{ userId: string; name: string; image: string | null; createdAt: string }[]`、`blocks.add({ userId, operationId })` → `{ ok: true }`、`blocks.remove({ userId, operationId })` → `{ ok: true }`。入力は `operationSchema.extend({ userId: idSchema }).strict()`。
  - スナップショット: `blockedUserIds: string[]`（`SELECT blocked_id FROM user_blocks WHERE blocker_id=?`）。

- [ ] **Step 1: 失敗するテストを書く** — `tests/blocks.test.ts`:
  - `it("blocks a co-member, lists them and syncs the id")`: owner が member をブロック → `blocks.list()` に member、`snapshot` の `blockedUserIds` が `["demo-member"]`。2 回目の `add` も成功し、行は 1 つ。
  - `it("removes the friend row and the blocked user's notifications")`: 事前に owner の `friends` に member の行と、`actor_id='demo-member'` の owner あての通知を入れておく → ブロック後にどちらも無い。`actor_id` が NULL の通知は残る。
  - `it("keeps pending invitations from the blocked user unrevoked")`: member が owner のメールアドレスあてに送った未受け入れの招待は、ブロック後も `revoked=0` のまま。
  - `it("allows blocking the author of a remaining message after they leave")`: member が投稿してから退出 → owner はブロックできる。
  - `it("hides whether a stranger exists")`: outsider（関係なし）と、存在しない ID の両方が `NOT_FOUND` `見つかりません`。自分は `BAD_REQUEST` `自分はブロックできません`。
  - `it("unblocks")`: `remove` で一覧と `blockedUserIds` から消える。
  - `it("deletes block rows on account deletion")`: leaver がブロックした行・された行の両方が、退会で消える。
- [ ] **Step 2: 失敗を確かめる** — `bun run test -- tests/blocks.test.ts`。Expected: FAIL（`blocks` が無い）。
- [ ] **Step 3: `blocks.ts` とルーターとスナップショットを書く** — `add` は `atomic(ctx, "block.add", input, guard, { ok: true }, [...blockStatements(...)])`。ガードは `relatedPerson` の条件。ガードに通らないときは `NOT_FOUND` `見つかりません`（`atomic` の CONFLICT をそのまま出さない。先に `relatedPerson` を SELECT して確かめる）。成功したら `notify(ctx, \`user:${ctx.user.id}\`)`。
- [ ] **Step 4: 通ることを確かめる** — `bun run test -- tests/blocks.test.ts tests/account-deletion.test.ts`。Expected: PASS。
- [ ] **Step 5: コミット** — `feat(api): let users block people they share a project, friendship or invitation with`

### Task 3: 通知と未読の数をブロックで止める

**Files:**
- Modify: `packages/api/src/services.ts:792-811`（`assignment`）、`:840-850`（`recurringRegistrationStatements`）、`:1395-1409`（`createMessage` のメンション）、`:486`（`readChatStates` の未読）
- Modify: `packages/api/src/completion-notifications.ts:96-118`
- Modify: `packages/api/src/projects.ts:436-462`（`transferStatements`）
- Modify: `apps/server/src/recurring.ts:91`
- Test: `tests/block-notifications.test.ts`

**Interfaces:**
- Consumes: Task 1 の `notifications.actor_id`、`user_blocks`。
- Produces: 6 か所の INSERT すべてが `actor_id` を入れ、`AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=<受け取る人> AND b.blocked_id=<actor>)` を持つ。`VALUES(...)` の形は `SELECT ... WHERE NOT EXISTS(...)` に書き直す（`INSERT OR IGNORE` はそのまま）。actor は、cron（`recurring.ts`）では `row.creatorId`、それ以外では `ctx.user.id`。`due` の通知は対象外（actor 無し）。

- [ ] **Step 1: 失敗するテストを書く** — owner が member をブロックしてから、member が次をする。どれも owner に通知が作られず、`push_deliveries` も増えないこと。ブロックしていない outsider（同じプロジェクトに入れておく）には今までどおり作られること。
  - `it("drops mentions from a blocked user")`: member が owner をメンションして投稿。
  - `it("drops assignments from a blocked user")`: member がタスクを作って owner を担当にする／更新で担当にする。
  - `it("drops completion notices from a blocked user")`: 完了の通知を有効にしたプロジェクトで、member がタスクを完了。
  - `it("drops recurring assignments created by a blocked user")`: member が作った定期タスク（担当 owner）を cron で 1 回進める。
  - `it("drops the host transfer notice from a blocked user")`: member をホストにしてから owner に譲る。
  - `it("records the actor on new notifications")`: ブロックしていないときのメンションの通知の `actor_id` が投稿者。
  - `it("leaves blocked authors out of the unread count")`: member と outsider が 1 件ずつ投稿 → owner の `chatStates[projectId].unread` が 1。解除すると 2。
- [ ] **Step 2: 失敗を確かめる** — `bun run test -- tests/block-notifications.test.ts`。Expected: FAIL（通知が作られる、未読が 2）。
- [ ] **Step 3: 6 か所の INSERT と未読の SQL を直す**（Interfaces のとおり）。
- [ ] **Step 4: 通ることを確かめる** — `bun run test -- tests/block-notifications.test.ts tests/chat-unread.test.ts tests/completion-notifications.test.ts tests/recurring-tasks.test.ts`（存在するものだけ。`ls tests | grep -E "completion|recurring"` で確かめる）。Expected: PASS。
- [ ] **Step 5: コミット** — `feat(api): stop notifications and unread counts from blocked users`

### Task 4: 招待と友だちをブロックで止める

**Files:**
- Modify: `packages/api/src/projects.ts:132-214`（`createInvitation`）
- Modify: `packages/api/src/friends.ts:47-174`（`invitationFriend`、`addFriend`）、`:201-244`（`invitationCandidates`）、`:245-278`（`receivedInvitations`）
- Test: `tests/block-invitations.test.ts`（メールの差し替えは `tests/friends-invitations.test.ts:63-111` と同じ）

**Interfaces:**
- Produces:
  - `createInvitation`: 宛先のメールアドレスの利用者が、送り主（`ctx.user.id`）をブロックしているとき、`deliverInvitation` と `notify` を呼ばず、`UPDATE invitations SET mail_status='sent',mail_attempted_at=? WHERE id=?` を流し、応答は `{ ...result, url, mailStatus: "sent", mailError: null, mailRetryable: false, friendCandidate }`（ふつうに送れたときと同じ形）。ブロックの確認は `SELECT 1 FROM user u JOIN user_blocks b ON b.blocker_id=u.id AND b.blocked_id=? WHERE lower(u.email)=?`。
  - `receivedInvitations`: `AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=? AND b.blocked_id=i.inviter_id)`。
  - `invitationCandidates`: 自分がブロックした人を除く。
  - `addFriend`・`invitationFriend`: 自分がブロックした人なら `NOT_FOUND` `見つかりません`。

- [ ] **Step 1: 失敗するテストを書く**:
  - `it("hides a blocked inviter's new invitation without telling them")`: owner が member をブロック → member が owner のメールアドレスに招待を送る。member への応答の `mailStatus` が `"sent"`、メールの差し替えに 1 通も届かない、owner の `friends.received`（受信した招待の一覧の API）に出ない。ブロックしていない outsider からの招待は、メールが届き一覧に出る。
  - `it("shows the same result to the inviter as an unblocked invite")`: ブロックありとなしで、応答の鍵の集合と `mailStatus` が同じ。
  - `it("keeps the invitation link usable")`: ブロックした相手が作ったリンクの招待を、owner がトークンで受け入れられる。
  - `it("does not add a blocked person as a friend or candidate")`: 同じプロジェクトの member を `friends.add` → `NOT_FOUND`。招待の候補に出ない。
- [ ] **Step 2: 失敗を確かめる** — `bun run test -- tests/block-invitations.test.ts`。Expected: FAIL。
- [ ] **Step 3: 上の Interfaces のとおりに直す**。
- [ ] **Step 4: 通ることを確かめる** — `bun run test -- tests/block-invitations.test.ts tests/friends-invitations.test.ts`。Expected: PASS。
- [ ] **Step 5: コミット** — `feat(api): keep blocked users' invitations and friend requests away`

### Task 5: 通報の API と、持ち主へのメール

**Files:**
- Create: `packages/api/src/reports.ts`
- Modify: `packages/api/src/routers/index.ts`（`reports` を足す）
- Modify: `packages/auth/src/email.ts:50-104`（プール `report: 20`、`reserveMail(env, email, now, pool, options?: { perRecipient?: boolean })`）
- Modify: `packages/api/src/context.ts:4-30`（`Env` に `REPORT_MAIL_TO?: string`）
- Modify: `apps/server/wrangler.jsonc:15-27`（`"REPORT_MAIL_TO": "info@crelo.dev"`）、`scripts/preflight.ts`（任意のメールアドレスとして検査）
- Modify: `apps/server/src/jobs.ts:199-223`（`dailyMaintenance` に `closed_reports`: `DELETE FROM reports WHERE closed_at IS NOT NULL AND closed_at<?`、365 日前。`maintenanceErrorCode` の許可にも足す）
- Test: `tests/reports.test.ts`

**Interfaces:**
- Consumes: Task 2 の `relatedPerson`、`blockStatements`。
- Produces:
  - oRPC `reports.create(input)` → `{ id: string }`。入力: `operationSchema.extend({ targetUserId: idSchema, messageId: idSchema.optional(), reason: z.enum(["spam","harassment","inappropriate","other"]), note: z.string().trim().max(1000).default(""), block: z.boolean().default(false) }).strict()`。
  - `REPORT_REASON_LABELS: Record<ReportReason, string>`（Global Constraints の表示名）。PR 2・3 の画面も使うので `packages/shared/src/index.ts` に置く。
  - `snapshot`（列）の JSON: `{ body: string | null; attachments: string[]; targetName: string; projectName: string | null }`。
  - メール: `deliverEmail(env, { email: REPORT_MAIL_TO, id: "report:<id>", subject, text })`。本文の行: 通報の ID、理由、詳しい内容、写し、`reporter_id`、`target_user_id`、`message_id`、`project_id`、コマンドの例（`bun run moderation show <id>`）。

- [ ] **Step 1: 失敗するテストを書く**（メールは差し替え。`RESEND_API_KEY`・`AUTH_MAIL_FROM`・`AUTH_EMAIL_ENABLED:"true"`・`REPORT_MAIL_TO:"ops@example.test"` を bindings に入れる）:
  - `it("reports a message with a server-side snapshot and mails the operator")`: owner が member の投稿（添付 1 つ）を `inappropriate` で通報。`reports` の行の `target_user_id` が投稿者、`snapshot.body` がサーバーの本文、`attachments` に添付の名前。メールが `ops@example.test` に 1 通、件名 `【コトセト】通報 性的・暴力的など不適切な内容`。
  - `it("rejects messages the reporter cannot see or wrote")`: outsider が通報 → `NOT_FOUND` `見つかりません`。自分の投稿 → `BAD_REQUEST` `自分は通報できません`。`targetUserId` を投稿者と違う人にしても、保存されるのは投稿者。
  - `it("reports a person reachable by invitation")`: outsider（owner と同じプロジェクトにいない）が、自分のプロジェクトから owner のメールアドレスに招待を送る → owner は投稿なしで outsider を通報できる。関係の無い newcomer を通報すると `NOT_FOUND` `見つかりません`。
  - `it("does not duplicate an open report")`: 同じ投稿を違う `operationId` で 2 回 → 行 1、メール 1。閉じた（`status='resolved'`）あとなら 2 件目ができる。同じ `operationId` の再送も行 1、メール 1。
  - `it("limits reports to 20 per day")`: 21 件目が `TOO_MANY_REQUESTS` `通報の数が上限に達しました。時間をおいてください。`。
  - `it("blocks in the same request when asked")`: `block: true` で `user_blocks` に行ができる。
  - `it("keeps the report when the mail fails and logs no content")`: メールの差し替えが 500 を返す → 応答は成功、行はある。`console.warn` に `report_mail_failed` と通報の ID があり、本文・詳しい内容・メールアドレスを含まない。
  - `it("skips mail when the report pool is used up")`: プールの上限を超えたら `report_mail_skipped`、行はある。
  - `it("keeps reports on account deletion and drops them a year after closing")`: 通報した人が退会しても行は残る。`closed_at` が 366 日前の行は `dailyMaintenance` で消え、364 日前と開いている行は残る。
- [ ] **Step 2: 失敗を確かめる** — `bun run test -- tests/reports.test.ts`。Expected: FAIL（`reports` が無い）。
- [ ] **Step 3: `reports.ts`、プール、環境変数、掃除を書く** — 処理の順番: 入力の検査 → 投稿なら `member()` と投稿者の確認、人なら `relatedPerson` → 開いている同じ通報があればその ID を返す → 24 時間の件数 → `atomic(ctx, "report.create", input, guard, { id }, [INSERT reports, ...(block ? blockStatements : [])])` → `ctx.waitUntil` でメール（`emailReady` と `REPORT_MAIL_TO` が無ければ `report_mail_skipped` のログだけ）。
- [ ] **Step 4: 通ることを確かめる** — `bun run test -- tests/reports.test.ts tests/account-deletion.test.ts` と `bun run preflight`。Expected: PASS。
- [ ] **Step 5: コミット** — `feat(api): accept reports on messages and people and mail the operator`

### Task 6: 利用停止と、投稿の削除の共通化

**Files:**
- Create: `packages/api/src/message-deletion.ts`
- Modify: `packages/api/src/services.ts:1453-1509`（`deleteMessage` が共通の雛形を使う）
- Modify: `packages/auth/src/index.ts:219-227`（`hooks.before` の SELECT に `AND u.suspended_at IS NULL`）、`:270-297`（`session.create.before` の最初で、`suspended_at` があれば `APIError("FORBIDDEN", { message: 利用停止の文言 })`）
- Modify: `apps/server/src/security.ts:28,67,80,86`（`AND u.suspended_at IS NULL`）
- Test: `tests/suspension.test.ts`

**Interfaces:**
- Produces:
  - `MESSAGE_DELETION_SQL: readonly [string, string, string]` — 今の 3 文（`UPDATE messages ...`、`DELETE FROM attachment_links ...`、`DELETE FROM notifications WHERE message_id=?`）を `?` の雛形にしたもの。`UPDATE` の本人・版の条件は、本人の削除のときだけ `deleteMessage` が足す（雛形は `WHERE id=? AND deleted_at IS NULL` まで）。
  - `messageDeletionValues(messageId: string, now: string): unknown[][]` — 3 文それぞれの引数。
  - `SUSPEND_SQL: readonly string[]` と `UNSUSPEND_SQL: readonly string[]` — 利用停止（`UPDATE user SET suspended_at=? WHERE id=? AND deleted_at IS NULL`、`DELETE FROM session WHERE user_id=?`、`UPDATE invitations SET revoked=1 WHERE inviter_id=? AND accepted_by IS NULL AND revoked=0`）と解除（`UPDATE user SET suspended_at=NULL WHERE id=?`）。Task 7 が使う。

- [ ] **Step 1: 失敗するテストを書く**:
  - `it("deletes another user's message with the shared statements")`: `MESSAGE_DELETION_SQL` を D1 で直接流すと、本文が置き換わり、メンション・添付のリンク・通知が消える。
  - `it("rejects a suspended user everywhere")`: `SUSPEND_SQL` を demo-member に流す → 開発のクッキー（`taskroom_dev=demo-member`）の API が `UNAUTHORIZED`、同期の WebSocket の接続の再確認で外れる、member が送った未受け入れの招待が `revoked=1`。`UNSUSPEND_SQL` で API が戻る。
  - `it("refuses to create a session for a suspended user")`: 本番のセッションの準備（`tests/account-deletion.test.ts:949-1030`）で登録した人を利用停止 → `/api/auth/sign-in/email` が 403、`message` が `このアカウントは利用停止中です。お問い合わせ: info@crelo.dev`、`session` の行が増えない。
- [ ] **Step 2: 失敗を確かめる** — `bun run test -- tests/suspension.test.ts`。Expected: FAIL（`message-deletion` が無い）。
- [ ] **Step 3: 共通の雛形・利用停止の確認を書く**（Interfaces のとおり）。
- [ ] **Step 4: 通ることを確かめる** — `bun run test -- tests/suspension.test.ts` と、本人の削除の既存のテスト（`grep -l "このメッセージは削除されました" tests` で探す）。Expected: PASS（本人の削除の動きが変わらない）。
- [ ] **Step 5: コミット** — `feat(auth): suspend accounts and share the message deletion statements`

### Task 7: 持ち主のコマンド `scripts/moderation.ts`

**Files:**
- Create: `scripts/moderation.ts`
- Modify: `package.json`（`"moderation": "bun scripts/moderation.ts"`）
- Test: `tests/moderation-script.test.ts`

**Interfaces:**
- Consumes: Task 6 の `MESSAGE_DELETION_SQL`・`messageDeletionValues`・`SUSPEND_SQL`・`UNSUSPEND_SQL`。
- Produces:
  - `parseCommand(argv: string[]): ModerationCommand`（`list` / `show <id>` / `close <id> resolved|dismissed "<メモ>"` / `delete-message <id>` / `suspend <id> "<理由>"` / `unsuspend <id>`、末尾に任意の `--local`）。不正な入力は `Error` を投げ、使い方を出して終了コード 1。
  - `inlineSql(template: string, values: (string | number | null)[]): string`（決定 8）。
  - `commandSql(command: ModerationCommand, now: Date): string` — 1 つの SQL の文字列（複数の文は `;` でつなぐ）。`suspend` の理由は `reports` に残す場所が無いので、`close` のメモで残す運用にし、`suspend` の SQL には入れない（理由の引数は、コマンドの出力に表示するだけ）。
  - 実行: `node node_modules/wrangler/bin/wrangler.js d1 execute taskroom --remote --json --command <sql> --config apps/server/wrangler.jsonc`（`--local` のときは `--local`）。`list`・`show` は結果の表を整えて出す。

- [ ] **Step 1: 失敗するテストを書く**:
  - `it("rejects unsafe ids and control characters")`: `delete-message "a'; DROP TABLE user;--"` と、改行を含むメモが `Error`。
  - `it("escapes quotes in notes")`: `inlineSql("SELECT ?", ["it's"])` が `SELECT 'it''s'`。
  - `it("runs the generated SQL against D1")`: Miniflare の D1 に `commandSql` の結果を `exec` で流す → `delete-message` で本文が置き換わる、`suspend` で `suspended_at` が入り、セッションが消える、`close` で `status`・`resolution`・`closed_at` が入る、`list` が開いている通報だけを古い順に返す。
- [ ] **Step 2: 失敗を確かめる** — `bun run test -- tests/moderation-script.test.ts`。Expected: FAIL（モジュールが無い）。
- [ ] **Step 3: `scripts/moderation.ts` を書く**（実行部分は `if (import.meta.main)` の中だけにして、テストから関数を読み込めるようにする）。
- [ ] **Step 4: 通ることを確かめる** — `bun run test -- tests/moderation-script.test.ts` と、ローカルの D1 に対する `bun run moderation list --local`。Expected: PASS、空の一覧が出る。
- [ ] **Step 5: コミット** — `feat(ops): add moderation commands for reports, deletions and suspensions`

### Task 8: 利用規約・プライバシーポリシー・手順書

**Files:**
- Modify: `apps/web/src/components/LegalPages.tsx:298-314`（第3条に、嫌がらせ・いじめ、差別、性的・暴力的な内容、なりすましを 1 つずつの `<li>` で、最後の「そのほか…」の前に足す）、第3条の後に新しい第4条（通報とブロック。設計書 5章の 3 文）を入れ、以降の条の番号を 1 つずつ繰り下げる。制定日の下に改定日 `2026年11月1日改定` を足す。
- Modify: 同じファイルの `PrivacyPolicy` の 2（取得する情報）に「通報とブロック」の小見出し、8（保存期間と削除）に「通報は、対応を終えてから 1 年で削除します。ブロックの記録は、解除か退会で削除します。」。見出しの番号と `id` は変えない（`e2e/legal-pages.spec.ts:42,55` が見ている）。
- Modify: `docs/OPERATIONS.md`（`## 通報とブロック` を `## 退会とホストの譲渡` の後に足す。内容は設計書 4章の「手順書」。`## ログ` に `report_mail_failed`・`report_mail_skipped` を足す）
- Modify: `docs/STATUS.md`（先頭に、この PR の内容と未確認のこと: 画面は PR 2・3、本番のメールの実際の届き方）
- Test: `e2e/legal-pages.spec.ts`

- [ ] **Step 1: 失敗するテストを書く** — `e2e/legal-pages.spec.ts` に `test("terms forbid abuse and promise a 24-hour review")`: 利用規約のページに `第4条（通報とブロック）` の見出しと、`通報を24時間以内に確認し` を含む文がある。
- [ ] **Step 2: 失敗を確かめる** — `bunx playwright test e2e/legal-pages.spec.ts`。Expected: FAIL。
- [ ] **Step 3: 文面と手順書を書く**。
- [ ] **Step 4: 通ることを確かめる** — `bunx playwright test e2e/legal-pages.spec.ts` と、最後に全体の `bun run ci:build`。Expected: PASS。
- [ ] **Step 5: コミット** — `docs: add reporting and blocking to the terms, privacy policy and operations guide`
