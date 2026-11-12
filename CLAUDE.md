# CLAUDE.md

このリポジトリで作業する Claude（Mac・クラウド・スマートフォンのどこからでも）が従う、PR とレビューの流れ。
持ち主への質問・報告・PR の説明は、日本語で書く。

## 開発フロー: PR とレビュー

### 基本
- main へ直接コミット・push しない。作業ブランチを切り、PR を作る（`gh pr create`）。
- push の前に、Claude でコードレビュー（`/code-review`）を実行し、指摘に対応してから push する。
- シークレットや API キーを、コミット・PR・コメントに含めない。

### レビュー役（3 つ）
1. **Claude レビュー**（GitHub Actions `.github/workflows/claude-review.yml`）
   - PR の作成時と push のたびに、自動でレビューし、PR にコメントする。
   - 最終行の `<!-- claude-review-verdict: PASS|FAIL -->` で判定する。
   - 下書きの PR では動かない（下書きを外すと動く）。fork と Dependabot の PR では、Secrets が渡らないため動かない。
     fork と Dependabot の PR は、Claude レビュー無しで進めてよいか、持ち主に確認する。持ち主が認めたことは PR コメントに残す。
2. **Pullfrog**（`.github/workflows/pullfrog.yml`、投稿者は `pullfrog[bot]`）
   - **PR の作成時に 1 回だけ、自動でレビューする。** GitHub Actions の無料枠（月 2,000 分）を超えないため、push 後の自動の再レビューはオフにし、`@pullfrog` での再レビューも原則頼まない（持ち主が明示したときを除く）。
   - **初回のレビューが終わるまで、その PR に push しない。** `gh pr checks <PR番号>` の `pullfrog` が `pending` の間は、ほかのレビューの指摘への修正もコミットだけして、push は待つ。再レビューがオフでも、実行中に届いたコミットは Pullfrog がその実行の中で追加でレビューし、終わる間際に届いたコミットには追加の実行を起動するため、Actions の時間を余分に使う。
   - 初回の指摘は、直すか、理由を PR コメントに残して棄却する。直したかどうかは、Claude レビューと、最後の `/local-review`（Gemini。試行中は Codex も）で確認する。
   - `pullfrog.yml` の起動条件は `workflow_dispatch` だけだが、それで正しい。Pullfrog の GitHub アプリが、PR の作成時と `@pullfrog` のコメントのときに、このワークフローを起動する。ファイルだけを見て「PR では起動しない」と判断しない。
   - 持ち主が「Pullfrog にもう一度見てもらって」と明示したときだけ、依頼の文を付けて頼む（`@pullfrog` だけだと、レビューされないことがある）。
     ```bash
     gh pr comment <PR番号> --body "@pullfrog この PR の最新コミットまでの変更をレビューしてください"
     ```
   - `@codex review`（ChatGPT Codex の GitHub アプリ）は使わない。
3. **Gemini**（持ち主の Mac 上の Antigravity CLI。試行中は Codex CLI も一緒に動く）
   - 持ち主の Mac が、開いている PR を 1 分ごとに見回り、まだレビューが無い PR を自動でレビューして、PR にコメントする。
   - 最終行の `<!-- gemini-review-verdict: PASS|FAIL -->`（試行中は `<!-- codex-review-verdict: ... -->` も）で判定する。
   - クラウドのセッションからは実行できない。Mac が閉じている間は付かないので、付くまで待つ。
   - 下書き・fork・Dependabot の PR はレビューしない。下書きを外すと、レビューが付く。
   - 再レビューを頼むときは、PR に `/local-review` とだけコメントする。
     ```bash
     gh pr comment <PR番号> --body "/local-review"
     ```
   - `/local-review` のあと、レビュー中に push されて判定が古いコミットのものになったときは、持ち主の Mac の見回り（`~/.claude/scripts/pr-review-watcher.py`）が最新コミットを自動でレビューし直す。

### 流れ
1. **PR を作る:** 3 つのレビュー（Claude・Pullfrog・Gemini）が揃うまで待つ（対象外のレビュー役は待たない）。
2. **直す:** 指摘（blocker / major、および妥当な minor）を直して push する。この間は、Claude レビューだけを待つ。
   妥当でない指摘は、理由を PR コメントに残して対応しない。
3. **最後の確認:** Claude レビューが PASS になり、ほかの指摘にも対応し終えたら、`/local-review` を 1 回だけ頼む。Pullfrog には再レビューを頼まない。
   重大な指摘が出たら、2 に戻る。

### 合格条件とマージ
- Claude レビューが PASS で、Pullfrog の初回レビューと Gemini（試行中は Codex も）に、未対応の重大な指摘が無いこと。
  fork や Dependabot の PR のように、レビュー役が動かない PR は、持ち主が「そのレビュー役無しで進めてよい」と認めたら、そのレビュー役の条件を外す（認めたことを PR コメントに残す）。
- CI（テストなど）が通っていること。
- **マージは、持ち主が確認してから。** 持ち主が明示しない限り、自動でマージしない。
- Gemini の判定が出るまでマージしない。持ち主が「Gemini 無しでマージして」などと明示したときだけ、例外にする。

### 持ち主の Mac のセッションでの待ち方
- ここに出てくるスクリプトとツールは、リポジトリの外にある（持ち主の Mac の `~/.claude/scripts/` と、Claude デスクトップアプリ）。
- PR を作ったら、Claude デスクトップアプリの Auto-fix を入れる（`mcp__ccd_pr__set_monitor` に PR の URL と `auto_fix: true`）。CI の失敗・コンフリクト・GitHub 上のレビューコメントを、アプリが知らせてくれる。
- Gemini / Codex のコメントは、持ち主のアカウントで投稿されるため、Auto-fix の知らせが来ない。PR を作った直後と `/local-review` の依頼直後に、`~/.claude/scripts/wait-pr-reviews.sh <PR番号> <owner/repo>` をバックグラウンドで動かし、終わったらすぐ報告する。
  - 終了コード 0 は、最新コミットの判定が揃った。4 は、判定は揃ったが一部が最新コミットより前のコミットに対するもの（レビュー中に push した場合）。その判定（FAIL なら指摘も）をすぐ報告し、マージ前に最新コミットの判定を待つ。
  - 時間切れ（終了コード 2）のときは、`~/.local/state/pr-review-watcher/watcher.log` を確認して、持ち主に状況を伝える。
- クラウドやスマートフォンのセッションでは、これらは使えない。Gemini は Mac が付けるのを待つ。

### その他
- E2E テスト（Playwright など）は、作業したセッションが自分で動かす。持ち主の Mac の Codex のレビューは、安全のためネットワークを止めているので、サーバーやブラウザが要る E2E を動かせない。
  画面や動きに関わる変更をしたら、関係する E2E を手元で実行し、実行したテストと結果（成功・失敗）を PR の説明かコメントに書く。クラウドなどで動かせなかったときは、動かせなかったことと理由を書く。
- 修正のループで同じ指摘が 2 周続けて残るときは、止めて持ち主に報告する（レビュアーの誤りか、設計の判断の可能性がある）。
- GitHub Actions のワークフローでは、互いに依存しないステップを `parallel:` などで並列にする（2026-06 から使える構文）。
