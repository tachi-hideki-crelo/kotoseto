# ストア掲載に必須の対応 設計書

- 作成日: 2026-10-29
- 対象: 登録の公開、Sign in with Apple、ホストの譲渡と退会、添付容量のホスト別上限

## 目的

App Store と Google Play の審査に通り、一般公開で多くの人が使っても破綻しない状態にする。サブスク課金（別の設計で扱う）を後から載せられる土台にもする。

## 決定事項（持ち主の回答）

| 論点 | 決定 |
|---|---|
| 招待制の登録 | 今回の対応で、誰でも登録できるようにする |
| 退会する人がホストで、ほかのメンバーもいるプロジェクト | 退会前に本人がプロジェクトごとに「譲る」か「削除する」かを選ぶ。ホストの譲渡は普段も使える機能にする |
| 添付容量の数え方 | プロジェクトのホストの容量として数える（メンバーが上げた添付も含む） |

## 現状

- ログインは Google とメール＋パスワード（メール送信の設定があるときだけ）。`packages/auth/src/index.ts` の `databaseHooks.user.create.before` が、招待されたメールアドレス以外の登録を拒否している。
- ワークスペースは `workspace-main` の1つだけ。持ち主は `bootstrapOwner`（`packages/api/src/services.ts`）で入り、ほかの人は招待の受け入れ時に `workspace_members` へ入る。ワークスペースに入っていないと、プロジェクトの作成とレイアウトの保存ができない。利用者の一覧は、同じプロジェクトのメンバーの範囲でしか取得しない。
- 招待の受け入れ（`acceptInvitation`）は、招待先のメールアドレスとログイン中のメールアドレスの一致を求める。
- 退会の機能は無い。`project_members`、`messages.author_id`、`attachments.uploader_id`、`tasks.assignee_id`、`workspaces.owner_id`、`page_layouts`、`mobile_page_layouts`、`notifications`、`invitations.inviter_id` などが、`ON DELETE CASCADE` 無しで `user` を参照している。
- プロジェクトの削除（`deleteProject`）と、退出・追放の共通処理（`departureStatements`）がある。
- 添付の容量は、`attachments` と `profile_avatars` の合計に対してアプリ全体で 5GiB の上限を、アップロードの予約の INSERT で確かめている（`apps/server/src/files.ts`）。
- `projects.host_id` は古いプロジェクトでは NULL で、`projectHostSql` が「管理者がちょうど1人ならその人」を補っている。
- バックアップは、D1 Time Travel（30日）と、R2 の週次 SQL コピー（直近4回）。

## 1. 登録の公開

### 振る舞い

- `user.create.before` の招待の確認を外す。誰でも Google・メール・Apple で登録できる。
- `bootstrapOwner` を、すべての利用者を対象にした `bootstrapWorkspace` に置き換える。
  - 持ち主: 今までどおり `workspace-main` を作って入る。
  - そのほかの人: `workspace-main` があれば `workspace_members` に入る（`INSERT OR IGNORE`）。
  - 見える範囲は、今までどおりプロジェクトのメンバーだけに限る。ワークスペースに入っても、ほかの人のプロジェクトや利用者は見えない。
- 招待リンク（トークン）からの受け入れでは、メールアドレスの一致を求めない。リンクを持っていることを本人の証明とみなす。
  - 受信した招待の一覧（メールアドレスで照合する方）は、今までどおり一致を求める。
  - 1つの招待を受け入れられるのは1人だけ（`accepted_by` で確定する、今の仕組みのまま）。
  - 受け入れたときの `friends.contact_user_id` は、受け入れた人のメールアドレスが招待先のメールアドレス（`invitations.email`）と一致するときだけ、招待した人の友達の行に受け入れた人の ID を入れる。一致しないとき（別のメールアドレスでリンクから参加したとき）は、友達の行を変えない。
- 不正な登録への対策として、Better Auth の `rateLimit.customRules` で次を絞る。
  - `/sign-up/email`: 同じ IP で 10 分に 5 回まで
  - `/sign-in/email`、`/sign-in/social`: 同じ IP で 10 分に 20 回まで
  - 今あるメールの確認コード（`email_confirmed` のセッション）は、そのまま使う。

### 画面

- ログイン画面から「招待されたメールアドレスで」という案内を外し、新規登録を前に出す。
- 初めて開いた人には、今の空の状態の画面をそのまま見せる（初回の案内は今回の範囲外）。

## 2. Sign in with Apple

### 構成

