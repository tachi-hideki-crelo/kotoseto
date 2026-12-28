# Web版の公開手順

## 前提

コトセト専用のCloudflareアカウント `3190db9afa5dd4f904afce396da579d8` を使います。旧名称はTaskroomで、既存のリソース名・URLは維持しています。最新の実行済み範囲は `docs/STATUS.md` を参照してください。初期管理者のメールアドレスは `crelo1119@gmail.com` です。

本番のWeb版は独自ドメイン `https://kotoseto.com` で公開します（旧 `https://taskroom.crelo1119.workers.dev` はAPKの配布とインストール済みアプリのAPI用に残します）。D1・非公開R2・Google OAuth・Worker Secretsも新アカウントへ設定済みです。パスワード・トークン・GoogleのクライアントシークレットをチャットやGitへ貼り付けないでください。CLIの対話入力またはCloudflareのSecrets画面へ直接入力します。

## 1. Cloudflareと保存先

リポジトリのルートでログインし、対象アカウントを確認します。CLIの `whoami` が上記IDのTaskroom専用アカウントを示すまで、以下の作成・公開コマンドは実行しません。D1 `taskroom`（ID `d3cbf823-65d1-4cff-93aa-b780202774cf`）は作成・初期マイグレーション済み、R2の2バケットも作成済みです。作成コマンドを再実行せず、`apps/server/wrangler.jsonc` のアカウント・リソースIDを使います。以下のコードは、別の新規環境を一から作る場合の参考手順です。

```sh
bunx wrangler login
bunx wrangler whoami
CLOUDFLARE_ACCOUNT_ID=<対象アカウントID> bunx wrangler d1 create taskroom --location apac
CLOUDFLARE_ACCOUNT_ID=<対象アカウントID> bunx wrangler r2 bucket create taskroom-files
CLOUDFLARE_ACCOUNT_ID=<対象アカウントID> bunx wrangler r2 bucket create taskroom-backups
```

通常のOAuthコールバックが待ち時間内に戻らない場合は、公式のデバイス認証を利用できます。表示されたコードをCloudflare公式画面で確認し、対象アカウントと許可内容を確認して承認します。

```sh
bunx wrangler login --device --scopes account:read user:read workers:write workers_scripts:write workers_tail:read d1:write
```

新アカウントのR2は有効化済みです。FILES/BACKUPSとも公開ドメイン・r2.devの公開アクセスを有効にしません。WranglerのR2一覧コマンドは設定ファイルの `account_id` だけでは別アカウントを選択したため、**R2のCLI操作では必ず `CLOUDFLARE_ACCOUNT_ID=3190db9afa5dd4f904afce396da579d8` を明示**してください。

`apps/server/wrangler.jsonc` に次を設定します。

- `account_id`: 利用するCloudflareアカウントID。複数アカウント間の取り違えを防ぐ
- `d1_databases[0].database_id`: 作成したD1のID
- `vars.APP_ORIGIN`: 実際のHTTPSオリジン。最初は `https://taskroom.<あなたのworkers.devサブドメイン>.workers.dev` を利用可能
- `vars.CLOUDFLARE_ACCOUNT_ID`: 利用するCloudflareアカウントID
- `vars.D1_DATABASE_ID`: 同じD1 ID（週次SQLコピー用）

`bun run preflight` は、`account_id` の明示と `vars.CLOUDFLARE_ACCOUNT_ID`・`vars.D1_DATABASE_ID` の一致を確認します。プランの切り替え（`PLAN_LIMITS_ENABLED`）は、`"true"` か `"false"` で必ず書きます。`"true"` のときは、`REVENUECAT_PROJECT_ID`・`REVENUECAT_WEB_KEY`・`REVENUECAT_ENVIRONMENT` が `vars` に揃っていなければ止まります（[運用と復元](OPERATIONS.md) の「設定する値」）。作成・公開前にはCLIの認証先メールアドレスも目視で確認します。

本番名・バケット名を変更する場合は、設定と以下のコマンドを同じ名前にそろえます。開発用・E2E用の設定ファイルはデプロイしません。

## 独自ドメイン（kotoseto.com）

`kotoseto.com` はCloudflare Registrarで登録し、Worker `taskroom` と同じCloudflareアカウントのDNSで管理します。`APP_ORIGIN` は `https://kotoseto.com` です。公開前に次を行います。

