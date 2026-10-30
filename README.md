# コトセト / Kotoseto

チームのタスクと会話を一か所で管理するWebアプリです。Better T-Stackの生成基盤を使用し、Bun workspaces / Turborepoで構成しています。WebとAPIはCloudflare Workersの同一オリジンで配信します。

## 現在の範囲

- プロジェクトと参加権限、プロジェクトカラー、個人用プロジェクト
- 一覧・月/週カレンダー・ボード・タイムラインを同じページに配置。幅・並び・絞り込み・テーマは個人設定として保存
- タスクの期限（日付/日時）、優先度、担当者、説明、添付。ボード/カレンダーのドラッグによる更新
- プロジェクトチャット、メンション、非公開添付、元投稿のタスク化と参照
- D1の原子的バッチ、操作IDによる重複防止、更新番号による競合検知、WebSocketによる再取得
- 担当者・メンション・期限の画面内通知、PWA、24時間のオフライン閲覧（編集は停止）
- Googleログインとメール登録（誰でも登録でき、初回は共通のワークスペースに入る）、プロジェクトへの7日間の招待リンク（宛先にメールで届き、リンクを開いてログインした人が1回だけ参加できる）

Web版は専用Cloudflareアカウントの <https://taskroom.crelo1119.workers.dev> に公開済みです。Googleログイン・招待参加・添付保存の確認状況と未確認項目は [実装と検証の状態](docs/STATUS.md) を参照してください。Expo版はタスク・カレンダー・カード・チャットの基盤を実装中です。プッシュ通知とiOS/Androidウィジェット、実機配布は後続工程です。

旧名称はTaskroomです。表示名はコトセト（英字Kotoseto）に統一します。既存のURL、Cloudflareのリソース名、内部パッケージ名、Cookieと端末キャッシュのキーは、認証や保存済みデータの継続性のため維持します。アイコンの原本は `apps/web/public/kotoseto-icon.svg`、各端末向けPNGの再生成は `node scripts/render-icons.mjs` です。[名前とアイコンの仕様](docs/BRANDING.md)に運用方法をまとめています。

## ローカル起動

Bun 1.4.2とNode.js 24以降を用意します。GoogleやCloudflareへのログインなしでローカル機能を確認できます。

```sh
bun install --frozen-lockfile
bun run db:migrate:local
bun run db:seed:local
bun run dev
```

画面: <http://127.0.0.1:5173> / API: <http://127.0.0.1:8787>

Expo版は `apps/native` にあります。`apps/native/.env.example` を参考にAPIの接続先を設定し、`bun run --cwd apps/native start` でMetroを起動します。Googleログインには `kotoseto` のURLスキームを登録した開発ビルドが必要です。Expo Goでの認証確認は対象外です。`bun run build:native` はiOS/Android向けJavaScriptの書き出しであり、署名済みアプリの作成や実機確認ではありません。

`wrangler.dev.jsonc` の `APP_ENV=development` とループバックホストの両方を満たす場合だけ、ローカルアカウントが有効になります。開発設定を公開環境にデプロイしないでください。本番の設定は `apps/server/wrangler.jsonc` です。

データは `apps/server/.wrangler` に保存されます。初期データの投入は `INSERT OR IGNORE` で、既存タスクを上書きしません。確認用アカウントは `owner@example.test`、`member@example.test`、別チームの `outsider@example.test` です。本番の初期管理者は `crelo1119@gmail.com` に設定しています。

## 検証

```sh
bun run lint
bun run check-types
bun run build
bun run test
bun run test:e2e
bun run build:native
```

- `test` はWorkerをビルドし、Miniflareの一時D1/R2/Durable Objectsで統合テストと共通処理テストを実行します。
- `test:e2e` は本番アセットをビルドし、8788番ポートと専用一時DBでChrome E2Eを実行します。開発用DBは変更しません。Chromeが必要です。
- `test:e2e:only` はビルド済みアセットを使います。ソース変更後は `test:e2e` を使用してください。
- ブラウザの実行記録は `playwright-report`、スクリーンショットとサーバーエラー検査記録は `test-results` に出力されます。どちらもGit管理対象外です。
- 開発中のVite画面はService Workerを使用しません。オフライン再読み込みは本番アセットを使うE2Eで検証します。

## セキュリティ点検

DeepSecのローカル点検環境は [`.deepsec/README.md`](.deepsec/README.md) にあります。
依存はアプリ本体とは別に管理します。AI解析は既存のCodexログインを使用し、`review` コマンドで最大5ファイルずつ処理します。

## 構成

| ディレクトリ | 役割 |
| --- | --- |
| `apps/web` | React、TanStack Router/Query、Tailwind、FullCalendar、dnd-kit |
| `apps/server` | Hono、Workers、同期用Durable Objects、R2、定期処理 |
| `apps/native` | Expo Router、iOS/Android共通のタスク・チャット画面、端末内の読み取り専用キャッシュ |
| `packages/api` | oRPC API、Effectによるエラー境界、認可、業務処理 |
| `packages/auth` | Better AuthとGoogle OAuth、メール確認コード |
| `packages/db` | DrizzleスキーマとD1マイグレーション |
| `packages/shared` | 入力検証、APIデータ型、日本時間、ビュー共通の絞り込み |
| `packages/ui` | shadcn/uiプリミティブ |
| `tests` / `e2e` | サーバー・共通処理 / 実ブラウザ検証 |

Better T-StackのAlchemy構成は、今回採用するWranglerへ置き換えています。EffectはAPI側で使用し、WebにはAPI型だけを共有します。DrizzleとDrizzle Kitは生成基盤・Better Authアダプターに合わせて同じバージョンに固定しています。

## 公開と運用

[公開手順](docs/DEPLOYMENT.md)、[運用・復元手順](docs/OPERATIONS.md)、[実装と検証の状態](docs/STATUS.md)を参照してください。`bun run preflight` はプレースホルダーの公開先やDB IDを検知して停止します。Secrets、DB、R2がクラウド側に存在することまで保証するコマンドではありません。

添付はJPEG/PNG/WebP/GIF・PDF・docx/xlsx/pptx、各20MiB、投稿/タスク各5件を上限にしています。容量は、プロジェクトのホストごとに既定1GiB、アプリ全体で `STORAGE_TOTAL_LIMIT_BYTES`（既定100GiB）を上限にしています（[運用・復元手順](docs/OPERATIONS.md)の「容量と費用の確認」）。チャットの添付は投稿から7日後、タスクの添付はタスク完了から7日後にアクセスできなくなり、日次ジョブでR2から削除します。両方に紐づくファイルは有効な参照が残る間保持します。ウイルススキャンは未導入で、文書はダウンロードとして扱います。APIにはプロジェクト単位の認可があり、R2の公開URLは発行しません。

取得上限は一度にタスク2,000件・チャット最新200件です。チャットは過去分を追加取得できます。タスクが上限を超えた際には画面で警告します。大規模運用の前にタスクのページ分割を追加してください。
