# 運用と復元

## 同期・競合・障害

変更はD1に保存してから、プロジェクト参加者のWebSocketへ変更通知を送ります。通知には本文を含めません。通知後、再接続・画面復帰時、表示中の60秒間隔で再取得します。通知に失敗しても保存は取り消しません。

タスク・投稿・個人レイアウトは更新番号で競合を検知します。タスクの編集画面は入力を残し、「最新の内容を読み込む」を選ぶまで上書きしません。操作IDを同じ内容の再送に使用し、D1のバッチで操作記録・タスク・添付リンク・通知を原子的に更新します。操作履歴は現在自動削除しません。

接続できない場合は保存済みタスクの閲覧だけを許可します。APIの本文や添付ファイルはService Workerにキャッシュしません。IndexedDBはユーザー別で24時間まで保存し、ログアウトと権限剥奪の検知時に消去します。完全オフラインの端末へ権限剥奪を即時伝えることはできません。

## チャットタブの未読件数

チャットタブの数字は、そのプロジェクトで自分以外の人が投稿した未読メッセージの件数です。0件のときは数字を表示せず、チャットを開くと数字を消します。既読状態はD1にユーザー・プロジェクト別で保存し、同じアカウントの別ブラウザにも同期します。他のメンバーやプロジェクトの既読状態、メンションなどの通知一覧とは分離しています。

表示した最新投稿のIDをサーバーで検証し、その投稿の到着順まで既読にします。端末の時刻は使わず、遅れて届いた既読リクエストも既読位置を戻しません。表示後に届いた新しい投稿は、通常の会話に表示されてから既読になります。バックグラウンド・検索結果の表示中・オフラインでは自動で既読にしません。保存できなかった場合はチャット内に再試行ボタンを表示し、タブを離れると未読の数字が残ります。

未読件数は全保存投稿を集計するため、スナップショットの200件上限に左右されません。他のプロジェクトで上限に達した場合は、開いたプロジェクトの最新50件を追加取得してから既読にします。取得失敗時は既読にせず、再読み込みを表示します。

公開前に `0005_chat_unread.sql` を適用し、その後に新しいWorkerを公開します。ユーザー別の既読状態と、投稿の到着順を保持するテーブル・自動採番トリガーを追加し、既存投稿にも位置を補完します。既存の投稿は削除せず、導入時は自分以外の既存投稿を未読として扱い、チャットを開くと既読になります。参加権限を取り消すと、そのユーザーの当該プロジェクトの既読状態も外部キーで削除されます。Drizzleの新しい生成SQLにもトリガーと補完処理を含め、Wrangler用の0005と一致させています。

## ログ

```sh
cd apps/server
bunx wrangler tail
```

確認するイベントは `service_failure`、`operation_failed`、`sync_delivery_failed`、`scheduled_job_failed`、`daily_maintenance_step_failed`、`backup_completed`、`backup_failed`、`backup_export_rejected`、`attachment_cleanup_completed`、`attachment_cleanup_failed`、`completed_task_cleanup_completed`、`completed_task_cleanup_backlog`、`completed_task_cleanup_failed`、`push_send_failed`、`push_ticket_failed`、`push_receipt_failed` です。本文・Cookie・OAuth情報・署名付きURLは出力しません。更新失敗は操作IDと分類を記録します。D1 Exportの拒否はHTTPステータスと最大5件の正の整数エラーコードだけを残し、外部APIのメッセージやレスポンス本文は記録しません。

通知は毎分、完了タスク・添付・端末登録の整理は毎日18:00 UTC（翌日03:00 JST）に実行します。R2へのSQLコピーは別の週次ジョブで、土曜19:00 UTC（日曜04:00 JST）に実行します。権限のないユーザーへは通知・添付・同期を配信しません。チャットの添付は投稿から7日、タスクの添付は完了から7日で参照期限が切れます。完了済みタスクを期限内に再開すると、次に完了するまでタスク側の期限は停止します。チャットとタスクで共有するファイルは、両方の参照期限が切れてから削除します。アクセス・再添付は期限時点で拒否し、物理削除は次の日次ジョブで行います。未使用添付は24時間経過後に整理します。R2削除は1回最大15件で、失敗したファイルは次回再試行します。15件を超える滞留がある場合は次回以降のジョブで削除されます。

## 完了タスクの履歴と1年保存

