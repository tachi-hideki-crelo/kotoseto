# 運用と復元

## 同期・競合・障害

変更はD1に保存してから、プロジェクト参加者のWebSocketへ変更通知を送ります。通知には本文を含めません。通知後、再接続・画面復帰時、表示中の60秒間隔で再取得します。通知に失敗しても保存は取り消しません。

タスク・投稿・個人レイアウトは更新番号で競合を検知します。タスクの編集画面は入力を残し、「最新の内容を読み込む」を選ぶまで上書きしません。操作IDを同じ内容の再送に使用し、D1のバッチで操作記録・タスク・添付リンク・通知を原子的に更新します。操作履歴は現在自動削除しません。

接続できない場合は保存済みタスクの閲覧だけを許可します。APIの本文や添付ファイルはService Workerにキャッシュしません。IndexedDBはユーザー別で24時間まで保存し、ログアウトと権限剥奪の検知時に消去します。完全オフラインの端末へ権限剥奪を即時伝えることはできません。

## ログ

```sh
cd apps/server
bunx wrangler tail
```

確認するイベントは `service_failure`、`operation_failed`、`sync_delivery_failed`、`scheduled_job_failed`、`daily_maintenance_step_failed`、`backup_completed`、`backup_failed`、`backup_export_rejected`、`attachment_cleanup_completed`、`attachment_cleanup_failed`、`push_send_failed`、`push_ticket_failed`、`push_receipt_failed` です。本文・Cookie・OAuth情報・署名付きURLは出力しません。更新失敗は操作IDと分類を記録します。D1 Exportの拒否はHTTPステータスと最大5件の正の整数エラーコードだけを残し、外部APIのメッセージやレスポンス本文は記録しません。

通知は毎分、添付と端末登録の整理は毎日18:00 UTC（翌日03:00 JST）に実行します。R2へのSQLコピーは別の週次ジョブで、土曜19:00 UTC（日曜04:00 JST）に実行します。権限のないユーザーへは通知・添付・同期を配信しません。チャットの添付は投稿から7日、タスクの添付は完了から7日で参照期限が切れます。完了済みタスクを期限内に再開すると、次に完了するまでタスク側の期限は停止します。チャットとタスクで共有するファイルは、両方の参照期限が切れてから削除します。アクセス・再添付は期限時点で拒否し、物理削除は次の日次ジョブで行います。未使用添付は24時間経過後に整理します。R2削除は1回最大15件で、失敗したファイルは次回再試行します。15件を超える滞留がある場合は次回以降のジョブで削除されます。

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