- Better Auth の `apple` プロバイダーを `socialProviders` に加える。
  - `clientId`: Services ID（Web と Android の OAuth 用）
  - `appBundleIdentifier`: `dev.crelo.kotoseto`（iOS のネイティブログインで、ID トークンの宛先として受け入れる）
  - `clientSecret`: Apple の秘密鍵（.p8）で ES256 署名した JWT。`createAuth` を呼ぶときに Web Crypto で作り、有効期限は 1 時間程度にする。同じ Worker の中では有効期限まで使い回す。半年ごとの作り直しを不要にするため。
- `trustedOrigins` に `https://appleid.apple.com` を加える（Apple は `form_post` でコールバックするため）。
- 新しい環境変数（シークレット）: `APPLE_TEAM_ID`、`APPLE_KEY_ID`、`APPLE_PRIVATE_KEY`、`APPLE_SERVICE_ID`。どれかが無いときは Apple ログインを出さない（Google と同じ扱い）。

### 端末ごとの流れ

- iOS: `expo-apple-authentication` の標準ボタンで ID トークンを受け取り、`signIn.social({ provider: "apple", idToken })` を呼ぶ。開発ビルドの作り直しと、App ID の「Sign in with Apple」の有効化が要る。
- Web: ログイン画面に「Appleでサインイン」を加え、OAuth のリダイレクトで行う。
- Android: Better Auth の Expo 連携で、ブラウザを開いて OAuth で行う（Google と同じ流れ）。

### アカウントのまとめ方と名前

- `account.accountLinking` を有効にし、`trustedProviders: ["google", "apple"]` とする。同じメールアドレスで確認済みなら、同じアカウントにまとめる。
- メールを隠した場合（`@privaterelay.appleid.com`）は、別のアカウントになる。ログイン画面に一言の注意を出す。
- Apple から名前が届かないとき（2回目以降のログインや、利用者が共有しなかったとき）は、名前を「ユーザー」にする。プロフィールで変えられる。

### 持ち主の作業

1. App ID `dev.crelo.kotoseto` で「Sign in with Apple」を有効にする。
2. Services ID を作り、ドメイン `kotoseto.com` と戻り先 `https://kotoseto.com/api/auth/callback/apple` を登録する。
3. 鍵（.p8）を作り、Key ID と Team ID を控える。
4. 「Sign in with Apple for Email Communication」に、メールの送信元ドメイン（`AUTH_MAIL_FROM` のドメイン）を登録する。これをしないと、メールを隠した人に確認コードと再設定のメールが届かない。
5. `wrangler secret put` で上の4つのシークレットを登録する。
6. App Store と Google Play の審査用のアカウントを用意する（次の節）。

### 審査用のアカウント

ログインのたびにメールの確認コードを求めるため、審査担当者はそのままではログインできない。

- 新しいシークレット `REVIEW_ACCOUNT_EMAIL` に1つだけメールアドレスを登録する。
- このメールアドレスでの「メール＋パスワード」のログインに限り、確認コードを省く（セッションを作るときに `emailConfirmed` を真にする）。Google と Apple でのログインには効かせない。
- パスワードは12文字以上の長いものにし、審査の申請欄だけに書く。
- 中身は、ほかのメンバーがいない普通の無料アカウントにする。
- 使ったことはログに `review_account_login` として残す。シークレットを消せば普通のアカウントに戻るが、AppleとGoogleはアップデートのたびに審査するため、審査のあとも消さずに残す（2026-10-31（日本時間）に持ち主が決定。`docs/OPERATIONS.md`）。

## 3. ホストの譲渡

### API

`project.transferHost({ projectId, userId, operationId })`

- 呼べるのは今のホストだけ（`projectHostGuard`）。
- 譲る相手は、そのプロジェクトのメンバーで、自分以外。
- 1回の D1 バッチで次を行う。
  - `projects.host_id` を相手にする。
  - 相手の `project_members.role` を `admin` にする。
  - 前のホストは `admin` のまま残る。
  - 相手に画面内通知を作る（「〇〇さんから、プロジェクト〇〇のホストを引き継ぎました」）。
- 操作 ID による再送の重複防止（`replayOperation` と `atomic`）を使う。
- 容量の上限は確かめない。新しいホストが上限を超えた場合は、新しいアップロードだけが止まる（5章）。

### 画面

- Web とアプリの、プロジェクトの設定のメンバー一覧に「ホストを譲る」を加える。確認ダイアログを出す。

## 4. 退会

### 画面（Web とアプリの両方）

設定 → アカウント → 退会

1. **ホストのプロジェクト**: ほかのメンバーもいるプロジェクトを並べ、それぞれ「譲る相手を選ぶ」か「削除する」を選ぶ。全部選ぶまで次へ進めない。自分しかいないプロジェクトは「削除されます」とだけ表示する。
2. **確認**: 消えるものと残るものを示す。
   - 消える: 名前、メールアドレス、アイコン、プロフィール、個人メモ、表示設定、ウィジェットの設定、通知、ともだちリスト、端末の登録、Googleカレンダー連携、自分だけのプロジェクト、削除を選んだプロジェクト
   - 残る: ほかの人のプロジェクトでの投稿・作ったタスク・添付（「退会したユーザー」と表示）
   - Google 側: コトセトが作った専用カレンダーは、Google カレンダーに残る。不要なら Google 側で消してもらう。
   - バックアップ: 消したデータは、最長で約35日後にバックアップからも消える。
