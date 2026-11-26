# CLAUDE.md

このリポジトリで作業する Claude（Mac・クラウド・スマートフォンのどこからでも）が従う、PR とレビューの流れ。
持ち主への質問・報告・PR の説明は、日本語で書く。

## 開発フロー: PR とレビュー

### 基本
- main へ直接コミット・push しない。作業ブランチを切り、PR を作る（`gh pr create`）。
- 最初の push の前に、Claude でコードレビュー（`/code-review`）を実行し、指摘に対応してから push する（修正ループの途中の push では使わない。下の「その他」を参照）。
- シークレットや API キーを、コミット・PR・コメントに含めない。

### レビュー役
1. **Claude レビュー**（GitHub Actions `.github/workflows/claude-review.yml`）
   - PR の作成時（と、下書きを外したとき・開き直したとき）に、自動でレビューし、PR にコメントする。push のたびには動かない（利用枠の節約。修正ループの再レビューは SWE-2 だけで行う）。
   - 最終行の `<!-- claude-review-verdict: PASS|FAIL -->` で判定する。
   - 下書きの PR では動かない（下書きを外すと動く）。fork と Dependabot の PR では、Secrets が渡らないため動かない。
     fork と Dependabot の PR は、Claude レビュー無しで進めてよいか、持ち主に確認する。持ち主が認めたことは PR コメントに残す。
2. **Mac のレビュー**（持ち主の Mac の見回り `~/.claude/scripts/pr-review-watcher.py`。2 組。両方が動くときは並列）
   - **汎用の組（どれか 1 つ）**: ふだんは **Gemini**（Antigravity CLI、Gemini 4 Hydrogen Medium）。Gemini が利用上限などで使えないときは **GPT-6 Sol**（Devin CLI、GPT-6 Sol Medium、Devin Pro の利用枠）、それも使えないときは **Codex**（Codex CLI、GPT-6.1 Terra・medium）がレビューする（3 つのサブスクの利用枠を順に使う）。判定は `<!-- gemini-review-verdict: PASS|FAIL -->`・`<!-- sol-review-verdict: … -->`・`<!-- codex-review-verdict: … -->` のどれか 1 つ。PR を作ったときと、`/local-review` のときにレビューする。
   - **SWE-2 の組**: **SWE-2**（Devin CLI、無料の SWE-2 Max）。PR を作ったとき、`/local-review` のとき、`/swe2-review` のときにレビューする（1 回 30 分ほど）。判定は `<!-- swe2-review-verdict: PASS|FAIL -->`。
   - 持ち主の Mac が、開いている PR を 1 分ごとに見回り、PR を作ったときと `/local-review` のときに両方の組を、`/swe2-review` のときに SWE-2 の組だけを、自動でレビューして、PR にコメントする。
   - クラウドのセッションからは実行できない。Mac が閉じている間は付かないので、付くまで待つ。
   - 下書き・fork・Dependabot の PR はレビューしない。下書きを外すと、レビューが付く。
   - 再レビューの頼み方（持ち主のアカウントで、PR にこれだけをコメントする。ほかのアカウントのコメントでは動かない）:
     - 修正ループの途中: `/swe2-review`（SWE-2 だけが最新コミットを見る）
       ```bash
       gh pr comment <PR番号> --body "/swe2-review"
       ```
     - 最後: `/local-review`（両方の組が最新コミットを見る）
       ```bash
       gh pr comment <PR番号> --body "/local-review"
       ```
   - 判定が付いたあとに push したときは、自動ではレビューし直さない（Mac のレビューはどれも動かない）。レビューの最中に push されたときだけは、見回りが新しい最新コミットを自動で見直す。

使わないもの: Pullfrog は廃止した（2026-11-17）。`pullfrog.yml` は置かず、`@pullfrog` での依頼もしない。`@codex review`（ChatGPT Codex の GitHub アプリ）も使わない。

### 流れ
1. **PR を作る:** Claude レビューと、Mac のレビュー 2 組（Gemini・Sol・Codex のどれか、と SWE-2）が揃うまで待つ（対象外のレビュー役は待たない）。
2. **直す（修正ループ。持ち主に都度確認しない）:** 直す必要がある指摘（blocker / major、および妥当な minor）を、持ち主に確認せずに直して push し、`/swe2-review` を頼んで SWE-2 の判定を待つ。SWE-2 の指摘を直して、また `/swe2-review`、を、直す必要がある指摘が無くなるまで繰り返す。このループでは、Claude レビュー・Gemini・Sol・Codex は使わない（利用枠の節約）。
   妥当でない指摘は、理由を PR コメントに残して対応しない。周回ごとに、指摘・直したこと・棄却したことを 1〜2 行で持ち主に報告し、そのまま次の周に進む。
   止めて持ち主に相談するのは、同じ指摘が 2 周続けて残るとき、仕様・設計・方針の判断が要るとき、直すと PR の範囲を大きく超えるときだけ。