1. CloudflareのWorkers & Pages → `taskroom` → Settings → Domains & Routes で、カスタムドメイン `kotoseto.com` と `www.kotoseto.com` を追加します。デプロイ用APIトークンにゾーン権限を足さなくて済むよう、ドメインの追加はダッシュボードで行います。
2. Google Cloud Consoleの `Taskroom Web` クライアントに、承認済みJavaScript生成元 `https://kotoseto.com` と、リダイレクトURI `https://kotoseto.com/api/auth/callback/google` を追加します。旧URL（`taskroom.crelo1119.workers.dev`）はクライアントに登録しません（理由と現状は「2. Googleログイン」）。
3. 確認メールの差出人 `kotoseto@crelo.dev` は変更しません（`crelo.dev` のDKIM設定のまま）。
4. `www.kotoseto.com` を `https://kotoseto.com` へ移すため、CloudflareのダッシュボードでRules → Redirect Rules → テンプレート「Redirect from WWW to Root」を作成します（301、パスとクエリを維持）。静的な画面はWorkerを通らずアセット配信から返されるため、Workerのコードでは `www` を移せません。
5. 公開後、Google Search Consoleに `https://kotoseto.com` を登録し、`https://kotoseto.com/sitemap.xml` を送信します。

Androidアプリは、接続先を `https://kotoseto.com` にした版（0.1.35）から切り替わります。更新APKの配布先は、旧アプリが受け付けるホストだけを許可しているため、当面 `taskroom.crelo1119.workers.dev` のままです。

## 2. Googleログイン

Google Authのユーザー向けブランディングは「コトセト」と新アイコンに変更済みです。以下のプロジェクト名・クライアント名は管理用の識別子として継続します。

Google Cloudの専用プロジェクトは `Taskroom`（`quixotic-hash-509813-e7`）です。既存の `Taskroom Web` クライアントの承認済みJavaScript生成元は `https://kotoseto.com`、リダイレクトURIは `https://kotoseto.com/api/auth/callback/google` だけです（2026-10-31に確認。workers.dev のURLは残っていません）。サーバーは `APP_ORIGIN` を基準にリダイレクトURIを作るため（`packages/auth/src/index.ts` の `baseURL: env.APP_ORIGIN`）、Googleから戻る先は常に `kotoseto.com` です。新しいクライアントシークレットをWorkerへ登録し、初期管理者のGoogleログインを確認済みです。旧シークレットは無効化しました（反映に時間がかかる場合があります）。

> [!NOTE]
> ブラウザーでのGoogleログインは `https://kotoseto.com` から始めてください。`taskroom.crelo1119.workers.dev` の画面からGoogleログインを始めると、ログインの要求の送信元（Origin）が `APP_ORIGIN` と違うため、サーバーが403で拒否します（`apps/server/src/security.ts` の `validOrigin`）。仮にここを通しても、ログインの途中で使うcookie（state）が `workers.dev` 側に保存され、`kotoseto.com` に戻ったときに読めないため、ログインは完了しません。Googleから戻る先はクライアントの設定ではなく `APP_ORIGIN` で決まるので、旧URLをクライアントに戻しても、戻る先は変わりません。