3. **確定**: 「退会する」と入力して確定する。完了したらログアウトし、ログイン画面に戻す。

Web には、ログインしていなくても読める案内ページ `/account-deletion` を置く（退会の手順と、ログインしてから退会する流れへのリンク）。Google Play の「データ削除」欄に、この URL を登録する。

### API

`account.prepareDeletion()`: ホストのプロジェクトを「ほかのメンバーがいるもの（メンバー一覧つき）」と「自分だけのもの」に分けて返す。

`account.delete({ decisions, confirmation, operationId })`

- `decisions`: `{ projectId, action: "transfer", userId }` または `{ projectId, action: "delete" }` の配列。
- `confirmation` は `"退会する"` でなければ拒否する。
- ほかのメンバーがいるホストのプロジェクトすべてに、決定があることを確かめる。準備の後にメンバーが増減して食い違ったら、`CONFLICT` を返して画面を作り直させる。

処理の順番:

1. **ログインの許可の取り消し（失敗しても続ける）**: `account` に Apple の更新トークンがあれば `https://appleid.apple.com/auth/revoke` を、Google の更新トークンがあれば `https://oauth2.googleapis.com/revoke` を呼ぶ。失敗したら、秘密情報を含まない `token_revoke_failed` をログに残す。
2. **1回の D1 バッチ**（どれかが失敗したら何も変わらない）。
   - 譲るプロジェクト: 3章と同じ文。
   - 削除するプロジェクトと、自分だけのプロジェクト: `deleteProject` の文を関数に切り出して流用する。
   - 残るほかのプロジェクト: プロジェクトごとに `departureStatements` を流用する（担当の解除、通知の削除、招待の取り消し、定期タスクの停止）。
   - 個人のデータの削除: `personal_notes`、`page_layouts`、`mobile_page_layouts`、`widget_slots`、`notifications`、`push_devices`（`push_deliveries` は連鎖で消える）、`friends`（自分の行。相手の行の `contact_user_id` は外部キーで NULL になる）、`user_profiles`、`profile_avatars`（R2 の実体は `file_deletions` に入れて既存の定期処理で消す）、`google_calendar_connections` と `google_calendar_events`、完了の表示設定、チャットの既読、`session`、`account`、`verification`（自分のメールアドレス宛て）、`workspace_members`。
   - `user` の行は消さずに匿名にする: `name="退会したユーザー"`、`email="deleted-<user.id>@deleted.invalid"`、`image=NULL`、新しい列 `deleted_at` に日時。投稿などからの参照を壊さずに個人情報を消すため。元のメールアドレスで、もう一度登録できる。
3. 影響したプロジェクトと利用者に、WebSocket で再取得の通知を送る。

### 退会済みの扱い

- 認証のフックで、`deleted_at` が入った利用者のセッションを拒否する（セッションはバッチで消えるが、念のため）。
- `workspaces.owner_id` が退会者を指す場合（持ち主が退会した場合）も、行は残してよい。`bootstrapWorkspace` は `workspace-main` があれば作り直さない。
- 持ち主のメールアドレス（`OWNER_EMAIL`）のアカウントは、運用の事故を避けるため退会できないようにする（画面で理由を出す）。

## 5. 添付容量のホスト別上限

### データ

- 新しい表 `storage_limits(user_id PRIMARY KEY REFERENCES user ON DELETE CASCADE, bytes INTEGER NOT NULL CHECK(bytes>0), updated_at TEXT NOT NULL)`。行が無い人は、既定の 1GiB とする。
  - 移行の時点で、ホストとして 1GiB 以上使っている人には、使用量の 1.5 倍か 5GiB の大きい方を入れる（今の持ち主を想定）。
  - 有料プランを入れるときは、この表の値を書き換える。
- `projects.host_id` が NULL の古いプロジェクトに、`projectHostSql` と同じ規則で値を入れる。決められないもの（管理者が0人または2人以上）は NULL のまま残し、そのプロジェクトへのアップロードは止める。
- `projects(host_id)` に索引を作る。

### 上限の確かめ方

アップロードの予約の INSERT（`apps/server/src/files.ts`）の条件を、次に置き換える。

