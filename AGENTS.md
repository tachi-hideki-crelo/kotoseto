# AGENTS.md

タスク管理ツール「コトセト（kotoseto）」。Bun・Turborepo のモノレポで、`apps/web`（React）・`apps/server`（Cloudflare Workers + D1）・`apps/native`（Expo）・`packages/*`（API・認証・DB・共有）から成る。

- PR を作る・直す・マージするときは、`pr-flow` スキルの手順に従う。**`pr-flow` スキルを読めない環境（クラウドやスマートフォンなど）では、PR を作ったところで止まり、持ち主に伝える。**
- main へ直接 push しない。マージは、持ち主がはっきり指示してから。
- 持ち主への報告と PR の説明は、日本語で書く。
- シークレットや API キーを、コミット・PR・コメントに含めない。

## 検証

PR を出す前に、次を全部通す。

```sh
bun run lint
bun run check-types
bun run --cwd apps/web build   # apps/web/dist が無いとテストの一部が失敗する
bun run test                   # サーバーのビルドもする。6 分ほどかかる
bun run build:native           # apps/native か packages を変えたとき
bunx playwright test <spec名>  # 画面や動きに関わる変更。全部は bun run test:e2e
```

- Android の Kotlin（`apps/native/modules/kotoseto-glance`）を変えたら、`bunx expo prebuild --platform android` のあと `apps/native/android` で `./gradlew :kotoseto-glance:testReleaseUnitTest` を動かす。CI では動かない。
- **`bunx vitest run --since-last-run` は、`tests/` のファイルだけを直したときに限って使う**（手元だけ。CI では使わない）。多くのテストが、ビルド済みのサーバー（`apps/server/dist/index.js`）・マイグレーション・`scripts/seed.sql`・アプリや Web のソースを、`import` せずに読む。その変更は検出されず、テストが動かないか、古いビルドに対して動く。`__mocks__`・`.env` の追加や、日時が古いまま戻したファイルも検出されない。`apps/server/dist` が無いときは、先に `bun run test` を 1 回動かす。
- 特定のテストだけを動かすときも、サーバー側を変えたら、先に `bun run --cwd apps/server build` を動かす。

## デプロイ

- main へマージすると、`.github/workflows/deploy.yml` が Web とサーバーを本番（<https://kotoseto.com>）へ自動で公開する。
- **DB のマイグレーションは自動では当たらない。** 新しい表や列を使う PR は、持ち主の許可を得て、バックアップを取り、本番に当ててからマージする（`docs/OPERATIONS.md` の「この変更を公開する順番」）。
- アプリは別に配る（`docs/MOBILE.md`）。配布済みの古いアプリが残るので、API は古い呼び方でも動くようにする。

## このリポジトリの注意

- スキーマを変えたら `bun run db:generate` を動かし、生成された SQL を `packages/db/migrations/NNNN_name.sql` に写す（`docs/OPERATIONS.md` の「スキーマ変更」）。当てたあとのファイルは書き換えない。
- `user` を参照する表を足したら、退会で消すもの（`packages/api/src/account.ts` の `PERSONAL_TABLES`）に入れる。
- プライバシーポリシーに書いた保存期間は、実装に合わせてある。変えるときは同じ PR でポリシーも直す（`docs/OPERATIONS.md` の「プライバシーポリシーに書いた保存期間」）。
- Cloudflare は、コトセト専用のアカウント（`apps/server/wrangler.jsonc` の `account_id`）だけを使う。
- 表示名は「コトセト」。URL・リソース名・Cookie などに残る旧名 `taskroom` は、互換性のため変えない。
- Expo の API は、記憶で書かず、使っている版の文書を読む（`apps/native/AGENTS.md`）。
- 実装と検証の状態は `docs/STATUS.md`、設計と計画は `docs/superpowers/` にある。

## レビューの重点

- 認可と招待の流れ、D1 のマイグレーション、WebSocket の権限と状態管理を最優先で見る。
- 次は、どの変更でも指摘する: バグ、認可の漏れ、秘密情報の混入、データの破壊、互換性を壊す変更、変更に対応するテストの不足。好みや書式だけの指摘はしない。