Webの通常取得は未完了タスク最大2,000件と直近の完了タスク最大50件に分けます。個人設定の非表示は通常のビューに適用します。「過去のタスク」はタスクビュー・チャットの横のタブから開きます。タブを選択したときだけ、非表示分を含む完了履歴を新しい順に50件ずつ取得します。完了日時とIDを組み合わせたカーソルを使用し、スクロール中の重複を防ぎます。プロジェクトと自分の担当タスクの範囲をサーバーで認可し、履歴内の検索もサーバーで行います。履歴は端末の永続キャッシュに追加せず、オフラインでは通常の取得済みタスクのみ閲覧できます。旧クライアントの `snapshot()` は従来の上限付き取得を維持し、Webは `completedHistory: true` を指定します。

TOPの件数と進捗は参加中のプロジェクトの全保存タスクをDBで集計し、読み込んだ履歴件数・個人の非表示設定に左右されません。期限別の集計は日本時間を基準に30秒ごとに更新します。集計の基準日時は読み取り専用のパラメーターで、保存期間や削除日時には影響しません。

TOPの各カードを選択すると、同じプロジェクト・担当範囲と期限条件のタスク詳細一覧を開きます。更新日時とIDのカーソルで50件ずつ読み込み、スクロールで続きを取得します。個人設定で非表示にした完了タスクも含みます。「チームの進捗」には未着手・進行中・完了の件数と完了率を表示します。一覧から個別タスクを開くと、既存の詳細取得・更新処理で最新データを確認します。通信失敗時は再読み込みができ、追加取得の失敗時には取得済み行を保持します。この一覧は端末の永続キャッシュには追加せず、オンラインで取得します。

カードの詳細一覧は枠外のクリック・タップ、閉じるボタン、Escapeキーで閉じられます。枠内の操作や、枠内から枠外へドラッグした場合は閉じません。

「設定とアカウント」も枠外のクリック・タップで閉じられます。設定の変更は自動で保存され、保存中にモーダルを閉じても保存処理は続きます。

保存期間は完了日時から日本時間のカレンダーで1年です。2月29日の完了は翌年2月28日の同時刻を期限にします。完了後の編集では完了日時を維持し、未完了に戻して再び完了した場合は新しい完了日時から1年を数えます。旧データで `completed_at` がない場合は `updated_at` を基準にします。日時が不正で期限を判定できない行は削除対象にしません。

毎日03:00 JSTの既存Cronで、期限を過ぎた完了タスクを古い完了日時から最大2,000件削除します。これは1回の安全な処理件数で、サービスの保存件数上限ではありません。残りは `completed_task_cleanup_backlog` を記録し、次の日次ジョブで継続します。常時滞留する場合は処理容量や実行頻度を見直してください。タスク通知（配信記録は外部キーで連動）、タスク側の添付リンク、タスク本体を1つのD1バッチで削除します。削除直前にも完了状態と期限を確認するため、再開・再完了したタスクを誤って削除しません。削除バッチの失敗時は全体を取り消し、`TaskCleanupFailed` を記録して次回再試行します。他の日次整理は継続します。

元のチャットやチャット側で共有された添付は、このタスク削除で消しません。未使用になった添付本体は既存の添付整理で処理します。操作の重複実行防止用メタデータと、既存の保存期間内のバックアップはそれぞれ従来の方針を維持します。履歴欄と個人表示設定の説明に、1年後はチーム全員の共有データから削除することを明記しています。

公開前に `0004_completed_history.sql` の履歴・保存期限のインデックスを適用します。既存タスクの更新や削除を行うマイグレーションではありません。Drizzle生成物には、先に `0003_mobile.sql` で反映済みのモバイルテーブルも含まれたため、Wrangler用の0004には新規インデックス2つのみを転記しました。

GitHubの公開用トークンは専用アカウントのWorkers Scripts Writeのみを持ち、D1の変更はできません。DBの変更がある公開では、mainへpushする前に既存の管理画面またはD1への認可があるCLIで未適用のSQLを適用し、作成した索引・テーブル・トリガーを確認します。その後に `d1_migrations` へ適用済みファイル名を記録し、GitHub Actionsの検証・ビルド・Worker公開を進めます。`0005_chat_unread.sql` は未読管理のテーブル・採番トリガーを追加します。DB変更が失敗した場合は新しいWorkerを公開しません。公開トークンの権限を拡張する場合は、対象アカウントとD1の編集・削除リスクを確認して別途承認を得ます。

概要カードはカード全体をドラッグして並び替えられます。並び順と表示項目は個人のレイアウトとして保存します。表示項目の設定を再保存しても既存の並び順を保持します。保存に失敗した場合は直前の並び順へ戻し、再操作の案内を表示します。キーボードではスペースキーで選択、矢印キーで移動、スペースキーで確定、Escapeキーで取り消せます。

