# DeepSec for Kotoseto

DeepSec 2.3.10をプロジェクト `taskroom`（対象 `..`）に導入しています。
公式の `npx deepsec@2.3.10 init --id taskroom --scaffold-only` で作成し、
依存のインストールと手動のプロジェクト情報設定を行った構成です。
AI解析はログイン済みのCodexを使う `local` 経路、GPT-6 Sol、推論 `high` に設定しています。
ChatGPTの利用枠を使用します。APIキーによる従量課金は設定していません。

## インストールとローカルスキャン

Node.js 24以降とCorepackを使用します。このディレクトリは独立したpnpm
ワークスペースです。アプリ本体はリポジトリルートのBunで管理します。

```sh
cd .deepsec
corepack pnpm install --frozen-lockfile
corepack pnpm exec deepsec --version
corepack pnpm exec deepsec scan --project-id taskroom
corepack pnpm exec deepsec status --project-id taskroom
```

`scan` はローカルのパターン照合です。候補が出ても脆弱性の確定ではありません。
対象の優先順位と除外パスは `data/taskroom/config.json`、認証と脅威モデルの
情報は `data/taskroom/INFO.md` にあります。生成物、プレビュー出力、ローカルの
DB・秘密ファイルを除外しています。除外パスはAIエージェントのアクセス制限を
保証するものではありません。

## AI解析

リポジトリルートから `.deepsec` へ移動して実行します。

```sh
cd .deepsec
corepack pnpm run scan
corepack pnpm run review
corepack pnpm run status
corepack pnpm run report
```

`review` は保留中の候補を最大5ファイル、1ファイルずつ順番に解析します。
実行前に対象を固定し、成功履歴が残らない失敗や結果ファイルの欠落も含め、
対象の全件に今回の完了記録があることを確認します。
解析出力・拒否・ソース未読によるスキップも検査します。DeepSec本体が終了コード0と
「指摘0件」を返しても、未読や出力欠落があれば失敗として再試行対象へ戻します。
`corepack pnpm run review:validate` はAIを呼び出さず、保存済み結果の完了条件だけを
検査します。不完全な記録があれば終了コード1を返します。
再実行すると未解析の候補を続けて処理します。プロジェクトのソースをOpenAIへ
送信する処理です。ChatGPTの利用枠を消費し、ドル建ての費用上限では管理していません。
ログインが切れた場合は利用者が `codex login` を実行してください。

現在のDeepSecのCodex実装はローカル解析時に `workspace-write` を使用します。
レビュー用プロンプトで編集・アプリ起動・本番操作・秘密ファイルの読み取りを禁止していますが、
これはOSの読み取り専用制限ではありません。解析前後に `git diff` を確認してください。
macOSの制限をさらに重ねると、Codexのシェルが `sandbox_apply: Operation not permitted`
で起動できない場合があります。この状態の空の検出結果は、正常な解析結果ではありません。
導入時のAI接続確認には専用ディレクトリの架空コードを使用し、本体のAI解析とは分けています。
GPT-6 Solで1ファイルの解析完了と結果の保存を確認済みです。

2026年10月18日の本体解析では、許可済みの126対象ファイルと関連ソース70ファイルを
固定し、ソース全文を解析入力へ埋め込みました。秘密の読み取り禁止・ソースの書き込み禁止を
維持し、対象ごとの出力と未読・拒否・スキップがないことを確認しています。
解析結果と修正後の検証は `../output/deepsec-analysis/remaining-121/report.md` に保存しています。
過去の22指摘は公式の再検証で16件が修正済み、6件が誤検知・意図した仕様となりました。
この実行方法は上記の通常の `review` と異なります。通常のシェル経由の解析が制限で
失敗する環境では、空の検出結果を完了扱いにせず、承認済みの送信範囲で全文入力を使用してください。

DeepSecは再解析で指摘が出なくなっても、過去の `findings` を保持します。
`findingCount` は該当する解析履歴ごとに確認し、過去の指摘の解消判定には
`revalidate` の結果や、根拠を明記した個別の照合結果を使ってください。

ルートの `packageManager` はBunのため、`corepack pnpm --dir .deepsec ...` は
Corepack側の管理方式確認で停止します。先に `.deepsec` へ移動してください。

詳しい実行手順は、インストールしたバージョンと一致する
`node_modules/deepsec/SKILL.md` と `node_modules/deepsec/dist/docs/` を参照してください。
通常の `init` / `setup` は認証設定後に自動解析まで進むため、日常の点検には上記の
`scan` / `review` を使います。`revalidate` / `triage` もモデルを呼び出すコマンドです。
ログインは利用者が行い、秘密値をチャット・設定ファイル・Gitへ貼り付けないでください。

## 依存と保存先

- `package.json` と `pnpm-lock.yaml` でツールの依存を固定しています。
- `.npmrc` で依存パッケージのライフサイクルスクリプトを自動実行しません。
- Anthropic Agent SDKのpeer要件を満たすSDKを明示しています。
- Pi依存のUndici 8.5.0には既知の脆弱性があるため、修正版8.10.2へ固定しています。
  例: [Undici公式アドバイザリ](https://github.com/nodejs/undici/security/advisories/GHSA-w293-vg96-wgc3)。
- `INFO.md`、`config.json`、マッチャーは共有設定です。実行履歴・再検証記録・検出候補・レポート・
  `.env.local`・`.vercel` はGit管理対象外です。レポートの書き出しには `findings/` を使えます。

[公式導入ガイド](https://github.com/vercel-labs/deepsec/blob/main/docs/getting-started.md)
[OpenAI公式の認証仕様](https://learn.chatgpt.com/docs/auth#openai-authentication)