```
(SELECT COALESCE(SUM(a.size),0) FROM attachments a JOIN projects p ON p.id=a.project_id WHERE p.host_id=<対象プロジェクトのホスト>) + <今回のサイズ>
  <= COALESCE((SELECT bytes FROM storage_limits WHERE user_id=<ホスト>), 1073741824)
AND (アプリ全体の合計) + <今回のサイズ> <= <STORAGE_TOTAL_LIMIT_BYTES>
```

- 1つの INSERT の中で確かめるので、同時にアップロードされても上限を超えない（今の仕組みと同じ）。
- 準備中（`ready=0`）の予約も数える。
- アイコン（`profile_avatars`）は1件2MiBまでなので、ホストの容量には数えない。アプリ全体の合計には今までどおり数える。
- アプリ全体の上限は環境変数 `STORAGE_TOTAL_LIMIT_BYTES`（既定 100GiB）にする。R2 の費用を守る最後の安全装置。
- 上限を超えたら新しいアップロードだけを止め、今ある添付は消さない。添付を消せば、その分は空く。

### 表示

- 設定に「添付の容量: 320MB / 1GB（ホストのプロジェクトの合計）」を出す。新しい API `storage.usage()` を作る。
- 上限で止まったときの文言:
  - ホスト本人: 「添付の容量が上限（1GB）に達しています。不要な添付を削除してください」
  - メンバー: 「このプロジェクトのホストの添付の容量が上限に達しています」
  - アプリ全体の上限: 「現在アップロードを受け付けられません。時間をおいてお試しください」（ログに `storage_total_limit` を残す）

## エラーと例外の扱い

- 退会のバッチが失敗した場合: 何も変わらない。ログインの許可の取り消しだけが済んでいる可能性があるが、次のログインで許可し直せば使える。画面にはもう一度の操作を案内する。
- 退会の応答が途中で失われた場合: 同じ操作 ID で再送すると、記録済みの結果を返す（今の `replayOperation` と同じ）。
- ホストの譲渡と同時に相手が退出した場合: バッチの条件（相手がメンバーであること）で失敗させ、`CONFLICT` を返す。

## テスト

- サーバーのテスト（vitest）
  - 招待なしで登録でき、プロジェクトを作れる。
  - 招待リンクで、メールアドレスが違う人も参加でき、2人目は参加できない。
  - 登録の回数制限が効く。
  - Apple の ID トークンでの登録とログイン（検証の部分は差し替えて試す）、同じメールアドレスのアカウントのまとめ、名前が無いときの扱い。
  - 審査用のアカウント: 登録したメールアドレスのパスワードログインだけ確認コードが省かれ、Google と Apple、ほかのメールアドレスでは省かれない。シークレットが無いときは誰も省かれない。
  - ホストの譲渡: ホスト以外は呼べない、メンバー以外には譲れない、前のホストが管理者で残る。
  - 退会: 決定の不足と食い違いで拒否する、譲渡・削除・退出が反映される、個人情報が残らない（名前・メールアドレス・アイコン・プロフィール・メモなど）、ほかの人の投稿とタスクが残る、外部キーのエラーが起きない、同じメールアドレスで再登録できる、持ち主は退会できない、同じ操作 ID の再送で二重に実行されない。
  - 容量: ホストごとに数える、メンバーのアップロードもホストに数える、上限を超える予約を拒否する、`storage_limits` の値が効く、全体の上限が効く、ホストが決まらないプロジェクトへのアップロードを止める。
- E2E（Playwright）: Web の退会の流れ（プロジェクトを譲る・削除するを選んで退会し、ログイン画面に戻る）と、ホストの譲渡。
- アプリ: 型検査と JavaScript の書き出し。iOS の Apple ログインは、開発ビルドで実機かシミュレーターで確かめる。

## PR の分け方

1. **登録の公開**: 招待の確認を外す、`bootstrapWorkspace`、招待リンクの受け入れ、回数制限、ログイン画面の文言、審査用のアカウント。
2. **容量の上限**: `storage_limits`、`host_id` の補完と索引、予約の条件、使用量の表示。
3. **ホストの譲渡と退会**: 譲渡の API と画面、退会の API と画面（Web とアプリ）、`/account-deletion` の案内ページ、`user.deleted_at`。
4. **Sign in with Apple**: 持ち主の Apple 側の設定が済んでから。プロバイダーの設定、鍵の JWT、iOS の標準ボタン、Web と Android のボタン、`accountLinking`。

2 は 1 と独立しているので、先に出してもよい。3 は 2 の後にする（ホストの譲渡が容量に関わるため）。

## 範囲外

- サブスク課金（プラン、ストアの課金、RevenueCat）
- 初回の使い方の案内とテンプレート
- 利用規約・プライバシーポリシー・特定商取引法に基づく表記の文面（退会とバックアップの記述は、ここで決めた内容に合わせる）
- 複数のワークスペース