3. **最後の確認:** SWE-2 に直す必要がある指摘が無くなったら、`/local-review` を頼む（両方の組が最新コミットを見直す）。PR を作ってから push していなければ、最初の判定がそのまま最新コミットの判定なので、頼まなくてよい。
   直す必要がある指摘が出たら、2 に戻り（`/swe2-review` のループ）、SWE-2 の指摘が無くなったら、もう一度 `/local-review` を頼む。
   fork や Dependabot の PR のように、持ち主がレビュー役の省略を認めた PR では、そのレビュー役の PASS・指摘への対応・判定を待つことを、この手順の前提から外す。Mac のレビューは fork と Dependabot の PR では動かないので、その PR では `/swe2-review`・`/local-review` を頼まない（認めたことは PR コメントに残す）。

### 合格条件とマージ
- Claude レビュー（PR を作ったとき・開き直したときなどに動き、push のたびには動かない）・Mac のレビュー（Gemini・Sol・Codex のどれか、と SWE-2）に、未対応の重大な指摘が無いこと（直したか、理由を残して棄却した）。
  Claude レビューが失敗・取り消しで判定が付かなかった（API の障害・予算の上限など）ときは、push では動き直さないので、`gh run list --workflow claude-review.yml --branch <ブランチ名>` で run-id を調べて `gh run rerun <run-id>` で動かし直すか、PR を閉じて開き直す（`reopened` で動く）。
  fork や Dependabot の PR のように、レビュー役が動かない PR は、持ち主が「そのレビュー役無しで進めてよい」と認めたら、そのレビュー役の条件を外す（認めたことを PR コメントに残す）。
- CI（テストなど）が通っていること。
- **マージは、持ち主が確認してから。** 持ち主が明示しない限り、自動でマージしない。
- 最新コミットに対する Mac のレビュー 2 組の判定が出るまでマージしない。持ち主が「〇〇 無しでマージして」などと明示したときだけ、例外にする。

### 持ち主の Mac のセッションでの待ち方
- ここに出てくるスクリプトとツールは、リポジトリの外にある（持ち主の Mac の `~/.claude/scripts/` と、Claude デスクトップアプリ）。
- PR を作ったら、Claude デスクトップアプリの Auto-fix を入れる（`mcp__ccd_pr__set_monitor` に PR の URL と `auto_fix: true`）。CI の失敗・コンフリクト・Claude レビューのコメントを、アプリが知らせてくれる。
- Mac のレビュー（Gemini / Sol / Codex / SWE-2）のコメントは、持ち主のアカウントで投稿されるため、Auto-fix の知らせが来ない。PR を作った直後と `/swe2-review`・`/local-review` の依頼直後に、`~/.claude/scripts/wait-pr-reviews.sh <PR番号> <owner/repo>` をバックグラウンドで動かし、終わったらすぐ報告する（`/swe2-review` のあとは SWE-2 だけを待つ。スクリプトが最後の依頼を見て見分ける）。
  - 終了コード 0 は、最新コミットの判定が揃った。4 は、判定は揃ったが一部が最新コミットより前のコミットに対するもの（判定のあとに push した場合）。その判定（FAIL なら指摘も）をすぐ報告し、直し終えたらもう一度 `/swe2-review`（途中）か `/local-review`（最後）を頼んで、マージ前に最新コミットの判定を待つ。
  - 時間切れ（終了コード 2）のときは、`~/.local/state/pr-review-watcher/watcher.log` を確認して、持ち主に状況を伝える。
  - 終了コード 5 は、判定の無い組のレビュー役がすべて利用上限で止まっている（Gemini・Sol・Codex のすべて、または SWE-2）。表示された再開の時刻と届いている判定をすぐ報告し、そのレビュー役無しで進めてよいか（マージしてよいか）を持ち主に確認する。API キー経由・有料のモデルには切り替えない。
- クラウドやスマートフォンのセッションでは、これらは使えない。Mac のレビューは、Mac が付けるのを待つ。

### その他
- E2E テスト（Playwright など）は、作業したセッションが自分で動かす。持ち主の Mac のレビュー役は、安全のためネットワークを止めているので、サーバーやブラウザが要る E2E を動かせない。
  画面や動きに関わる変更をしたら、関係する E2E を手元で実行し、実行したテストと結果（成功・失敗）を PR の説明かコメントに書く。クラウドなどで動かせなかったときは、動かせなかったことと理由を書く。
- 修正のループで同じ指摘が 2 周続けて残るときは、止めて持ち主に報告する（レビュアーの誤りか、設計の判断の可能性がある）。
- push 前の `/code-review` は、最初の push の前に 1 回。修正ループの途中の push では使わず、lint・型チェック・テストだけを動かす。
- GitHub Actions のワークフローでは、互いに依存しないステップを `parallel:` などで並列にする（2026-06 から使える構文）。