[Google Cloud Consoleの認証情報](https://console.cloud.google.com/apis/credentials)で既存の `Taskroom Web` クライアントを管理します。別の環境を新設するときは次のURLを設定します。

- JavaScriptのオリジン: `APP_ORIGIN` と同じ値
- 承認済みリダイレクトURI: `<APP_ORIGIN>/api/auth/callback/google`
- 同意画面: Googleアカウント情報のopenid/email/profileを使用

同意画面（Google Auth Platform）は、2026-10-31（日本時間）に「テスト中」から「本番環境」へ公開しました。テストユーザーへの追加は不要で、Googleアカウントがあれば誰でもGoogleでログインできます。ブランディングには、ホームページ `https://kotoseto.com`、プライバシーポリシー `https://kotoseto.com/privacy`、利用規約 `https://kotoseto.com/terms` を登録しています（ページは `apps/web/src/components/LegalPages.tsx`）。URLを変えるときは、ここも直してください。

- ログイン（openid/email/profile）は、Googleの確認なしで警告も出ません。
- Googleカレンダー連携の `calendar.app.created`・`calendar.calendarlist.readonly` は、Googleの確認をまだ受けていません。連携するときは「確認されていないアプリ」の警告が出ます。確認が済むまでの間に新たに許可できる利用者は、合計100人までです（この枠はプロジェクトの全期間で数え、リセットされません）。使った人数は、Google Auth Platformの「対象」ページの「OAuth ユーザー数の上限」に出ます。100人に達すると、新しい人はカレンダー連携を許可できなくなる（ログインは影響を受けない）ので、近づいたら確認の申請を急いでください。確認の申請は、ストアでの公開に合わせて行います（データアクセスへのスコープの登録と、使い方の動画などが必要です）。
- ブランドの確認は、2026-10-31（日本時間）に済ませました。検証センターのブランディングは「検証済みで、ユーザーに表示されています」で、Googleのログイン画面には「「コトセト」に移動」と出ます。
  - `kotoseto.com` は、同じGoogleアカウント（crelo1119@gmail.com）のSearch Consoleで、ドメイン プロパティとして所有確認済みです（方法は「ドメイン名プロバイダ」。CloudflareのDNSに `google-site-verification=` で始まるTXTレコードがあります）。このTXTレコードを消すと、ブランドの確認も外れることがあるので、消さないでください。
  - 承認済みドメインは `kotoseto.com` だけにしました。どのOAuthクライアントでも使っていなかった `wild-firefly-c7d4.workers.dev` と `crelo1119.workers.dev` は、確認の前に外しました（ブランドの確認には、承認済みドメインがすべてSearch Consoleで所有確認されている必要があり、workers.dev は確認できないため）。新しいドメインをOAuthクライアントに足すときは、先にSearch Consoleで所有確認してください。
  - 確認は、ブランディングページ右上の「情報と概要」→「ブランディングを確認」で自動で行われ、数分で通りました。通ったあと「ブランディングを公開」を押して、ユーザーに表示しています（確認の結果は、公開しないと7日で切れます）。
  - アプリ名・ロゴ・ホームページ・プライバシーポリシー・利用規約・承認済みドメインを変えると、もう一度確認が要ります。変えたら、同じ手順で確認して公開してください。Googleから質問のメール（デベロッパーの連絡先 crelo1119@gmail.com 宛て）が来たら、内容を確かめて返信します。

アプリ側の新規登録は招待なしで誰でもできます。登録すると共通のワークスペースに入りますが、Googleログインだけで未参加プロジェクトを閲覧することはできません。

## Appleでサインイン

Web・Android・iOSのいずれも、次の4つのSecretがすべて揃ったときだけAppleのボタンを出します（1つでも欠けると、Googleと同じく、どこにも出しません。`/api/config` の `appleReady`）。

| Secret | 内容 |
| --- | --- |
| `APPLE_TEAM_ID` | Apple DeveloperのチームID（10文字） |
| `APPLE_KEY_ID` | Sign in with Appleを有効にしたキーのID |
| `APPLE_PRIVATE_KEY` | そのキーの `.p8` ファイルの中身（`-----BEGIN PRIVATE KEY-----` から始まる文字列） |
| `APPLE_SERVICE_ID` | Services ID（WebとAndroidのクライアントID） |

登録は持ち主が自分のターミナルで行います（Claudeは実行しません）。値をチャット、Git、ログに貼らないでください。

```sh
cd apps/server
bunx wrangler secret put APPLE_TEAM_ID
bunx wrangler secret put APPLE_KEY_ID
bunx wrangler secret put APPLE_SERVICE_ID
bunx wrangler secret put APPLE_PRIVATE_KEY < key.p8
```

4つが揃うと、再デプロイなしで、次のリクエストからボタンが出ます。`.p8` はAppleから1回しかダウンロードできません。パスワード管理ツールなどに保管し、登録が済んだらリポジトリの外のファイルを消してください。

- Apple Developerで、Services IDに `kotoseto.com` をドメイン、`https://kotoseto.com/api/auth/callback/apple` をReturn URLとして登録します。iOSアプリのBundle IDは `dev.crelo.kotoseto` で、Sign in with Appleを有効にします（iOSはBundle IDのまま、Services IDは使いません）。
- Services IDは、Sign in with Appleの設定で、Primary App IDに `dev.crelo.kotoseto`（iOSアプリのApp ID）を選んで、同じグループにします。キーも、そのPrimary App IDに結びつけて作ります。グループが別だと、同じ人でもWeb・AndroidとiOSでAppleの利用者ID（`sub`）とメールの中継アドレスが変わり、アカウントが2つに分かれます。
- クライアントシークレット（ES256のJWT）はWorkerが `.p8` から作り、1時間まで使い回します。Appleのクライアントシークレットは最長6か月で切れますが、このWorkerでは毎回作るので、半年ごとの更新作業は要りません。キーを失効させたときは、新しいキーで `APPLE_KEY_ID` と `APPLE_PRIVATE_KEY` を登録し直します。
- `APPLE_PRIVATE_KEY` はあるのに読めないとき、ログインは止まりません（Appleのボタンだけが失敗します）。サーバーが `{"event":"apple_client_secret_failed"}` を記録するので、キーの貼り付けを確かめます。
- 確認メールの送信元ドメインは、Appleの「Sign in with Apple for Email Communication」にも登録が要ります（`docs/OPERATIONS.md` の「登録・ログインの確認メール」）。

## 3. Secrets

```sh
cd apps/server
bunx wrangler secret put BETTER_AUTH_SECRET
bunx wrangler secret put GOOGLE_CLIENT_ID
bunx wrangler secret put GOOGLE_CLIENT_SECRET
bunx wrangler secret put BACKUP_API_TOKEN
# 新規登録のボット対策を使うときだけ（docs/OPERATIONS.md の「ボット対策」）
bunx wrangler secret put TURNSTILE_SECRET_KEY
```

`BETTER_AUTH_SECRET` は32文字以上の暗号学的な乱数をパスワード管理ツールなどで生成します。開発設定にある公開済みのローカル専用値は使いません。既存の本番秘密鍵を変更すると、セッションや未使用招待リンクに影響します。入れ替えるときは、次の `BETTER_AUTH_SECRETS` を使い、`BETTER_AUTH_SECRET` は書き換えません。

### 秘密鍵の入れ替え（`BETTER_AUTH_SECRETS`）

新しい鍵を `BETTER_AUTH_SECRETS` に `<番号>:<鍵>` の形で登録します（複数あるときはカンマ区切りで、先頭が今の鍵）。

```sh
cd apps/server
# 例: 初回の入れ替えは "2:<32文字以上の新しい乱数>"
bunx wrangler secret put BETTER_AUTH_SECRETS
```

- 登録したあとは、署名（ログインの Cookie・OAuth の state など）と、アプリの HMAC（招待リンク・確認コード・送信数の集計キー）が、先頭の鍵を使います。古い鍵で作った署名は通らなくなるので、**全員のログインが切れます**。
- `BETTER_AUTH_SECRET`（古い鍵）は、入れ替え前に保存した Google / Apple のトークンを読むためだけに残ります。Google カレンダー連携や退会時の連携解除は、つなぎ直さずに動きます。入れ替え後に保存したトークンは `$ba$<番号>$` 付きで、`BETTER_AUTH_SECRETS` の同じ番号の鍵で読みます。
- 送信済みの招待リンクは、保存したハッシュで照合するので、そのまま使えます。ただし、入れ替え前に作った招待のメールの再送はできません（新しく招待し直します）。
- 2回目以降の入れ替えは、新しい鍵を先頭に足します（例: `3:<新しい鍵>,2:<前の鍵>`）。前の鍵で保存したトークンを読むため、前の鍵は消しません。
- 形式が正しくない（空・番号が無い・鍵が32文字未満・番号の重複）ときは、ログインの経路が「ログインの接続設定が必要です」（503）で止まります。古い鍵のまま署名を続けることはありません。

`BACKUP_API_TOKEN` はD1のSQL Export APIが利用できる、対象Cloudflareアカウントに限定したAPIトークンです。グローバルAPIキーは使いません。トークンはバックアップ用Worker Secretにだけ保存します。必要な権限は設定時のCloudflare APIドキュメントと実際のエクスポートで確認してください。

現在の4つのSecretは新Workerに登録済みです。2026-10-10にユーザーの承認を受け、既存のバックアップ用トークンをコトセト専用アカウント `3190db9afa5dd4f904afce396da579d8` のD1 Edit権限へ変更しました。有効期限は画面表示で2027-09-28のままです。CloudflareのUIでは個別D1へ限定できなかったため、同アカウントに将来追加されるD1も編集・削除の対象になります。Workerはこの権限をSQL Exportに使用します。トークン値を再発行せず、既存の非公開 `BACKUP_API_TOKEN` を維持しています。期限前の更新を運用予定に入れてください。

## 4. マイグレーションと公開

リポジトリのルートへ戻って実行します。

`0003_mobile.sql` は2026-09-27に、専用アカウントの既存D1へ更新前のSQLエクスポートを取ってから適用済みです。再適用は不要です。今後のスキーマ変更は新しい連番マイグレーションで行います。

```sh
bun run preflight
bun run lint
bun run check-types
bun run test
bun run test:e2e
(cd apps/server && CLOUDFLARE_ACCOUNT_ID=3190db9afa5dd4f904afce396da579d8 bunx wrangler d1 migrations apply taskroom --remote)
bun run deploy
```

上記コマンドは初回公開時に成功済みです。`db:seed:local` は本番に対して実行しません。本番は初期管理者のGoogleログイン時に空のワークスペースを作成しました。プロジェクトを作成後、「メンバー」から招待先メールアドレスを指定すると、アプリが招待メールを送信します（送信設定と上限は [運用と復元](OPERATIONS.md) を参照）。メールが届かない場合は、発行されたリンクを本人へ共有しても参加できます。

### GitHubからの自動公開

`.github/workflows/deploy.yml` が `tachi-hideki-crelo/kotoseto` の `main` へのpushを検知し、GitHub Actionsで検証してから既存Worker `taskroom` を更新します。手動実行も `main` のみ許可します。実行先はコトセト専用アカウント `3190db9afa5dd4f904afce396da579d8` に固定します。

リポジトリのActions Secret `CLOUDFLARE_API_TOKEN` に、コトセト専用アカウントだけを対象とする `Workers Scripts: Write` のアカウントAPIトークンを登録します。トークン名は `Kotoseto GitHub Actions deploy`、開始日の制限はなく、有効期限は2027-09-27です。トークンは認証確認とデプロイの手順にだけ渡し、コードやログには値を表示しません。失効前にGitHub Secretとトークンを更新してください。GitHubへのSecret登録時は値をチャット、Git、ログに表示しません。

`ci:build` は本番設定チェック、Lint、型検査、Worker/Webのビルド、統合テストを通します。失敗時は公開しません。ブラウザE2EはGitHub Actionsには含めず、Codexからpushする前にローカルで `bun run test:e2e` を実行します。

Workerに登録済みのGoogle OAuth・Better Auth・バックアップ用Secretは実行時に参照します。値をGitHubへ複製しません。D1マイグレーションは自動実行しません。スキーマ変更を含むコミットは、本番DBをバックアップし、`apps/server` で `CLOUDFLARE_ACCOUNT_ID=3190db9afa5dd4f904afce396da579d8 bunx wrangler d1 migrations apply taskroom --remote` を実行して結果を確認してから（環境変数が要る理由は `docs/OPERATIONS.md` の手動退避手順の節） `main` へ反映してください。push後はActionsの成功、対象Worker名とアカウント、`/api/health` とログイン・主要画面を確認します。Preview環境はまだ作らず、別のD1/R2を用意するまで本番以外のブランチは公開しません。

## 5. 公開後の必須確認

1. 初期管理者でGoogleログインし、プロジェクトとタスクを保存できる（本番で確認済み）
2. プロジェクトの招待を受けた別アカウントで参加でき、招待されていないアカウントは、そのプロジェクトを閲覧できない
3. PCとスマホなど別端末の変更が同期する。同時編集時に入力を保持して競合を表示する
4. 添付のダウンロードが参加者に限定され、メンバー削除後は添付・API・同期接続が拒否される
5. 本番URLでPWAのホーム画面追加と、オフライン再読み込みを確認する
6. 定期処理で通知が重複せず、毎日の添付整理が実行される。D1 Time Travelの履歴を読み取りで確認し、週次SQLコピーが非公開R2に保存される（日曜04:00 JST以降、CloudflareのCron EventsとR2オブジェクトで確認）。復元手順は `docs/OPERATIONS.md` を参照
7. CloudflareのWorker CPU時間、リクエスト数、D1 reads/writes/容量、R2容量/操作数を確認する

無料枠で足りるかは本番計測で判断します。ローカルの処理時間はCloudflareのCPU課金時間とは異なります。無断で有料プランへ切り替える処理はありません。