タスクの日付はPC・スマホとも月間カレンダーから選択します。PCでは560pxのダイアログと大きな日付ボタンを表示し、小さいスマホ幅では画面に合わせて縮めます。日時付き期限は選んだ日付と日本時間の時刻を組み合わせます。

## バックアップ

### D1標準の復元を基本にする

D1のTime Travelは常時有効で、Workers Freeでは直近7日、Workers Paidでは直近30日の状態へ復元できます。履歴の保存と復元に追加料金はなく、コトセトのR2容量も消費しません。対象DBが `version: production` であることを確認します。[Cloudflare公式のTime Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

専用アカウントへの `wrangler whoami` の確認後、`apps/server` で次の読み取り専用コマンドにより、対象DBと復元地点を確認します。日時はタイムゾーン付きで指定します。確認時点のブックマークも安全な場所へ控えます。

```sh
bunx wrangler d1 info taskroom
bunx wrangler d1 time-travel info taskroom
# 希望する日時へ置き換える。ここでは復元を実行しない
bunx wrangler d1 time-travel info taskroom --timestamp="2026-10-09T03:00:00+09:00"
```

Time Travelでの復元はDB全体を上書きし、復元時点以降の変更も戻します。実行前に対象日時・影響範囲を確認し、アプリへの書き込みを停止します。現在のブックマークと、可能なら現在のSQLを退避してから復元します。復元後にタスク・チャット・参加権限を検証し、書き込みを再開します。特定の行だけを取り戻す場合や別DBへの復元には、下記のSQLコピーを利用します。本番DBを巻き戻す操作は通常の検証では行いません。

### R2へ週1回コピーする

週次ジョブ（土曜19:00 UTC／日曜04:00 JST、Cron `0 19 * * SAT`）がCloudflare D1 SQL Export APIを呼び、非公開 `taskroom-backups` に成功した直近4回分のSQLを保持します。Cloudflareの曜日番号は日曜=1・土曜=7なので、曜日名で指定します。[Cloudflare公式のCron仕様](https://developers.cloudflare.com/workers/configuration/cron-triggers/#supported-cron-expressions)。週次成功が続けば1週間間隔の4地点へ復元でき、最古のコピーは約3〜4週間前になります。既存オブジェクトと復元手順との互換性を保つため、保存キーは引き続き `daily/YYYY-MM-DD.sql` です。日付はUTCで、日曜04:00 JSTのキーは前日の土曜になります。手動で同じ接頭辞へ保存したSQLも4回分に数えます。

SQLはDB全体のコピーで、添付本体を含まず、圧縮も行いません。容量は直近4回分の合計で、新規保存から古いSQLの削除まで一時的に5回分になります。SQLストリームは16MiB単位で処理し、大きなエクスポートではR2 multipart uploadを使用します。未完了のアップロードは中止を試み、完了前に過去の世代を削除しません。エクスポートや保存に失敗した場合、既存SQLを削除せず、`backup_failed` と `scheduled_job_failed` に秘密情報を含まない原因分類を記録します。

### 認証更新後の再実行

次の週次Cronを待たずに認証と保存を確認する場合、専用アカウントのWorker設定で非秘密の変数 `BACKUP_RECOVERY_AT` に、数分先のUTC日時を `YYYY-MM-DDTHH:mm:00.000Z` 形式で設定してデプロイします。指定した1分の毎分Cronだけで、通常の通知ジョブと並行して同じバックアップ処理を実行します。前後の時刻、不正な日時、秒を含む日時は対象外です。公開HTTPエンドポイントは追加していません。Cronの再配信があっても同じUTC日付のキーへ保存されます。

実行ログの `backup_completed` と、非公開R2の新しいSQLオブジェクトの日時・サイズを両方確認し、確認後は `BACKUP_RECOVERY_AT` を削除してデプロイします。過去の日時が残った場合も再実行しません。失敗した場合、`backup_export_rejected` のHTTPステータス・数値コードと `backup_failed` の原因分類から切り分け、Secretの存在だけで成功とは判断しません。通常の週次Cronや4回分の保持設定は変更しません。

Exportが401/403を返した場合は `backup_authorization_check` も確認します。同じWorker Secretでユーザートークンの検証と対象DBのメタデータ参照を独立して行い、一方の失敗で他方を止めません。各リクエストは5秒で打ち切り、HTTPステータス・固定の状態名・有効期間内か・DB参照が成功したかだけを記録します。診断が通信・解析で失敗すると `diagnosticFailure` に最初の失敗段階を残し、`tokenFailureReason` / `databaseFailureReason` にタイムアウト・転送拒否・呼び出し上限・解析失敗・その他の固定分類を記録します。元のExportエラーは保持します。トークンID、DB詳細、応答本文は記録しません。検証自体が拒否される場合はSecretとの対応を確認し、検証やDB参照が成功するのにExportだけ拒否される場合はExportに必要な権限を確認します。根拠なく再発行を繰り返したり権限を広げたりしません。[トークン検証API](https://developers.cloudflare.com/api/resources/user/subresources/tokens/methods/verify/)・[D1参照API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/get/)

2026-10-10 01:52 JSTの本番再実行では、同じSecretでトークン検証200・有効期間内・DB参照200を確認しましたが、D1 Read権限のSQL Exportは401・コード10000でした。ユーザーの承認を受け、既存の `Taskroom D1 backup export` を専用アカウント `3190db9afa5dd4f904afce396da579d8` のD1 Edit権限へ変更しました。対象アカウント、開始日2026-09-27、有効期限2027-09-28、IP制限なしは維持しています。個別DBに限定できないため、将来同アカウントへ追加するD1も編集・削除可能です。WorkerではSQL Exportに使用し、値の再発行とSecretの再入力は行っていません。

変更後の2026-10-10 02:05:31.877 JSTに本番Worker版 `e3df2740-24aa-4ad9-8041-282233125f49` が `backup_completed` を記録しました。非公開R2に `daily/2026-10-09.sql`（画面表示27.66KB、最終更新02:05:31 JST）が作成され、既存の `daily/2026-09-27.sql` と合わせて2件を確認しました。SQL本文・トークン値・署名付きURLは取得していません。再実行用の `BACKUP_RECOVERY_AT=2026-10-09T17:05:00.000Z` は成功後に削除してデプロイ済みです。通常の週次コピーと4回分の保持は維持しています。次の通常週次実行予定は2026-10-11 04:00 JSTで、継続実行の観測とCloudflare D1への実復元は別途必要です。

WorkersではFetchの `redirect: "error"` を使えないため、バックアップ通信は `manual` にして3xxを拒否します。リダイレクトへ認証情報を渡さず、SQLダウンロードも別URLへ自動追従しません。Node.jsだけのモックではこの差を検出できないため、Miniflareの週次Cronでエクスポート・保存と401/403後の診断通信を検証します。

D1のエクスポート中は他のDBリクエストがブロックされます。このため深夜に実行します。バックアップ失敗時は原因を調べ、実データ量で待ち時間・再試行方法を確認してください。[Cloudflare公式の制限](https://developers.cloudflare.com/d1/best-practices/import-export-data/#known-limitations)

`BACKUP_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`D1_DATABASE_ID` が未設定なら失敗を記録します。R2公開アクセスを有効にしません。バックアップにはユーザー情報・認証セッションが含まれるため、端末に取得したSQLも秘密情報として扱い、Gitへ追加しないでください。添付本体はFILESに保持され、DBバックアップには含まれません。

バックアップ用トークンは2027-09-28に期限切れとなる設定です。期限前に専用アカウントのD1 Editという現在の権限・対象を確認して更新し、Workerの `BACKUP_API_TOKEN` には値だけを保存します。値をチャット・コード・ログへ出さず、先頭に `Bearer` を付けません。Cloudflareの開始日と終了日は00:00 UTC基準なので、ローテーション時は開始日を未設定にして即時有効化するか、次回Cronより前に有効となる日時を選びます。更新後は成功ログとR2オブジェクトを両方確認します。WranglerのD1エクスポートは一時的な署名付きURLをターミナルに表示するため、そのログを共有しないでください。[Cloudflare公式のトークン有効期間](https://developers.cloudflare.com/fundamentals/api/how-to/restrict-tokens/)

2026-09-30の確認はログイン期限切れで未実施でした。2026-10-09には401の継続と、手動保存した `daily/2026-09-27.sql` 1件だけの状態を確認しました。この認証不備は上記2026-10-10に解消しました。R2のキーはUTC日付なので、2026-10-10 02:05 JSTの保存キーは `daily/2026-10-09.sql` です。履歴の詳細は `docs/STATUS.md` を参照し、きねや用アカウントにはアクセスしないでください。

CloudflareのR2 CLIは設定ファイルの `account_id` だけでは別アカウントを選択したため、R2操作時は `CLOUDFLARE_ACCOUNT_ID=3190db9afa5dd4f904afce396da579d8` を必ず明示します。この環境変数はログイン先を切り替えるものではありません。**どのD1/R2コマンドより先に `bunx wrangler whoami` を実行し、コトセト専用アカウントID `3190db9afa5dd4f904afce396da579d8` に認証されていることを確認してください。** 2026-09-28時点のこのMacのWrangler既定ログインは別アカウントを指しており、そのままでは以下のコマンドを実行できません。D1 CLIは逆にこの環境変数を付けると認証エラー7403になったため、設定ファイルの `account_id` を使い、出力の対象DB IDを必ず確認します。

重要なDB変更前や、週次コピーが失敗している場合の手動退避手順です。`apps/server` で各コマンドの成功を確認してから次へ進み、エクスポート先として表示されるD1 IDが設定値と一致することを確認します。取得確認後にローカルSQLを削除します。

```sh
bunx wrangler whoami  # 専用アカウントIDを確認。異なる場合はここで停止
umask 077
mkdir -p .wrangler/backups
backup_day=$(date -u +%F)
bunx wrangler d1 export taskroom --remote --skip-confirmation --output ".wrangler/backups/$backup_day.sql"
CLOUDFLARE_ACCOUNT_ID=3190db9afa5dd4f904afce396da579d8 bunx wrangler r2 object put "taskroom-backups/daily/$backup_day.sql" --remote --file ".wrangler/backups/$backup_day.sql" --content-type application/sql
CLOUDFLARE_ACCOUNT_ID=3190db9afa5dd4f904afce396da579d8 bunx wrangler r2 object get "taskroom-backups/daily/$backup_day.sql" --remote --file /dev/null
rm ".wrangler/backups/$backup_day.sql"
```

## SQLコピーから別DBへ復元する手順

本番を直接上書きせず、新しいD1に復元して確認してから接続先を切り替えます。復元中は書き込みを停止し、現在のDBを別途保全します。

```sh
# apps/server 内。YYYY-MM-DDを実在するバックアップの日付へ置き換える
bunx wrangler whoami  # 専用アカウントIDを確認。異なる場合はここで停止
mkdir -p .wrangler/backups
CLOUDFLARE_ACCOUNT_ID=3190db9afa5dd4f904afce396da579d8 bunx wrangler r2 object get taskroom-backups/daily/YYYY-MM-DD.sql --remote --file .wrangler/backups/restore.sql
bunx wrangler d1 create taskroom-restored
bunx wrangler d1 execute taskroom-restored --remote --file .wrangler/backups/restore.sql
bunx wrangler d1 execute taskroom-restored --remote --command 'PRAGMA foreign_key_check;'
```

この段階では稼働中のDBは変更しません。次を確認してから、WranglerのD1 bindingと `D1_DATABASE_ID` を復元先へ変更し、検証・公開します。

- プロジェクト、参加者、タスク、投稿の件数と内容
- 別アカウントでの参加権限、招待の状態
- 添付メタデータとFILES内の実オブジェクトの一致
- OAuthとセッションの動作。必要に応じて復元DBのセッションを失効させて再ログインさせる
- 同期と通知の動作

FILESのオブジェクトが失われている場合、DB復元だけでは添付内容を復旧できません。一般公開の前に、添付ファイルについても復旧目標・別保管・保存期間を決めます。

## スキーマ変更

`packages/db/src/schema` を変更して `bun run db:generate` を実行します。Drizzle Kitの出力は `packages/db/src/migrations/<timestamp>/migration.sql`、Wranglerが実行するSQLは `packages/db/migrations/NNNN_name.sql` です。新しい生成SQLを新しい連番ファイルへ転記し、既存マイグレーションを書き換えず、ローカルの新規DBと既存DBの両方で適用を確認してください。`0002_attachment_retention.sql` は既存の完了済みタスクについて完了時刻の記録がないため、`updated_at` を完了時刻として補完します。これは実際の完了時刻より遅い場合があり、その分だけ添付の保持が長くなります。

## 容量と費用の確認

CloudflareダッシュボードでWorker CPU時間・エラー・リクエスト、D1 reads/writesと容量、R2のFILES/BACKUPSそれぞれの容量・操作回数を確認します。アプリ内の添付予約上限は5GiBで、R2全体の利用量や別アプリの使用分を含む予算管理ではありません。チーム利用開始後に実測して、通知閾値と運用上限を決めてください。
