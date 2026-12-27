# 実装と検証の状態

2026-09-27。Web初期版を専用Cloudflareアカウントへ公開し、初期管理者と招待メンバーのGoogleログイン・参加を確認しました。名称はTaskroomから「コトセト / Kotoseto」へ変更しました。計画全体の完了ではありません。

## Android 0.1.60: 編集中の「未保存の変更」の確認（2026-12-27）

- 0.1.59 のあとにマージした、スマホアプリに関わる変更を配布する。
  - PR #131: 既存のタスクの編集を保存せずに閉じるとき、確認を出す。
  - PR #127: プランの土台と上限の表示。切り替え `PLAN_LIMITS_ENABLED` は切ってあり、利用者から見た動きは変わらない想定。ウィジェットの設定画面と、ウィジェットに渡すデータの処理も変わっている。
- Android `0.1.60` / versionCode `61` を、PR #131 のマージ後の main（`5cbabea`）にバージョンの更新を足したコミット（`c246602`）から `eas build --local`（preview）で作成した。署名証明書は配布中の 0.1.59 と同一（SHA-256 `e74f6219…375d`）、署名は v2 のみ。0.1.59 とのマニフェストの違いは、版の番号だけ。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確かめた。接続先は本番（`https://kotoseto.com`）で、ローカルの API を含まない。117,013,160 バイト、SHA-256 `09a35f9e0e120643a909fbbd7582165d07048a82b707c496e45525f043621da9`。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.60-<sha256>.apk` へ登録し、取得し直したファイルが元の APK と完全に一致することを確かめた。`ANDROID_RELEASE` の切り替えは、この PR のマージ後の本番公開で行う。
- **未確認: 実機では一度も動かしていない**（持ち主の判断で省いた）。起動、編集中の確認、ウィジェット、0.1.59 からのアプリ内の更新。iOS は未配布。

## タスクの編集中に戻ると、未保存の変更を確認する（2026-12-27）

- 既存のタスクを編集して、保存せずに閉じる・戻ると、「未保存の変更」の確認を出す（Web とスマホアプリ）。これまでは新しいタスクを作るときだけで、編集では変更が何も言わずに消えていた。
- 編集を始めたときの内容と比べる。元の内容に戻したとき、「このタスクを完了する」で状態だけが変わったとき、競合のあとに「最新の内容を読み込む」を押したときは、確認を出さない。編集の内容は下書きには保存できないので、選べるのは「編集を続ける」と「保存せずに閉じる」。
- 配布中の `ANDROID_RELEASE` が正しい形で、`app.json` の版より新しくないことを、単体テストで確かめるようにした。書き間違えると、更新の案内が何も言わずに出なくなるため。
- Android 0.1.59 は 2026-12-27 に配布した。本番の配布用 URL から取得した APK の SHA-256 と署名証明書が、確認済みのものと一致した。公開の直後は、新しい URL が 404 を返すことがあった（新旧の Worker の切り替わりの途中と見られる。その後は 25 回続けて 200）。
- 未確認: スマホアプリの画面での操作（次のアプリの配布で届く）。

## Web での購入のサーバー側（2026-12-27。まだ使えません）

- 課金の PR 2 の 1 つ目と 2 つ目（PR A = #132、PR B1）。計画は `docs/superpowers/plans/2026-12-27-web-billing.md`、運用は `docs/OPERATIONS.md` の「RevenueCat の知らせと見直し」。
- 入れたもの: RevenueCat の知らせ（Webhook）の受け口、今の状態を読み直して `subscriptions` に反映する処理、届かなかった知らせを拾う 5 分ごとの見直し。購入のページが使う API（申し込みに要る情報、購入の直後の反映、「お支払いと解約」の URL）。
- **持ち主のアカウントと設定が揃うまで使えません。** 購入のページもまだ無いので、利用者から見た動きは変わりません。
- 次: 購入のページと、契約の管理への入り口（PR B2）、退会のときの解約（PR C）、規約などの公開ページと販売の開始（PR D）。
- 確かめたこと: 単体テスト（RevenueCat はテスト用の代わりを使用）。未確認: 本物の RevenueCat との通信、本番での動き。

## Android 0.1.59: Expo SDK 58 と、使い方の案内・お問い合わせ（2026-12-27）

- 0.1.58 のあとにマージした、スマホアプリに関わる変更を配布する。
  - PR #129: Expo SDK 58（React Native 0.88）に上げた。編集画面の「未保存の変更」の確認を、新しい expo-router の仕組みに合わせた。
  - PR #120・#122: はじめての人向けの説明（カード 4 枚）と、設定の「ヘルプ」、プロジェクトが無いときのホームの表示。
  - PR #119: 設定とログイン画面の「お問い合わせ」。
- Android `0.1.59` / versionCode `60` を、PR #129 のマージ後の main（`b16bded`）にバージョンの更新を足したコミット（`7a820a2`）から `eas build --local`（preview）で作成した。署名証明書は配布中の 0.1.58 と同一（SHA-256 `e74f6219…375d`）、署名は v2 のみ。0.1.58 と比べて、権限の増減は無く、compileSdk が 36 から 37 に上がり、外部に公開しない部品が 2 つ増えた（`RemoteWorkManagerService`・`ExpoWidgetsNotificationReceiver`）。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確かめた。接続先は本番（`https://kotoseto.com`）で、ローカルの API を含まない。117,005,960 バイト、SHA-256 `827597cc810a293972ce8724f657b3b5bc79e3eff1aaf618000f2135644cd68a`。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.59-<sha256>.apk` へ登録し、取得し直したファイルが元の APK と完全に一致することを確かめた。配布情報は `scripts/create-native-release.mjs` で作った。`ANDROID_RELEASE` の切り替えは、この PR のマージ後の本番公開で行う。
- 実機（Galaxy Z Fold、Android 17）: 配布中の 0.1.58 に USB で上書きし、ログインしたまま起動すること、異常終了が無いこと、新しいタスクに入力して戻る（戻るキーとスワイプ）と「未保存の変更」が出ることを確かめた。持ち主が、ウィジェット、タスクの作成と編集、添付とメモ、通知、使い方ガイド、Fold の開閉、ログインを確かめ、問題は無かった。
- 分かっていること: 既存のタスクの編集中に戻ると、確認を出さずに変更が消える。0.1.58 と Web も同じ仕様で、別の PR で確認を足す。
- 未確認: アプリ内の更新案内から 0.1.59 を入れること（マージのあとに確かめる）、iOS（未配布）。

## プランの土台と上限（2026-12-27 に本番に公開。切り替えは切ったまま）

- フリーとプラスの上限と、完了したタスクの保存期間をサーバーで守る仕組みを足した（課金の PR 1/4）。**切り替え `PLAN_LIMITS_ENABLED` は切ってあり、利用者から見た動きは何も変わらない。** 設計は `docs/superpowers/specs/2026-12-06-plans-and-billing-design.md`、運用は `docs/OPERATIONS.md` の「プランと上限（フリーとプラス）」。
- 入れたもの（どれも切り替えを入れたときだけ効く）: プロジェクト・人数・添付・定期タスク・ビュー・ウィジェット・Google カレンダー連携の上限、フリー 6 か月／プラス 36 か月の保存期間と 30 日の猶予、猶予のお知らせ（アプリの通知とホストへのメール）、Web のプランの画面と上限の案内、アプリの上限の表示（購入の案内は出さない）。購入のしくみはまだ無く、プラスは持ち主が `bun run plan` で付ける。
- D1 のマイグレーション `0029_plans.sql` を足した（`subscriptions` 表と、`projects` の保存の区分の 5 列）。本番では 2026-12-27 に、**マージの前に**当てた（先に公開すると、毎日の整理の完了タスクの削除、退会、ホストの譲渡が失敗するため）。
- 3 年分の量を手元の SQLite で測った。1 日 5 件を完了する人で、10GB に届くのは、全員がプラスなら約 620 人、全員がフリーなら（3 年使ったあと）約 1,450 人。操作の記録（`operations`）が消えずに残る分も入れた数。
- 確かめたこと: 単体テスト 1,534 件、Web の E2E 321 件（切り替えを切った状態。上限の 40 件はこのとき対象外）、上限を入れた手元のサーバーでの E2E 47 件（`e2e/plan-limits.spec.ts`）。`bun run plan` の `show`・`grant`・`revoke` は、使い捨ての手元の DB で動かした。iOS シミュレーターで、使えない表示枠・カレンダー・ビューの上限の表示を見た。
- 未確認: 上限を入れた状態の本番での動き（本番には切り替えを切ったまま公開した）、`bun run plan` の本番の DB での実行、実際のメールの送信、ホーム画面に置いたウィジェットの「プラスで使えます」の表示、Android。
- 切り替えを入れる前に決めること: 何日前に利用者へ知らせるか。入れた最初の夜に、フリーのプロジェクトの、完了から 6 か月を過ぎたタスクが、お知らせも猶予もなく消えるため。

## 使い方の案内（2026-12-05。本番に公開）

- 初ログインのときの説明（カード4枚、Web・iOS・Android）、ヘルプのページ `/help`、設定の「ヘルプ」（「使い方ガイド」「はじめの説明をもう一度見る」）、アプリでプロジェクトが無いときのホームの表示を足した。設計は `docs/superpowers/specs/2026-12-05-usage-guide-design.md`、運用は `docs/OPERATIONS.md` の「使い方の案内」。
- 見たかどうかは D1 の `user_guides` に、Web とスマホで別に記録する。マイグレーション `0028` は、その時点でいる全員を「見た」扱いにする。
- 公開（2026-12-05）: 本番 DB を R2（`taskroom-backups/daily/2026-12-05.sql`）へ退避してから `0028` を当て、既存の 5 人が Web・スマホとも「見た」扱いになった（10 行）ことを確かめた。そのあと PR #120 をマージし、本番のデプロイが成功した。`https://kotoseto.com/help` が表示されることを確かめた。アプリの変更は、次のアプリの配布で届く。
- 確かめたこと: 単体テスト（記録の表と API、カードの文と出す条件、ヘルプのページ、アプリの説明の画面と設定）、Web の E2E（`e2e/welcome-guide.spec.ts` と既存のすべて）。
- iOS シミュレーター（iPhone 17 Pro、手元の API とテスト用データ）: 起動で説明が出る、スワイプと「次へ」で 4 枚目まで進む、「はじめる」で閉じて記録され、起動し直しても出ない、設定の「ヘルプ」の 2 つ（説明をもう一度見る・使い方ガイドを Safari で開く）。
- 未確認: 本番で新しく登録した人に説明が出ること、審査用のアカウントでの表示、アプリの実機、Android、アプリでプロジェクトが無いときのホーム（手元のサーバーはアプリでテスト用の 1 人しか使えず、その人にはプロジェクトがあるため。単体テストで確認）。

## iOS の App Store 向けビルドの設定（2026-11-28。設定だけ。署名とビルドは未実施）

- `apps/native/eas.json` に App Store 向けの `production` を足した。`app.json` に `ios.buildNumber`（`1`）、`ios.config.usesNonExemptEncryption: false`、ウィジェットと App Group で共有する UserDefaults の使用理由（`ios.privacyManifests`、`CA92.1` と `1C8F.1`）を足した。手順は `docs/MOBILE.md` の「iOSのApp Store向けビルド」。
- 確かめたこと: `expo prebuild --platform ios` で、`Info.plist` に `ITSAppUsesNonExemptEncryption=false`、`CFBundleVersion=1`、`CFBundleShortVersionString=0.1.58` が入り、アプリとウィジェットの拡張の両方の `PrivacyInfo.xcprivacy` に UserDefaults の 2 つの理由が入ること（拡張の分は `apps/native/plugins/withWidgetPrivacyManifest.cjs` が入れる）。ウィジェットの拡張の版とビルド番号がアプリと同じこと。アプリの権限に、通知（`aps-environment`）、Sign in with Apple、App Group が入り、拡張に App Group が入ること。
- 未確認: 署名つきのビルド、App Store Connect へのアップロードと処理（プライバシーの申告の不足の指摘が無いか）、TestFlight、実機。証明書の用意と App Store Connect でのアプリの登録は持ち主が行う。

## Android 0.1.58: 全幅のボードで列の幅をそろえる（2026-11-27）

- 0.1.57 のあとにマージした、スマホアプリに関わる変更を配布する。
  - PR #115: 幅の広い画面（幅 600pt 以上）の全幅のボードで、横に並べた列の幅が中身の量で決まり、タスクの多い列が広く、空の列が細くなっていたのを直した（ボードの幅を測って、列を同じ幅に分ける）。
- Android `0.1.58` / versionCode `59` を、PR #115 のマージ後の main（`58ada1f`）にバージョンの更新を足したコミット（`c3508eb`）から `eas build --local`（preview、eas-cli 27.7.2）で作成した。署名証明書は配布中の 0.1.57 と同一（SHA-256 `e74f6219…375d`）、署名は v2 のみ。`aapt2 dump badging` の出力は、バージョンの行以外 0.1.57 と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確かめた。同梱ソースの `TaskView.tsx`・`view-limit.ts` がリポジトリと一致し、接続先が本番（`https://kotoseto.com`）で、ローカルの API を含まないことも確かめた。111,482,096 バイト、SHA-256 `042b538f8e247516e3dc6465c18b98c03a9f36b3e4b38b4dd0722241c11da502`。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.58-<sha256>.apk` へ登録し、取得し直したファイルの SHA-256 とサイズが一致することを確かめた。配布情報は `scripts/create-native-release.mjs` で作った。`ANDROID_RELEASE` の切り替えは、この PR のマージ後の本番公開で行う。
- 未確認: Android 実機での全幅のボードの列の幅（0.1.57 の横向きの表示も、まだ実機で確かめていない）、iOS（未配布）。

## Android 0.1.57: 横向きのスマホで、ビューの高さと全幅ボードの列が崩れるのを直す（2026-11-27）

- 0.1.56 のあとにマージした、スマホアプリに関わる変更を配布する。
  - PR #113: 横向きのスマホ（幅 600pt 以上）で、横に並んだ一覧・ボードのビューが全件の高さまで伸び、隣のビューより高くなってツマミが消えていたのを直した（窓の基準の高さを `flexBasis` ではなく `height` で渡す）。全幅のボードで、横に並べた列が中身の幅のまま隣の列を枠の外へ押し出していたのを直した（列とツマミ横の窓を縮められるようにした）。
- Android `0.1.57` / versionCode `58` を、PR #113 のマージ後の main（`4a9bb8b`）にバージョンの更新を足したコミット（`9106fce`）から `eas build --local`（preview、eas-cli 27.7.2）で作成した。署名証明書は配布中の 0.1.56 と同一（SHA-256 `e74f6219…375d`）、署名は v2 のみ。`aapt2 dump badging` の出力は、バージョンの行以外 0.1.56 と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確かめた。同梱ソースの `ScrollPeek.tsx`・`TaskView.tsx` がリポジトリと一致し、接続先が本番（`https://kotoseto.com`）で、ローカルの API を含まないことも確かめた。111,481,620 バイト、SHA-256 `f6562bd7a22556f4536aca044738792926aa94e7165572518b25971cf79b9c7a`。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.57-<sha256>.apk` へ登録し、取得し直したファイルの SHA-256 とサイズが一致することを確かめた。配布情報は `scripts/create-native-release.mjs` で作った。`ANDROID_RELEASE` の切り替えは、この PR のマージ後の本番公開で行う。
- 未確認: Android 実機での横向きの表示（一覧が隣のビューの高さで止まりツマミが出ること、全幅のボードの列が枠に収まること）、iOS（未配布）。横向きの iPhone では、全幅のボードの列が 1 列あたり約 220pt と細くなる（狭いときに列を縦に積むかは未決）。

## Android 0.1.56: ドラッグ中に並びが入れ替わる・横に並んだビューの高さをそろえる（2026-11-27）

- 0.1.55 のあとにマージした、スマホアプリに関わる変更を配布する。
  - PR #108: ビューと上部の集計カードをドラッグすると、ほかの項目がよけて、離す前に並びが入れ替わる。離すと、その並びで保存する。
  - PR #109: 横に並んだビューの高さを、その行でいちばん高いビューにそろえる。短いビューの一覧は窓を広げて、そのぶん多くのタスクを表示する（タスク 1 件の高さは変えない）。
- Android `0.1.56` / versionCode `57` を、PR #109 のマージ後の main（`0063538`）にバージョンの更新を足したコミット（`dc06855`）から `eas build --local`（preview、eas-cli 27.7.2）で作成した。`:kotoseto-glance:testReleaseUnitTest` を含むビルドは成功した。署名証明書は配布中の 0.1.55 と同一（SHA-256 `e74f6219…375d`）、署名は v2 のみ。`aapt2 dump badging` の出力は、バージョンの行以外 0.1.55 と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確かめた。同梱ソースの `app/index.tsx`・`MobileDrag.tsx`・`mobile-drag.ts`・`ScrollPeek.tsx`・`TaskView.tsx`・`TimelineView.tsx`・`view-limit.ts` と、shared の `reorder.ts`・`index.ts` がリポジトリと一致し、接続先が本番（`https://kotoseto.com`）で、ローカルの API を含まないことも確かめた。111,481,584 バイト、SHA-256 `782ce55ef200c2fe81789cfa271786a57ffff1bd2de08cacb7ed24daf8a3e8ad`。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.56-<sha256>.apk` へ登録し、取得し直したファイルの SHA-256 とサイズが一致することを確かめた。配布情報は `scripts/create-native-release.mjs` で作った。`ANDROID_RELEASE` の切り替えは、この PR のマージ後の本番公開で行う。
- 未確認: Android 実機での動き（ビューと集計カードのドラッグ中の並び替え・離したときの保存・2 本指で取りやめ、横に並んだビューの高さそろえと、短い一覧で表示が増えること）、iOS（未配布）。

## Android 0.1.55: タスクの下書き・作成後のプロジェクト変更・つまみとドラッグの表示・祝日・メモの修正（2026-11-25。配布済み、実機で確認済み）

- 0.1.54 のあとにマージした、スマホアプリに関わる変更を配布する。
  - PR #103: 長いメモの入力中に本文の末尾が隠れる問題と、メモの保存・削除がウィジェットにすぐ反映されない問題を直した。
  - PR #104: ビューのつまみを大きな丸いつまみにし、ドラッグ中は移動先と「ここに移動」を表示する。カレンダーに祝日を表示する。
  - PR #105: 作成したタスクを、編集画面から別のプロジェクトへ移せる。
  - PR #106: タスクを下書きとしてアカウントに保存し、スマホと Web のどちらでも続きを書ける。本番の D1 には 2026-11-25 に `0027_task_drafts.sql` を適用済み（適用前の Time Travel のブックマークは `000004b8-000000e8-0000512d-87d7ebd2081b162f06d6d5471437738f`）。
- Android `0.1.55` / versionCode `56` を、PR #106 のマージ後の main（`87ace21`）にバージョンの更新を足したコミット（`00e7411`）から `eas build --local`（preview、eas-cli 27.7.2）で作成した。`:kotoseto-glance:testReleaseUnitTest` を含むビルドは成功した。署名証明書は配布中の 0.1.54 と同一（SHA-256 `e74f6219…375d`）、署名は v2 のみ。`aapt2 dump badging` の出力は、バージョンの行以外 0.1.54 と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確かめた。同梱ソースの `app/task/[id].tsx`・`TaskDraftList.tsx`・`task-draft-route.ts`・`draft-save.ts`・`Notes.tsx`・`note-body-scroll.ts`・`MonthCalendar.tsx`・`ScrollPeek.tsx`・`MobileDrag.tsx`・`mobile-drag.ts` と、shared の `holidays.ts`・`index.ts` がリポジトリと一致し、接続先が本番（`https://kotoseto.com`）で、ローカルの API を含まないことも確かめた。111,466,844 バイト、SHA-256 `7c53f7c7c04c241f20b2f52f7571a6fc64a74b788882b90c97f95d2d3cc869a8`。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.55-<sha256>.apk` へ登録し、取得し直したファイルの SHA-256 とサイズが一致することを確かめた。配布情報は `scripts/create-native-release.mjs` で作った。`ANDROID_RELEASE` の切り替えは、この PR のマージ後の本番公開で行う。
- PR #107 のマージ後、本番の配布用 URL から取得した APK の SHA-256 と署名証明書が一致することを確かめた。持ち主が Android 実機で 0.1.55 に更新し、下書き・プロジェクトの変更・つまみ・祝日・メモ・ウィジェットへの反映に問題がないことを確かめた（2026-11-25）。ビューのドラッグは、離す前から並びを入れ替える動きに変える（次の版）。
- 未確認: iOS（未配布）。次の版で、スマホのビューと集計カードのライブ並び替え（離す前の入れ替え、一覧の外で離すと元に戻る、ドラッグ中の ↑↓ の無効化、編集できなくなったときの知らせ）を Android 実機で確かめる。

## Android 0.1.54: ビューを 3 件にしまい、ツマミで続きを見る・広い画面でボードの列を横並び（2026-11-13。配布済み、実機で確認済み）

- PR #95 で、スマホアプリのビューは 3 件までしまって表示し、4 件以上あるときは右側のツマミを押さえて動かすと、しまったままビューの中をスクロールできるようにした。広い画面（幅 600 以上）で全幅にしたボードビューは、「未着手」「進行中」「完了」を横に並べる。
- Android `0.1.54` / versionCode `55` を、PR #95 のマージ後の main（`5b7b708`）にバージョンの更新を足したコミット（`db0297a`）から `eas build --local`（preview、eas-cli 27.7.2）で作成した。`:kotoseto-glance:testReleaseUnitTest` を含むビルドは成功した。署名証明書は配布中の 0.1.53 と同一（SHA-256 `e74f6219…375d`）、署名は v2 のみ。`aapt2 dump badging` の出力は、バージョンの行以外 0.1.53 と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確かめた。同梱ソースの `ScrollPeek.tsx`・`TaskView.tsx`・`TimelineView.tsx`・`MobileDrag.tsx`・`view-limit.ts`・`mobile-drag.ts`・`AuthPanel.tsx` がリポジトリと一致し、接続先が本番（`https://kotoseto.com`）で、ローカルの API を含まないことも確かめた。111,431,724 バイト、SHA-256 `e47bfbb51bfc98ec6032e40ff94d7c5cff1edd5b8efebab0516cac4934795e64`。
- この版から、PR #88 の Apple でのログインのコードも入る。本番の `/api/config` は `appleReady: false` なので、Apple のボタンはまだ出ない。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.54-<sha256>.apk` へ登録し、取得し直したファイルの SHA-256 とサイズが一致することを確かめた。配布情報は `scripts/create-native-release.mjs` で作った。PR #96 のマージ後、本番の配布用URLから取得したファイルの SHA-256 と署名証明書も一致した（配布用URLは本番に設定された版だけを返し、0.1.53 のURLは 404 になったので、`ANDROID_RELEASE` の切り替えも確かめられた）。
- 持ち主が Android 実機を 0.1.54 に更新し、ツマミでのスクロール、ページのスクロールを妨げないこと、広い画面でのボードの横並びを確かめて、問題ないと報告した（2026-11-13）。
- 未確認: iOS（未配布）。

## Android 0.1.53: ウィジェットで完了したタスクにチェックを付けてから隠す（2026-11-13。配布済み、実機で確認済み）

- 持ち主の Android 実機で 0.1.52 を確かめた結果: アプリではチェックがすぐ付き、ほかの変更も問題なかった。ウィジェットでは「完了したら非表示」がオンのとき、チェックが付かないままタスクが消えた。保存中（pending）のタスクも隠していたのが原因で、PR #92 で、保存が終わるまではチェックを付けて表示し、終わってから隠すように直した。
- Android `0.1.53` / versionCode `54` を、PR #92 のマージ後の main（`5eec49d`）にバージョンの更新を足したコミット（`3770e70`）から `eas build --local`（preview、eas-cli 27.7.2）で作成した。`:kotoseto-glance:testReleaseUnitTest`（18 件、PR #92 で変えた `hideOnCompletionShowsTheCheckUntilTheSaveFinishes` を含む）を含むビルドは成功した。ビルドに使ったソースの `WidgetActionModel.kt`・`KotosetoWidgetActions.kt` はリポジトリと一致した。署名証明書は配布中の 0.1.52 と同一（SHA-256 `e74f6219…375d`）、署名は v2 のみ。`aapt2 dump badging` の出力は、バージョンの行以外 0.1.52 と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確かめ、接続先が本番で、ローカルの API を含まないことも確かめた。111,414,224 バイト、SHA-256 `660fa42f5912ff63f52c70bae56e045b66a8a5b53a8d493b922a7556b199fd7d`。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.53-<sha256>.apk` へ登録し、取得し直したファイルの SHA-256 が一致することを確かめた。配布情報は `scripts/create-native-release.mjs` で作った。PR #93 のマージ後、本番の配布用URLから取得したファイルの SHA-256 と署名証明書も一致した（配布用URLは本番に設定された版だけを返し、0.1.52 のURLは 404 になったので、`ANDROID_RELEASE` の切り替えも確かめられた）。
- 持ち主が Android 実機を 0.1.53 に更新し、「完了したら非表示」がオンのウィジェットで、チェックが付いてからタスクが消えることを確かめて、直っていると報告した（2026-11-13）。
- 未確認: iOS（未配布）。

## Android 0.1.52: チェックの即時表示、メモの枠外保存、タスク作成の確認ほか（2026-11-12。配布済み、実機で確認済み。ウィジェットの不具合は 0.1.53 で修正）

- PR #89（タスク完了のチェックをすぐ表示（Android ウィジェットも）、メモを枠の外のタップで保存、タスク作成の途中で閉じるときの確認、作成ボタンを下に固定、ログイン画面のパスワード表示、プッシュ通知のオン・オフからスマホの通知設定を開く、定期タスクの編集）を含む。
- Android `0.1.52` / versionCode `53` を、PR #89 のマージ後の main（`5abe0ba`）にバージョンの更新を足したコミット（`278b991`）から `eas build --local`（preview）で作成した。`:kotoseto-glance:testReleaseUnitTest` を含むビルドは成功した。署名証明書は配布中の 0.1.51 と同一（SHA-256 `e74f6219…375d`）、署名は v2 のみ。`aapt2 dump badging` の出力は、バージョンの行以外 0.1.51 と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確かめた。同梱ソースの `TaskItem.tsx`・`Notes.tsx`・`ModalSheet.tsx`・`task/[id].tsx`・`AuthPanel.tsx`・`notification-settings.ts`・`push-settings.tsx`・`recurring-tasks.tsx` がリポジトリと一致し、接続先が本番で、ローカルの API を含まないことも確かめた。111,414,224 バイト、SHA-256 `0fd746bc044dd28cf2f73d9ea11a440d62a4b214f43111437a0c6a3b502a76d4`。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.52-<sha256>.apk` へ登録し（持ち主が Cloudflare に再ログイン）、取得し直したファイルの SHA-256 が一致することを確かめた。配布情報は `scripts/create-native-release.mjs` で作った。`ANDROID_RELEASE` の切り替えは、この PR のマージ後の本番公開で行う。
- PR #90 のマージ後、本番の配布用URLから取得したファイルの SHA-256 と署名証明書が一致し、0.1.51 のURLは 404 になった。
- 持ち主が Android 実機を 0.1.52 に更新して確かめ、アプリのチェックがすぐ付くことと、ほかの変更に問題がないことを報告した。ウィジェットは「完了したら非表示」がオンのとき、チェックが付かないままタスクが消えた。これは 0.1.53（PR #92）で直した。
- 未確認: iOS（未配布）。

## Appleでサインイン（2026-11-10。実装済み。Secret 未登録で、実際の Apple では未確認）

- 入れたこと: Web・Android の「Appleでサインイン」ボタン、iOS の Apple 標準ボタン、退会時と、確認コードを通さなかったアカウントの日次整理での Apple トークンの取り消し（日次整理では Google も。実際に消えたアカウントの分だけ）、プライバシーポリシーの更新。ボタンは `APPLE_TEAM_ID`・`APPLE_KEY_ID`・`APPLE_PRIVATE_KEY`・`APPLE_SERVICE_ID` の 4 つが揃ったときだけ出る（`/api/config` の `appleReady`）。登録の手順は `docs/DEPLOYMENT.md`、運用は `docs/OPERATIONS.md`。
- 決めたこと: 同じメールアドレスで、提供元が確認済みとしたときだけ、既存のアカウントにつなぐ。Apple でメールアドレスを非公開にした人（`@privaterelay.appleid.com`）は、ほかの方法で登録したアカウントとは別のアカウントになる。名前を Apple が送らないときは `ユーザー`。ログインには、これまでどおり確認コードが要る。iOS は認可コードをサーバーへ送り、更新用のトークンを保存する（退会時の取り消しに使う）。
- ローカルで確認したこと: 設定の有無によるボタンの出し分け、ID トークンでのログイン、同じメールアドレスの連携、名前（2 回目以降に送られないときは今の名前を残す）、利用停止中・退会済みのアカウント、Web・Android のコードの流れ（`/sign-in/social` で始め、Apple のページからの `form_post` の POST を受けて GET の callback へ転送し、Apple のトークンの受け口を差し替えた Miniflare のテストで、新しいアカウントと暗号化した更新用のトークンが保存され、セッションが確認コード待ちになるまで。Apple の送信元 `https://appleid.apple.com` と `null` だけを通し、ほかの送信元・ほかのパスは今までどおり断ることも確かめた。実際の Apple のページ・ブラウザの Cookie の扱いは確かめていない）、native-token の受け口（別人の `sub` は保存しない）、退会時の取り消し（Secret を消したあとの退会と、断られたらもう一方のクライアント ID で 1 回だけやり直すことを含む）の単体テストと Miniflare のテスト。日次整理での取り消し（消えたアカウントだけ、候補に選ばれたあとに確認した人は取り消さない、Secret が無いときは取り消さずに記録して消す）のテスト。Web のボタンのテスト、アプリのログイン画面のテスト（Apple のキャンセルはエラーにしない）。E2E の legal-pages・pastel-ui・workspace（Task 5 で 33 件成功）と、legal-pages の更新分。iOS シミュレーターのビルド（署名なしの Debug、`xcodebuild`）が成功した。
- 未確認: iOS の実機と TestFlight、Web と Android の実際の Apple でのログイン（持ち主自身の Apple ID で）、非公開メールの中継用アドレスへの確認コードの配達（`kotoseto@crelo.dev` を Apple の Email Communication に登録する作業は、持ち主が行っていて、登録の確認はまだ。登録が無いと中継用アドレスにはメールが届かない）、Secret は本番にまだ登録していない。本番へは何も反映していない。
- 次の作業（持ち主）: マージ後に 4 つの Secret を `wrangler secret put` で登録し、Web と Android で確かめる。iOS は配布の作業（署名つきビルド、TestFlight）で確かめる。

## Android 0.1.51: 通報とブロック、ログイン画面のキーボードの修正（2026-11-05。配布済み、実機で確認済み）

- PR #80（通報とブロックのアプリの画面、Google の拒否の案内）、PR #82（ログイン画面のキーボード）、PR #75（新規登録の入力の案内）を含む。
- Android `0.1.51` / versionCode `52` を、PR #82 のマージ後の main にバージョンの更新を足したコミット（`0fedcad`）から `eas build --local`（preview）で作成した。`:kotoseto-glance:testReleaseUnitTest` を含むビルドは成功した。署名証明書は配布中の 0.1.50 と同一（SHA-256 `e74f6219…375d`）、署名は v2 のみ。`aapt2 dump badging` の出力は、バージョンの行以外 0.1.50 と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確かめた。同梱ソースの `AuthPanel.tsx`・`ModalSheet.tsx`・`keyboard-safe-area.ts`・`blocked-users.tsx` がリポジトリと一致し、接続先が本番で、ローカルの API を含まないことも確かめた。111,400,408 バイト、SHA-256 `e5d3834e30f7e0b646932ec40d9c00b2c12ad59ad6557158e5f48001188360d3`。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.51-<sha256>.apk` へ持ち主が登録し、取得し直したファイルの SHA-256 が一致することを確かめた。配布情報は `scripts/create-native-release.mjs` で作った。PR #83 のマージ後、本番の配布用URLから取得したファイルの SHA-256 も一致した（配布用URLは本番に設定された版だけを返し、0.1.50 のURLは 404 になったので、`ANDROID_RELEASE` の切り替えも確かめられた）。
- 持ち主が Android 実機を 0.1.51 に更新し、ログイン画面のキーボード、通報とブロック、Google の拒否（テスト用の Google アカウントで、ログインのブラウザーの中に利用停止の文が出て、閉じるとアプリのログイン画面に戻ること）を確かめて、問題なかったと報告した（2026-11-05）。
- 未確認: 古い Android、キーボードの種類の違い、iOS（未配布。Google の拒否も iOS では未確認）。

## Android のログイン画面のキーボード（2026-11-04）

- 直したこと: Android でキーボードを出すと、ログイン画面のパスワードの欄とログインボタンが隠れ、スクロールもできなかった。edge-to-edge が有効だと Android は画面をキーボードの分だけ縮めず、ログイン前は全体の `KeyboardAvoidingView` も止まっている。`AuthPanel` の `KeyboardAvoidingView` を Android でも `padding` にした（iOS と同じ）。
- 確認したこと（Android エミュレーター、Android 16、Pixel 7 の大きさ、開発用ビルド、ローカルの API、2026-11-04）: 直す前に再現した（キーボードの上端より下にパスワードの欄とボタンがあり、スクロールできない）。直したあと、ログイン・新規登録・パスワードの再設定・確認コードのそれぞれで、入力欄と送信ボタンがキーボードの上に出ること、キーボードを閉じると元の配置に戻ること。キーボードを出したままボタンを押してログインできること。新規登録は Cloudflare の公開テスト用キーで本物の Turnstile を出し、確認が通って送信ボタンが押せるようになること、キーボードが閉じないこと。720×1280 の小さい画面とダークモードのログイン。確認コードは、ローカルの DB の自動確認を一時的に外して開いた（元に戻した）。
- iOS は変わらないこと（iOS シミュレーターの iPhone 17、同じ日）: ログイン画面のキーボードの動きが、これまでと同じ。
- 残っている動き（iOS も同じ。この変更では触っていない）: パスワードの欄を選んだまま「新規登録」に切り替えると、欄が増えた分だけパスワードの欄がキーボードに少し隠れる。指でスクロールすれば届く。
- 未確認: 古い Android、キーボードの種類の違い。Android の実機と、本番の API につながる配布用のビルド（`preview`）は、上の 0.1.51 で確かめた。

## 通報とブロックのアプリの画面（2026-11-04。PR #80 でマージ済み。Android は 0.1.51 で配布済み、iOS は未配布。iOS シミュレーターと Android エミュレーターで確認済み）

- ログイン画面: 登録すると利用規約とプライバシーポリシーに同意したことになる、という文をカードの最後に出す。2 つの名前は、それぞれ端末のブラウザーで開くリンク（`/terms`、`/privacy`）。確認コードの入力中は出さない。
- Google のログインが断られたとき（利用停止中のアカウントなど）: Google のログインは `errorCallbackURL` に Web のログイン画面を渡している。断られたときの文は、アプリの画面ではなく、ログインのブラウザーの中（Web のログイン画面）に出る。利用者はブラウザーを閉じてアプリに戻る。アプリはライブラリーがログインの結果の URL を捨てるため、アプリの画面に文を出すには、ログインの経路を自前で書き直す必要があり、見送った。
- メールのログインが断られたとき: 利用停止中の文（`SUSPENDED_MESSAGE`）がアプリの画面にそのまま出る（`AuthFlow` の既存の動き。テストで押さえた）。
- 投稿・メンバー・ともだち・招待からの通報とブロック、畳んだ投稿、設定のブロック中のユーザーも入れた。通報・ブロックの結果の文は、メンバー一覧では押した人の行に出る。
- 確認したこと: 単体テスト（`tests/native-auth-panel.test.ts`、`tests/auth-flow.test.ts`、`tests/native-friends-safety.test.ts`、`tests/native-safety-sheet.test.ts` ほか）、型チェック。
- 確認したこと（iOS シミュレーターの iPhone 17 と iPad Pro 11 インチ、ローカルの API、2026-11-04）: ログイン画面の同意の文と利用規約のリンク（Safari で開く）、投稿の通報（ブロックなし）→ 文と畳み → 開く → ブロック → 畳みの文が変わる、スレッドの最初の投稿と返信の畳み、設定のブロック中のユーザーの一覧と解除、ともだち・届いた招待・メンバーのメニュー、人の通報、ブロック中の相手の通報（「この人もブロックする」が出ない）、ダークモード、キーボードを出した状態で入力欄と送信ボタンに届くこと。結果の文がメンバー一覧の押した人の行に出ること（iPhone 17 と単体テストで確認）。iPad はメンバーの行とシートの表示。
- 確認したこと（iOS シミュレーターの iPhone SE の大きさ（375×667）、iOS 26.5、ローカルの API、2026-11-04）: キーボードを出した状態の通報のシート。見出しと閉じるボタンが隠れない、入力欄へ自動でスクロールする、「この人もブロックする」とキャンセルと送信がキーボードの上に見えて押せる、キーボードを出したまま通報の理由まで戻れる、送信のあとの文と畳み。同じ投稿はすでに通報していたので、新しい記録は作られていない（仕様どおり）。
- 確認したこと（Android エミュレーター、Android 16、Pixel 7 の大きさ、開発用ビルド、ローカルの API、2026-11-04）: メンバーからの通報（結果の文が行に出る、「この人もブロックする」）、投稿からの通報とブロック、畳む・開く・隠す、再起動とログアウト後の再ログインでも通報した投稿が畳まれたまま、届いた招待からのブロック、ともだちの行の「…」から通報の画面まで、チームのメンバーから隠れる、ブロック中のユーザーの一覧と解除、オフラインの文、ダークモードのシート、キーボードが出たときのシート、ログイン画面の同意の文と規約のリンク（Chrome が開くところまで）。
- Android の確認で直したこと: `ModalSheet` がキーボードの分だけ上がらず、通報の「詳しい内容」の欄と送信ボタンが隠れていた（edge-to-edge が有効だと、モーダルの画面はキーボードで縮まない）。`KeyboardAvoidingView` を iOS と同じ `padding` にした。これは同じシートを使う画面すべてに効く。入力欄の自動スクロール（`useRevealFocusedInput`）も Android で動くようにした。Android 16 でだけ確かめた。
- Android でエミュレーターを動かすときの注意: この Mac では `adb` が mDNS の処理で約 30 秒ごとに落ちるので、`ADB_MDNS=0` を付ける。アプリからローカルの API へは `adb reverse tcp:8787 tcp:8787` でつなぎ、`EXPO_PUBLIC_API_ORIGIN=http://127.0.0.1:8787` を使う（`10.0.2.2` はアプリの検証で弾かれる）。
- 未確認: Android の古い版、iOS の Google の拒否（ローカルでは試せない。iOS は未配布なので、PR #80 を含むビルドと持ち主のテスト用の Google アカウントで確かめる。Android は上の 0.1.51 で確かめた。ログインのブラウザーの中に利用停止の文が出て、閉じるとアプリのログイン画面に戻る）、VoiceOver と TalkBack、iPhone SE の大きさで入力欄からあふれる長い文。

## 通報とブロックの Web の画面（2026-11-03。本番に反映し、Web の Chrome で確認済み。Safari とアプリは未確認）

- ログイン画面: 登録とログインの同意の文（利用規約・プライバシーポリシー）を出す。利用停止中のアカウントで Google のログインが断られたときは、利用停止中であることを示す文を出す。
- 畳む: ブロックした人の投稿と、通報した投稿は、スレッド・検索・「元のチャット」でも畳んで表示する。畳んだ投稿は、押して開ける。
- 通報とブロック: 投稿、メンバー一覧、ともだち、届いた招待から、通報とブロックができる。
- 解除: 「設定 → ブロック中のユーザー」に一覧が出て、「解除」でブロックを外せる。
- 確認したこと: 単体・結合テストと Web の E2E（`e2e/report-block.spec.ts` ほか）。
- 確認したこと（本番、2026-11-03、Chrome）: テスト用のアカウント 2 つで、画面からの通報、`info@crelo.dev` へのメール、`show`、`delete-message`、`suspend`、メールのログインと Google のログインの利用停止の文、`unsuspend`、`close`、ブロック、設定の一覧（`blocks.list`）と解除を通した。テスト用のアカウントは退会済み。
- 未確認: Safari（E2E も本番の確認も Chrome だけ）。
- アプリ（iOS と Android）の画面は PR 3。上の「通報とブロックのアプリの画面」を参照。

## 通報とブロックのサーバー側（2026-11-01。本番に反映し、2026-11-03 に確認済み）

- 入れたもの: ブロックの API、通報の API（投稿と人。1人1日20件まで）、通報を運営者（`REPORT_MAIL_TO` = `info@crelo.dev`）へ知らせるメール、アカウントの利用停止、運営者のコマンド `bun run moderation list|show|close|delete-message|suspend|unsuspend [--local]`、利用規約の第3条（禁止事項）の追加と新しい第4条（通報とブロック。以降は1条ずつ繰り下げ、2026年11月1日改定）、プライバシーポリシー（通報とブロックの記録、通報は閉じてから1年で削除）、`docs/OPERATIONS.md` の「通報とブロック」。マイグレーションは `0026_report_block.sql`。
- ブロックしても、相手の招待は取り消さない（相手に知られないため）。ブロックされた人が送った招待は、ふつうの上限を数えたうえで、メールを送らず、ブロックした人の「届いた招待」にも出さない。
- 通報のメールの枠は1日20通。確認コード以外のメール（登録・再設定・招待・通報）は、全体の90通のうち70通で止まり、確認コード用の20通を残す。枠を超えた日の通報は、保存したままメールを出さない（`report_mail_skipped`）ので、毎日 `bun run moderation list` で確かめる。
- 画面: Web は次の節（PR 2）で入れた。アプリ（iOS と Android）の画面は、一番上の「通報とブロックのアプリの画面」の節に書いた。
- 確認したこと（本番、2026-11-03）: 持ち主のテスト通報で、通報の知らせが `info@crelo.dev` の受信トレイに届いた（1 通で確かめただけなので、迷惑メールに入らないことを保証するものではない）。
- 本番への反映: マイグレーション `packages/db/migrations/0026_report_block.sql` は、2026-11-02 に `bun run db:migrate:remote` で本番に適用した（`db:migrate:remote` が流すのは `apps/server/wrangler.jsonc` の `migrations_dir` にある `packages/db/migrations/` だけ。drizzle 側の `packages/db/src/migrations/20261101151550_report_block/` は、スキーマの差分を作るための生成物で、本番には流さない）。

## Turnstile を本番で有効にした（2026-10-31。Web と Android 実機で確認済み、iOS 実機は未確認）

- 持ち主が本番の Worker に `TURNSTILE_SECRET_KEY` を登録し（`wrangler secret put`、Success）、続けてサイトキーを入れる PR #71 をマージした。デプロイ後、`https://kotoseto.com/api/config` の `turnstileSiteKey` が本番のサイトキーになったことを確かめた。
- Web: 持ち主の普段のブラウザで、使い捨てのメールアドレスで新規登録し、確認メールが届いた。Claude が自動操作するアプリ内ブラウザでは、確認がエラー 600010（ボットと判断）で通らなかった。自動操作のブラウザなので想定どおりで、設定の誤りを示すエラー（サイトキー・ホスト名）は出なかった。
- Android: 0.1.49 では確認が成功してもトークンを受け取れず、新規登録のボタンが押せなかった。表示の左右も見切れていた。PR #73 で直し、0.1.50 を配布した（下の Android 0.1.50 を参照）。持ち主の Android 実機の 0.1.50 で、確認が見切れずに（compact 表示で）出ること、確認後に登録ボタンが押せること、確認メールが届くことを確かめた。
- 0.1.50 の実機で、短いパスワードで登録しようとすると、名前を入れているのに「名前と10〜128文字のパスワードを入力してください。」と出た。PR #75 で、間違っている項目だけを示すようにした（パスワード再設定で短いパスワードのときに「接続できませんでした」と出ていた不具合も、同じ PR で直した）。PR #75 は 2026-10-31 にマージした。Web はそのデプロイで直り、Android は 0.1.50 より後の版から直る。
- ログ: `wrangler tail` は、デプロイのあとで切れていたため、新規登録を記録できなかった。代わりに、Cloudflare のダッシュボードの Workers Observability（taskroom のログ）で、2026-10-31 16:27〜22:27（日本時間、有効にする前から確認のあとまで）を検索した。`turnstile_` を含む記録（`turnstile_rejected`・`turnstile_unavailable`・`turnstile_misconfigured`）は 0 件だった。同じ検索で `auth_confirmation` は 34 件見つかったので、検索はログの中身まで見ている。有効にしてから数時間で、新規登録も数件だけなので、もう一度確かめた（次の項目）。
- ログの再確認（2026-11-05）: 同じダッシュボードで、前回の終わりから 2026-10-31 22:27〜2026-11-05 06:40（日本時間）を 5 つに分けて検索した（24 時間ずつ 4 つと、最後の約 8 時間）。`turnstile_` を含む記録は、すべての範囲で 0 件だった。同じ範囲の `auth_confirmation` は 3・10・12・19・13 件（計 57 件）で、この間のログが残っていて検索できることを確かめた。0 件なのは、記録された拒否・通信の失敗・設定の誤りが無いという意味で、Turnstile を通った回数は分からない。
- ログを検索するときの注意: 「最後の 7 日」のような広い範囲では、結果が欠けることがある。7 日の範囲全体の `auth_confirmation` は 50 件で、その一部の 2026-10-31 22:27 以降だけを分けて検索した合計の 57 件より少なかった。「データ量が多いため結果が不完全になる可能性があります」と出ないこともあるので、24 時間以内に分けて検索する。
- 未確認: iOS 実機。iOS 版はまだ配布していない。iOS はシミュレーター（Cloudflare のテスト用キー）だけで確かめた。iOS 版を配布する前に、本番のキーで新規登録を確かめる。

## Android 0.1.50: Android でTurnstileのトークンを受け取れない不具合を直す（2026-10-31。配布済み、実機で確認済み）

- Turnstile を本番で有効にしたあと（PR #71）、Android 実機の 0.1.49 では確認が「成功しました!」になるのに、新規登録のボタンが押せないままだった。確認の表示も左右が見切れていた。
- 原因: react-native-webview 13.16 の Android は、メッセージの送り元を WebMessageListener の origin（`https://kotoseto.com`）だけで知らせる。アプリは確認ページのURLと一致するかを見ていたので、トークンを捨てていた。iOS はURL全体を知らせるので、シミュレーターでは起きなかった。PR #73 で、API_ORIGIN を送り元として受け付けるようにした。幅が 300px 未満のときは、Turnstile の compact 表示（150×140）にした。
- Android `0.1.50` / versionCode `51` を、PR #73 のマージ後の main から `eas build --local`（preview）で作成した。ビルドは成功した。署名証明書は 0.1.49 と同じ（SHA-256 `e74f6219…375d`）で、署名は v2 だけ。`aapt2 dump badging` の違いはバージョンの行だけだった。`verify-native-bundle.py` で、バンドル・ソースマップ・同梱ソースの一致を確かめた。同梱ソースの `turnstile-page.ts`・`TurnstileField.tsx`・`AuthPanel.tsx` はリポジトリと一致した。111,358,908 バイト、SHA-256 `8a2b8deea17cd69181ad42818af279109ebcf2e54ba8d75f4c7ac775aa741701`。
- 非公開 R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.50-<sha256>.apk` へ登録し、取得し直したファイルの SHA-256 が一致することを確かめた。PR #74 のマージ後、本番の配布用URLから取得したファイルの SHA-256 も一致した（配布用URLは本番に設定された版だけを返すので、`ANDROID_RELEASE` の切り替えも確かめられた）。持ち主の Android 実機で 0.1.50 に更新し、新規登録できることを確かめた（上の「Turnstile を本番で有効にした」を参照）。

## Android 0.1.49: 新規登録のボット対策（Turnstile）に対応（2026-10-31。配布済み。Android の新規登録は 0.1.50 で修正）

- PR #65（Turnstile の確認）と PR #69 を含む。PR #69 は、アプリが開く `https://kotoseto.com/turnstile.html` を Workers Assets が `/turnstile` へ転送するのに、アプリがその転送先を止めていた不具合を直した（直す前は、有効にするとアプリからメールアドレスで新規登録できなかった）。iOS シミュレーター（iOS 26.5、iPhone 17）で、ローカルのサーバーと Cloudflare のテスト用キーを使い、直す前の失敗と直したあとのトークンの受け取りを確かめた。
- Android `0.1.49` / versionCode `50` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。`:kotoseto-glance:testReleaseUnitTest` を含むビルドは成功した。署名証明書が配布中の0.1.48と同一（SHA-256 `e74f6219…375d`）、署名はv2のみであることを確認した。`aapt2 dump badging` の出力はバージョン行以外0.1.48と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確認した。同梱ソースの `turnstile-page.ts`・`TurnstileField.tsx`・`AuthPanel.tsx` がリポジトリと一致し、バンドルに `/turnstile.html` が含まれることを確認した。111,358,396バイト、SHA-256 `416dba2b0ffd867df3292b220d62a2afc731b66d452e632cdd5b112218f163d1`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.49-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。配布情報は `scripts/create-native-release.mjs` で作った。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。Android の実機での Turnstile の表示と新規登録は未確認（Turnstile を本番で有効にしたあとに確かめる）。

## ホストの譲渡とアカウントの削除（2026-10-31。PR で確認中、本番は未反映）

- ホストの譲渡: ホストが「プロジェクトの設定」から別のメンバーにホストを譲れる（Web とアプリ）。相手は管理者になり、前のホストは管理者のまま残る。相手に「ホストの引き継ぎ」のアプリ内通知とプッシュが届く。譲渡のときに容量の上限は確認しない。
- アカウントの削除（退会）: 「設定 → アカウント → 退会」（Web とアプリ）。ホストのプロジェクトは、譲るか削除するかを選ぶ。個人のデータは消し、`user` の行は匿名（`退会したユーザー`）にして残す。Google のトークンは取り消し、Apple は PR 4 で足す。管理者（`OWNER_EMAIL`）は退会できない。公開の案内ページは `/account-deletion`。バックアップからは最長約 35 日で消える。
- D1 のマイグレーション `0025_account_deletion.sql`（drizzle 側は `20261030215430_account_deletion`）を足した（`user.deleted_at`）。本番では、マージの前に `bun run db:migrate:remote` を実行する。
- 運用の手順は `docs/OPERATIONS.md` の「退会とホストの譲渡」。持ち主の作業: Google Play Console の「データの削除」欄に `https://kotoseto.com/account-deletion` を登録する。
- 確認したこと: 単体・結合テスト（`tests/account-deletion*.test.ts`、`tests/project-lifecycle.test.ts` ほか）、Web の E2E（`e2e/account-deletion.spec.ts`）。未確認: 本番への反映、実機のアプリでの退会、Google のトークン取り消しの実際の応答。

## 添付容量のホストごとの上限（2026-10-30。PR で確認中、本番は未反映）

- 添付の容量を、プロジェクトのホストごとに数え、上限を超えるアップロードを断る。上限の既定は 1GiB で、ホストごとに `storage_limits` で変えられる。ホストの使用量には、使用中の添付と 24 時間以内にアップロードした添付だけを数える。アプリ全体の上限（環境変数 `STORAGE_TOTAL_LIMIT_BYTES`、既定 100GiB）も加えた。アイコン画像もアプリ全体の分に数える。上限で断られたときの文言は、ホストか、ホストでないか、全体の上限かで分けた。
- 設定画面（Web とアプリ）の「アカウント」に、押せない行「添付の容量」を足した。`<使用量> / <上限> 使用中（ホストのプロジェクトの合計）` と出る。読み込み中は「読み込んでいます」、失敗したら「容量を読み込めませんでした」。
- D1 のマイグレーション `0024_storage_limits.sql`（drizzle 側は `20261030052242_storage_limits`） を足した（`storage_limits` 表、ホストが未記録のプロジェクトの補完。すでに 1GiB 以上使っているホストには、使用量の 1.5 倍（最低 5GiB）の上限を入れる）。本番では、デプロイの前に `bun run db:migrate:remote` を実行する。
- 運用の手順は `docs/OPERATIONS.md` の「容量と費用の確認」。
- 確認したこと: 単体テスト（`tests/storage-limits.test.ts` ほか）、Web の E2E（`e2e/storage-usage.spec.ts`）。未確認: 本番への反映、実機のアプリでの表示。

## 登録の公開（2026-10-30。PR で確認中、本番は未反映）

- 招待がなくても、誰でもメールアドレスまたは Google で登録できるようにした。登録した人は、初回の読み込みで共通のワークスペース（`workspace-main`）に入る。プロジェクトへの参加は、これまでどおりプロジェクトの招待が必要で、招待リンクは、宛先と違うメールアドレスでログインしたアカウントでも参加できる（アプリ内のともだち画面からの参加は宛先のアカウントだけ）。
- ログインごとのメール確認コードは変えていない。審査用の 1 アカウントだけ、メールアドレスとパスワードのログインで確認コードを省略できる（手順は `docs/OPERATIONS.md` の「審査用のアカウント」）。
- ログイン画面の注記を「はじめての方は「新規登録」から登録できます。」に変え、403 のときの文言から招待の案内を外した。`README.md` と `docs/` の招待制の記述も直した。
- D1 のマイグレーション `0023_login_confirmed.sql` を追加した（`user.login_confirmed_at` と `user.invited_era`。今いる利用者は誰も確認済みにはしないが、招待制の時期のアカウントとして印を付け、確認コードは新規登録用の枠を使わない）。本番では、デプロイの前に `bun run db:migrate:remote` を実行する。
- 未確認: 本番への反映と、実機・本番での新規登録。
- 添付容量のホスト別上限は、PR 2 で実装した（上の「添付容量のホストごとの上限」）。登録の公開は、本番へは容量の上限（PR 2）と同時かその後に出す。
- ホストの譲渡と退会は PR 3 で実装した（上の「ホストの譲渡とアカウントの削除」）。計画のみ（未実装）: `docs/superpowers/` にある Sign in with Apple は、設計と計画だけで、まだ実装していない。

## iOS 版（その 1）: iOS シミュレーターで動かし、Android 版とそろえる（2026-10-29。PR で確認中、実機は未確認）

- 設計は `docs/superpowers/specs/2026-10-29-ios-app-design.md`、計画は `docs/superpowers/plans/2026-10-29-ios-parity.md`。署名なしのシミュレーター向けビルドで、ローカルの API とテスト用データだけを使った。本番の API とデータは使っていない。手順は `docs/MOBILE.md` の「iOSシミュレーターで動かす」。
- iOS 26.5 のシミュレーター（iPhone 17、iPhone 17e、iPad Pro 11-inch (M5)）で、ビルド、ログイン、タスクの作成・完了・編集、チャットの投稿とスレッド、ビューの切り替え、設定の変更、ライト・ダーク、オフライン、ウィジェット（小・中・大）を確かめた。iPhone SE のシミュレーターが無いため、小さい画面は iPhone 17e で代わりに確かめた。
- 直した違い: iOS のウィジェットに内容が出ない（null を UserDefaults に保存できず失敗していた）、ウィジェットのダークモードの配色、ウィジェット設定画面の説明、チャットの先頭が隠れる・開き直すと古い投稿で開く、キーボードの上の空白と入力欄・ボタンの隠れ、シートの上端、Google カレンダーのアイコンのずれ、iPad で画面が横いっぱいに広がる、接続できないときの英語のエラー文（この文は Android も日本語になる）。
- `bun run ci:build` は成功した。違いの一覧と画面写真は `output/ios-parity/2026-10-29/`（コミットしない）。
- 未確認: 実機での動作、Google ログイン（本番の Google アカウントが要る）、通知の実配信（APNs 鍵が要る）、署名と配布。いずれも作業 3 で確かめる。Sign in with Apple・アカウント削除などの審査の必須項目は作業 2 で行う。

## Android 0.1.48: タスク行の詳細表示の見直し、メモの4列表示・タイトル未入力での作成（2026-10-28。配布設定はPRで反映、実機確認待ち）

- PR #55 を含む。タスク行の詳細は、進行中・期限（「期限 〇〇」）・優先度（「優先度 高」）が設定されているものだけ表示し、未着手・期限なし・優先度なしは出さない。メモは幅600dp以上（横向き・ワイド画面）で4列、縦向きは2列。メモはタイトル未入力でも作成でき（一覧・ウィジェットでは「無題のメモ」表示）、タスクへ変換するときだけタイトルが必要。WEBも同じ。本番D1へ `0022_note_optional_title.sql` を適用済み（メモ2件は保持）。
- Android `0.1.48` / versionCode `49` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。`:kotoseto-glance:testReleaseUnitTest` を含むビルドは成功した。署名証明書が配布中の0.1.47と同一（SHA-256 `e74f6219…375d`）、署名はv2のみであることを確認した。`aapt2 dump badging` の出力はバージョン行以外0.1.47と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確認した。同梱ソースに `UNTITLED_NOTE` と `isWideScreen`（メモ画面）、`meta.length`（タスク行）が含まれることを確認した。110,457,446バイト、SHA-256 `9c88fcb5704f92bcfb8b5f70e7449538f2280b7aaf6dbbad0eab45584bfc836c`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.48-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機でのタスク行の表示、メモの4列表示、タイトル未入力でのメモ作成は未確認。

## Android 0.1.47: スクロールでヘッダーを隠すときの揺れと一番下への移動を直す（2026-10-28。配布設定はPRで反映、実機確認待ち）

- PR #53 を含む。0.1.46 では、ヘッダーを隠すときに高さを0にしていたため、指で動かしている最中に一覧の位置がずれた。Androidはこれを逆方向のドラッグと読み取ってスクロール位置を戻し、ヘッダーの表示と非表示を繰り返して画面が揺れた。その大きな動きをはじく速さと判定して、一覧の一番下まで移動していた。0.1.47 ではヘッダーを一覧の上に重ねてスライドさせ、一覧の大きさと位置を変えない。
- Android `0.1.47` / versionCode `48` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。`:kotoseto-glance:testReleaseUnitTest` を含むビルドは成功した。署名証明書が配布中の0.1.46と同一（SHA-256 `e74f6219…375d`）、署名はv2のみであることを確認した。`aapt2 dump badging` の出力はバージョン行以外0.1.46と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確認した。同梱ソースに `onOverlayLayout` が含まれ、0.1.46には含まれないことを確認した。110,456,662バイト、SHA-256 `38631b7be0c869b94db46c8a881f216d969a189112ffd769dd94f38db015b4ce`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.47-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機でのスクロール・ヘッダーの表示切り替え・ドラッグ操作は未確認。

## Android 0.1.46: ヘッダーとボトムナビを細くし、ヘッダーをスクロールで隠す（2026-10-28。配布設定はPRで反映、実機確認待ち）

- PR #51（ボトムナビとホームのヘッダーを細くする。ホームの一覧を下にスクロールするとヘッダーを隠し、上へ戻すか一番上で表示する。オフライン・エラー・招待の表示は隠さない）を含む。
- Android `0.1.46` / versionCode `47` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。`:kotoseto-glance:testReleaseUnitTest` を含むビルドは成功した。署名証明書が配布中の0.1.45と同一（SHA-256 `e74f6219…375d`）、署名はv2のみであることを確認した。`aapt2 dump badging` の出力はバージョン行以外0.1.45と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確認した。同梱ソースに `createScrollHeader` が含まれ、0.1.45には含まれないことを確認した。110,455,170バイト、SHA-256 `c1a5630f834afce52820f315e3f722a006c136b41100f544793edaff56b78379`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.46-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機でのインストール、ヘッダー・ボトムナビの大きさ、スクロールでの表示切り替えは未確認。

## Android 0.1.45: 広い画面のカラム数をビューごとに全幅・半幅で選べる（2026-10-27。配布設定はPRで反映、実機確認待ち）

- PR #47（画面幅600dp以上のとき、ビューの編集画面で「広い画面での幅」を全体の設定に従う／全幅（1カラム）／半幅（2カラム）から選べるようにする。設定はこの端末だけに保存し、同期しない。ビュー削除時にその設定も消す）を含む。
- Android `0.1.45` / versionCode `46` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。`:kotoseto-glance:testReleaseUnitTest` を含むビルドは成功した。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.44と同一（SHA-256 `e74f6219…375d`）、署名はv2のみであることを確認した。`aapt2 dump badging` の出力はバージョン行以外0.1.44と一致した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソースの一致を確認した。同梱ソースに `kotoseto.viewColumns` と `columnsForView` が含まれ、0.1.44には含まれないことを確認した。110,450,510バイト、SHA-256 `499c1a17723e2f8f7a80d631768e290bbad7fd5587821b069bed4daa52e112dc`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.45-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機（折りたたみ・横画面）でのインストールとビューごとの幅の表示は未確認。

## Android 0.1.44: 折りたたみ・横画面で1カラム/2カラムの切り替え（2026-10-26。配布設定はPRで反映、実機確認待ち）

- PR #44（画面幅600dp以上のときだけ、ホームのビュー・一覧/カード・過去のタスクを2カラム表示にし、設定「広い画面のカラム数」で1カラムにも切り替えられるようにする。`app.json` の `orientation` を `default` にして横向きを許可）を含む。
- Android `0.1.44` / versionCode `45` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。`:kotoseto-glance:testReleaseUnitTest` は18件すべて合格した。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.43と同一（SHA-256 `e74f6219…375d`）、署名はv2のみであることを確認した。`aapt2 dump badging` の出力は、バージョン行と、縦向き固定をやめたことで消えた `uses-feature android.hardware.screen.portrait`（とそのimplied-feature）以外0.1.43と一致した。MainActivityの `screenOrientation` は `portrait` から `unspecified` になった。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソース・更新プロトコルv3の一致を確認した。同梱ソースに `columns-context.tsx` と `WIDE_SCREEN_MIN_WIDTH = 600`、バンドルに `kotoseto.columns` が含まれ、0.1.43には含まれないことを確認した。110,448,050バイト、SHA-256 `ac4fa1dbaae7ecca2064551f0e2cdedfa563a01142a29694a91dc3f41f6869b1`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.44-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機でのインストール・横向きや折りたたみを開いた状態での表示は未確認。

## Android 0.1.43: ウィジェット設定のダークテーマ文字色（2026-10-24。配布設定はPRで反映、実機確認待ち）

- PR #38（ウィジェット設定画面の選択肢の文字色をテーマの前景色にし、ダークテーマで黒文字にならないようにする）を含む。
- Android `0.1.43` / versionCode `44` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。`:kotoseto-glance:testReleaseUnitTest` は18件すべて合格した。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.42と同一（SHA-256 `e74f6219…375d`）、署名はv2のみ、`aapt2 dump badging` の出力がバージョン行以外0.1.42と一致することを確認した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソース・更新プロトコルv3の一致を確認した。同梱ソースの `widgets.tsx` に `style={styles.optionText}`（7か所）と `optionText: { color: colors.foreground }` が含まれ、0.1.42には含まれないことを確認した。110,444,194バイト、SHA-256 `2fa9fb1384c06b0a7842a79947a0343ff4bc4b1070aa834bbe538d03915e74a0`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.43-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機でのインストール・ダークテーマでの表示は未確認。

## Android 0.1.42: メモウィジェットの「メモを追加」ボタン（2026-10-24。配布設定はPRで反映、実機確認待ち）

- PR #36（メモの表示枠に「メモを追加」ボタンを表示する設定と、ボタンから新規メモを開くリンク。本番D1に `0021_widget_add_button` 適用済み）、#35（WEB版のメモ保存の修正、Web側）を含む。
- Android `0.1.42` / versionCode `43` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。#36のKotlin変更はコンパイルでき、`:kotoseto-glance:testReleaseUnitTest` は18件すべて合格した。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.41と同一（SHA-256 `e74f6219…375d`）、署名はv2のみ、`aapt2 dump badging` の出力がバージョン行以外0.1.41と一致することを確認した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソース・更新プロトコルv3の一致を確認した。同梱ソースに `addButton` の設定と `NEW_NOTE_LINK`、dexに `mode=notes&note=new` と「＋ メモを追加」が含まれ、0.1.41には含まれないことを確認した。110,444,098バイト、SHA-256 `7521b56ba0df66e20acaa1ee15a445b624a8cf898934b4a19094baacbeb4fdd5`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.42-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機でのインストール・「メモを追加」ボタンの動作は未確認。

## Android 0.1.41: ウィジェットのメモ一覧・メモ画面の改善（2026-10-24。配布設定はPRで反映、実機確認待ち）

- PR #32（ウィジェットの表示枠に「メモ」を追加し、メモの行からそのメモを開く）、#33（アプリのメモ一覧を2列にし、保存ボタンを固定フッターへ移し、保存後にモーダルを閉じる）を含む。
- Android `0.1.41` / versionCode `42` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。#32のKotlin変更はコンパイルでき、`:kotoseto-glance:testReleaseUnitTest` は18件すべて合格した。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.40と同一（SHA-256 `e74f6219…375d`）、署名はv2のみ、`aapt2 dump badging` の出力がバージョン行以外0.1.40と一致することを確認した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソース・更新プロトコルv3の一致を確認した。同梱ソースに `kind: "notes"`・`note` パラメータ・`numColumns={2}`・固定フッターの保存ボタン、dexに `parseWidgetNotes`・`mode=notes` のリンクが含まれ、0.1.40には含まれないことを確認した。110,443,466バイト、SHA-256 `0702a6ccdb992009a72835a5db242414739df018a47872aa125ddd5185f3799e`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.41-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機でのインストール・メモウィジェット・メモ画面の動作は未確認。

## Android 0.1.40: カレンダーウィジェットで開始日〜期限のバー表示（2026-10-24。配布設定はPRで反映、実機確認待ち）

- PR #30（カレンダーの表示枠で、開始日と期限があり2日以上にまたがるタスクを週ごとのバーで表示）を含む。
- Android `0.1.40` / versionCode `41` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。#30のKotlin変更はコンパイルでき、`:kotoseto-glance:testReleaseUnitTest` は新しい `WidgetActionModelTest`（11件）を含め全件合格した。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.39と同一（SHA-256 `e74f6219…375d`）、署名はv2のみ、`aapt2 dump badging` の出力がバージョン行以外0.1.39と一致することを確認した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソース・更新プロトコルv3の一致を確認した。同梱ソースの `widgets-data.ts` に `widgetBarSegments` と `ranges`、dexにバー描画（`widgetBarSegments`・`parseWidgetRanges`・`WidgetBarSegment`）が含まれ、0.1.39には含まれないことを確認した。110,441,154バイト、SHA-256 `bf3970d1ea2fcb83c11ee1df0d9a10adc55e53d885c9ff07ba591d75637ec1da`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.40-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機でのインストール・バーの描画は未確認。

## Android 0.1.39: 復帰後に閲覧のみのまま残る問題の修正・ウィジェットのカレンダーで完了タスクを表示（2026-10-24。配布設定はPRで反映、実機確認待ち）

- PR #27（ウィジェットのカレンダーでも完了済みのタスクを表示）、#28（復帰時・切断中に通信状態を問い合わせ直し、「切断」のまま閲覧のみに残らないようにする）を含む。
- Android `0.1.39` / versionCode `40` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.38と同一（SHA-256 `e74f6219…375d`）、署名はv2のみ、`aapt2 dump badging` の出力がバージョン行以外0.1.38と一致することを確認した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソース・更新プロトコルv3の一致を確認した。ソースマップの同梱ソースに `network-state.ts`（AppStateがactiveになったときの `getNetworkStateAsync`）と `tasksForWidget` のカレンダーで完了タスクを残す変更が含まれ、0.1.38には含まれないことを確認した（`getNetworkStateAsync` の文字列自体はexpo-network由来で0.1.38にもあるため、同梱ソースで判定）。110,439,402バイト、SHA-256 `1085c5f58490b66fac12e8f076f643f3109529a8aa687a7c8310c3ac4cea8084`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.39-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機でのインストール・復帰後の通信状態・ウィジェットの表示は未確認。

## Android 0.1.38: 期限「未設定」・カレンダーの完了タスク・ウィジェット改善・復帰時の閲覧のみ修正（2026-10-24。配布設定はPRで反映、実機確認待ち）

- PR #23（バックグラウンドから戻ったときに閲覧のみのまま残らないようにする）、#24（ビューの期限の範囲に「未設定」、カレンダーでは完了タスクを常に表示）、#25（ウィジェットの名前・優先度表示・タスク詳細への遷移、ライトテーマの配色、月切替のタップ範囲、完了時の即時非表示）を含む。
- Android `0.1.38` / versionCode `39` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。Gradleのユニットテストを含むビルドは成功。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.37と同一（SHA-256 `e74f6219…375d`）、署名はv2のみ、権限とSDK設定（minSdk 24・targetSdk 36・compileSdk 36）が0.1.37と同一であることを確認した。`verify-native-bundle.py` でバンドル・ソースマップ・同梱ソース・更新プロトコルv3の一致を確認した。JSバンドルに「未設定」、ネイティブコードに `kotoseto:///task/` への遷移と完了時の即時非表示・月切替のタップ範囲の処理が含まれ、0.1.37には含まれないことを確認した。110,437,878バイト、SHA-256 `6c443a872e8485117804fce7b4cfe95d41c7d81e4eaaca97c223ea41b21fbaf1`。
- ビルド用のJDK 17を置いていた `/private/tmp` が自動削除で消えていたため、公式のTemurin 17.0.21（チェックサム一致を確認）を `~/Library/Java/JavaVirtualMachines` に入れ直した。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.38-<sha256>.apk` へ登録し、取得し直したファイル（110,437,878バイト）のSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行う。実機でのインストール・ウィジェットの表示は未確認。

## Android 0.1.37: ウィジェットの並び順・スクロール表示・タップでホームへ（2026-10-22。配布設定はPRで反映、実機確認待ち）

- ウィジェット設定に並び順（期限が近い順・優先度が高い順・更新が新しい順。カレンダーは対象外）を追加し、ウィジェット上で最大50件をスクロールして見られるようにした。ウィジェットのタップはホーム（`kotoseto:///?mode=page`）を開き、カレンダーの日付だけはその日のタスクを開く。設定画面のタスク一覧は削除した（PR #20）。サーバー側は `widget_slots.sort` 列（マイグレーション 0019）を本番DBに適用済み。
- Android `0.1.37` / versionCode `38` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。Gradleのユニットテストを含むビルドは成功。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.36と同一（SHA-256 `e74f6219…375d`）、権限とSDK設定が0.1.36と同一、署名はv2であることを確認した。JSバンドルに「並び順」「優先度が高い順」「更新が新しい順」「期限が近い順」「期限未設定」、ネイティブコードに `mode=page` とスクロール一覧（LazyColumn）の処理が含まれる。110,451,038バイト、SHA-256 `a904d016bf0f80c45da1c8666853414f5c1f99ab46f44dd625fd66a63d8ca21f`。
- ビルド用のAndroid SDKを置いていた `/private/tmp` の一部が自動削除で壊れたため、公式の `sdkmanager` で `~/Library/Android/sdk` に入れ直した（platforms;android-36、build-tools 35.0.0/36.0.0、NDK 27.1.12297006、CMake 3.22.1）。以後のビルドは `ANDROID_HOME=~/Library/Android/sdk` を指定する。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.37-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えは[本番公開フロー](https://github.com/tachi-hideki-crelo/kotoseto/actions/runs/39631985495)（PR #21）で行い、成功した。公開先で更新情報（v3は0.1.37 / 38、旧クライアント向けは空）、HEAD 200・長さ110,451,038、先頭と末尾1KiBの範囲取得とローカルの署名済みAPKとの一致、別のハッシュの404、ヘルス200を確認した。APK全体の再取得とSHA-256の照合は公開先では行っていない（R2に登録した時点で取得し直して一致を確認済み）。実機でのインストール・ウィジェットの表示は未確認。

## Android 0.1.36: タスク作成のプロジェクト選択・時刻入力、ウィジェットの表示改善（2026-10-21。配布設定はPRで反映、実機確認待ち）

- スマホのタスク作成でプロジェクトを選べるようにし、時刻を手入力（`1830` → `18:30` の自動補完）と一覧選択の両方に対応した。ウィジェットは表示テーマに連動し、左上の余白拡大、期限の表示、□のチェックボックス、設定のプロジェクト「すべて」・期間「期限未設定」を含む（PR #15）。
- Android `0.1.36` / versionCode `37` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。Gradleのユニットテストを含むビルドは成功。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.35と同一（SHA-256 `e74f6219…375d`）、権限とSDK設定が0.1.35と同一、署名はv2であることを確認した。JSバンドルに「期限未設定」「すべてのプロジェクト」「一覧から選択」の文言、ネイティブコードにウィジェットのテーマ・期限ラベルの処理と暗色リソースが含まれる。110,451,230バイト、SHA-256 `f194a826218b09807fa11c986c744caa1b896f94d579b0230318d7e36e1f9cef`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.36-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えは[本番公開フロー](https://github.com/tachi-hideki-crelo/kotoseto/actions/runs/39603633251)（PR #18）で行い、成功した。公開先で更新情報（v3は0.1.36 / 37、旧クライアント向けは空）、HEAD 200・長さ110,451,230、先頭と末尾1KiBの範囲取得とローカルの署名済みAPKとの一致、別のハッシュの404、ヘルス200を確認した。APK全体の再取得とSHA-256の照合は公開先では行っていない（R2に登録した時点で取得し直して一致を確認済み）。実機でのインストール・ウィジェットの表示は未確認。

## Android 0.1.35: 接続先を kotoseto.com に切り替え（2026-10-19。配布設定はPRで反映、実機確認待ち）

- アプリの既定の接続先とウィジェットの送信先を `https://kotoseto.com` に変更した（PR #10）。更新APKの取得先は、旧アプリが受け付けるホストが固定のため `taskroom.crelo1119.workers.dev` のまま。更新後は新しいアドレスで再ログインが必要。
- Android `0.1.35` / versionCode `36` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。Gradleのユニットテストを含むビルドは成功。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.34と同一（SHA-256 `e74f6219…375d`）、権限とSDK設定が0.1.34と同一、署名はv2であることを確認した。JSバンドルとウィジェットのネイティブコードに `https://kotoseto.com` が含まれ、更新ファイルの取得先として `workers.dev` が含まれる。110,421,401バイト、SHA-256 `475d9db5cd697058242ca3c559781f173c0ee285b995ee6a84c1d7b99baa7c81`。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.35-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行い、公開後の取得確認結果は続けて記録する。実機でのインストール・Googleログイン・ウィジェットは未確認。
- 全員が0.1.35へ更新したら、Google Cloud Consoleから旧URL（`taskroom.crelo1119.workers.dev`）の承認済みJavaScript生成元とリダイレクトURIを削除する。

## Android 0.1.34: ビュー4件表示・自動同期・説明ありマーク（2026-10-18。配布設定はPRで反映、実機確認待ち）

- スマホTOPの同期表示を削除し、WebSocketによる自動同期、ビュー（一覧・ボード列・タイムライン）の4件表示、カードビューの廃止、説明ありマークを含む（PR #6、`241a104`）。
- Android `0.1.34` / versionCode `35` を `eas build --local`（EASの認証情報で署名、JDK 17・Android SDK 36）で作成した。Gradleのユニットテストを含むビルドは成功。パッケージ名・versionName・versionCode、署名証明書が配布中の0.1.33と同一（SHA-256 `e74f6219…375d`）、権限とSDK設定が0.1.33と同一、署名はv2（0.1.33はv2・v3）であることを確認した。JSバンドルに自動同期・「さらに表示」・「説明あり」の文言が含まれる。110,420,373バイト、SHA-256 `f23c95ff8b252760cb10db340e90547ee33923882b0cf0069d61da00d54cf048`。
- EASクラウドビルドは今月の無料枠を使い切っていたため使っていない（11/1にリセット）。署名鍵はEASが一時領域で扱い、ビルド後に削除された。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.34-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えはこのPRのマージ後の本番公開で行い、公開後の取得確認結果は続けて記録する。実機でのインストール・操作・自動同期の動作は未確認（エミュレータでの起動確認は、エミュレータ自体が異常終了したため行っていない）。

## Android 0.1.33: 閲覧のみから戻らない問題の修正（2026-10-18。配布設定はPRで反映、実機確認待ち）

- スマホのホームが「閲覧のみ」のまま戻らない問題を修正した（PR #3、`e2e4df9`）。更新取得に30秒から90秒のタイムアウトを付け、連続2回失敗したときだけ閲覧のみにし、失敗中は5秒から30秒の指数バックオフで自動再試行する。原因はコードからの推定で、端末での再現は未確認。
- Android `0.1.33` / versionCode `34` をExpoのネイティブ生成とローカルGradleのリリースビルドで作成した。ユニットテスト11件、既存の本番証明書による署名と暗号検証（v2・v3）、16KiB整列、CRC、権限の一致、4つのウィジェット受信クラス、修正の文言の同梱を確認した。110,568,348バイト、SHA-256 `37697fbba89615bb133e63be5a4a1bbf84698535dfdc28a4d3a1c0f56bb65be5`。バンドル・ソースマップ・ビルド記録・現在のソースの一致も確認した。
- 署名鍵とパスワードはEASの認証情報から権限700の一時ディレクトリにだけ取り出し、署名後に削除した。ログやGitには残していない。
- 専用アカウントの非公開R2 `taskroom-files` の `app-releases/android/kotoseto-0.1.33-<sha256>.apk` へ登録し、取得し直したファイルのSHA-256が一致することを確認した。`ANDROID_RELEASE` の切り替えは[本番公開フロー](https://github.com/tachi-hideki-crelo/kotoseto/actions/runs/39112851335)で行い、成功した。公開先で更新情報（v3は0.1.33 / 34、旧クライアント向けは空）、HEAD 200・長さ110,568,348、先頭と末尾1KiBの範囲取得206とローカルの署名済みAPKとの一致、範囲外416、別の版・ハッシュの404、ヘルス200を確認した。APK全体の再取得とSHA-256の照合は公開先では行っていない（R2に登録した時点で取得し直して一致を確認済み）。実機でのインストール・操作は未確認。記録は `output/android-0.1.33/2026-10-18/`。

## ともだちリストと招待メール（2026-10-15）

- PCの「設定」、スマホの「設定」と「マイページ」に「ともだちリスト」を追加した。リストは本人だけが閲覧・変更でき、PCとスマホで共有する。本人の招待履歴と共有プロジェクトのメンバーから追加し、次の招待時に選択できる。招待作成後・参加後には本人の確認を取り、断った場合は追加しない。ともだち保存だけでプロジェクトの参加権限を付与しない。
- 既存のResend接続から7日間有効の招待リンクを送信する。未登録の宛先もメールアドレスだけで保存でき、招待への参加後に名前・アイコンへ関連付ける。届いた招待はアプリ内からも参加できる。送信失敗は画面に表示し、リンクと同じ送信要求で再試行する。メールの共有上限と宛先・送信者別の制限、重複送信の防止を適用した。実際の宛先への招待メール送信は未実施。
- 独立したCodex Reviewで見つかった、成功後の操作IDの再利用、招待候補の選び方、開いたままの個人リストの更新、署名鍵を変更した後の招待IDによる参加を修正し、回帰テストを追加した。再レビューで見つかった送信再試行のトークン変更、参加とともだち保存の競合、無効な招待の作り直し、追加読み込みと背景更新の競合、招待先の選択リストの更新と削除済み選択の解除も修正・検証した。成功済みのともだち追加の操作IDを再利用せず、選択した相手が未読み込みのページへ移動した場合は本人のリストをIDで確認し、選択を維持する。本人以外のリストや未知のIDは取得できないことを検証した。メンバー行の追加済み表示も本人の現在の保存状態に追従し、別端末から削除後の再追加を確認した。PCとスマホでは操作後に現在の保存状態を取得し、定期更新を待たずに削除・再追加できる。スマホでは画面を離れた後の応答から旧アカウントの更新処理を開始しないことを確認した。更新失敗時は画面に知らせ、保存済みの操作を繰り返さずに読み込みを再試行する。複数ページの読み込み失敗時は失敗した処理を再試行し、古い一覧へ追加読み込みしない。50件を超えて未読み込みのページにある相手も、サーバーの保存済み情報を使って追加済みと表示し、削除後に更新する。古い招待とタスクを保持する追加SQLを用意し、2つのマイグレーション経路で保持・制約を検証した。
- Lint、Web/Expo型検査、公開設定検査、475件の単体・APIテスト、PC 31件のE2E、ネイティブ実装を使う21件のUI検証、Web/Worker本番ビルド、Android/iOSの書き出しが成功した。ネイティブUI検証はOS境界に検証用アダプターを使用し、専用の一時ローカルAPI・DBへ接続した。検証記録は `output/friends-invitations/2026-10-15/`。実機での操作は未確認。
- 専用D1の7日間の復元ウィンドウを確認し、移行前のブックマークを記録した。2026-10-15 07:08:22.364 JSTに本番Workerの `backup_completed` を確認し、非公開R2の `daily/2026-10-14.sql`（92.98KB、07:08:21 JST更新）を確認した。一時設定 `BACKUP_RECOVERY_AT` は成功後に削除してデプロイした。実復元は実施していない。

- Android 0.1.24 / versionCode 25をローカルで作成し、既存の証明書による暗号署名、CRC、16KiB整列、権限・4つのウィジェット受信クラス、Android 11件のテストを確認した。110,515,100バイト、SHA-256 `9a9eb977940a5691fcb873e9b1bcff88cef3f2d5c602da05e0da3d72a5cff0a7`。APK・同一ビルドのソースマップ・記録の対応と、ともだち機能を含む11ファイルの現在のソースとの一致を確認した。更新情報の公開設定はこの署名検証済みAPKを対象にする。実機インストールは未確認。

- 専用D1へ検証済み `0015_friends_invitations.sql` と適用履歴を登録した。新しいともだちテーブルと5索引を確認し、既存のプロジェクト2件・タスク1件・チャット4件・個人メモ2件・招待2件の件数を維持した。旧招待2件のホスト対応と外部キー違反ゼロを確認した。

## 更新情報の確認エラーと定期タスク管理の戻り方（2026-10-14）

- 公開済み0.1.22の実APKとソースマップに、変更前の `/downloads/android/` を検証する共有コードが残っていることを確認した。画面の更新は反映されているが、専用APKの更新情報が拒否される原因だった。Gradleがアプリ外の共有パッケージ変更でもバンドルを作り直すよう、Expoの生成設定へ入力ファイルを追加した。共有コードの一時変更・復元で実際の再ビルドを確認した。
- 検証済みの専用配布に対応する更新取得をv3にし、非対応のv1/v2へ直接配布の情報を返さないようにした。再試行中の表示を追加し、最新版ではエラーが出ないこと、再試行の成功でエラーが消えること、新版の案内と不正な配布情報の拒否を実React Native実装の画面テストで確認した。0.1.23への更新は手動の上書きインストールが必要。
- PCの「設定」から「定期タスクの管理」を開いたときに「設定に戻る」を追加した。戻った設定一覧から別の項目を開けること、既存のプロフィールとログアウトの操作をE2Eで確認した。
- Android 0.1.23 / versionCode 24をローカルでビルド・署名し、既存の証明書、署名の暗号検証、16KiB整列、CRC、権限・ウィジェットの構成を確認した。110,478,236バイト、SHA-256 `51d2616cc78627b2284234c106a9f7064b734699cd27b5f7fc9933bb9024354d`。同じバンドル作成で記録したSHA-256でAPKとソースマップを結び付け、APKの更新処理・URL検証と現在のソースの一致を確認した。別ビルドの組み合わせを拒否する回帰テストを追加し、旧APKも拒否されることを確認した。
- 専用アカウントの非公開R2に署名検証済みAPKを登録した。公開設定の配布対象は0.1.23の1件とし、バケットの公開権限やDB・Secretは変更していない。Lint・型検査・444件の単体/APIテスト・PC 4件とスマホ画面4件・Android 11件のテスト・Web/Workerビルド・Android/iOS書き出しが成功した。実機でのインストール・操作は未確認。記録は `output/update-settings-fix/2026-10-14/`。

## 設定とプロフィールの整理（2026-10-14）

- PCの同期・通知アイコンの横に歯車を追加した。左下の「設定とアカウント」を「設定」に変更し、設定をアイコン・項目名・説明の一覧にした。表示テーマ、完了タスクの表示、定期タスクの管理を別々に開く。プロフィールは左下とタイトル横の自分のアイコン、設定内のプロフィール項目から開ける。名前・アイコン変更とログアウトをまとめ、Googleの名前・アイコンに戻すボタンを削除した。
- スマホの右上を歯車に変更し、下部ナビの最後を自分のアイコンと「マイページ」に変更した。マイページに名前・アイコン変更、ウィジェット設定、過去のタスク、ログアウトを配置した。プッシュ通知を設定へ移し、端末設定の読み込み失敗や通知許可の失敗を表示して再試行できる。ログアウトの途中で個人データが消えても、失敗理由と再試行を表示する。プロフィールの共有とPC・スマホの表示設定分離を維持し、DB変更や権限追加はない。
- Biome、Web/Expo型検査、公開設定検査、441件の単体・APIテスト、135件のWeb E2E、実際のネイティブReact画面と一時APIを使う9件のUIテスト、Web/Worker本番ビルド、Android/iOSのExpo書き出しが成功した。ネイティブUI検証の通知・画像選択・ナビゲーションのOS境界は検証用アダプターを使用した。検証記録は `output/settings-profile/2026-10-13/`。
- Expoの無料配布枠が上限に達したため、既存Workerと非公開R2を使うAPK配布へ切り替えた。公開対象を設定済みAPKの版番号・SHA-256に一致する1件へ制限し、HEAD・途中再開・不正パス拒否・R2障害を検証した。Androidの許可先は既存Expo配布先とコトセト専用WorkerのAPKパスだけとし、署名・パッケージ・版・ハッシュの検証を維持する。旧APKが未対応のURLを受け取らないよう、直接配布の更新情報は対応するv2クライアントにだけ返す。初回の0.1.22は手動インストールが必要となる。公開更新情報は0.1.22 / versionCode 23へ切り替え済み。
- [本番公開フロー](https://github.com/tachi-hideki-crelo/kotoseto/actions/runs/38469601883)が成功し、本番のJavaScript・CSSが検証済みビルドと一致することを確認した。既存のPWA画面には更新案内が出ており、保存した内容を確認して再読み込みすると新しいUIへ切り替わる。
- Android `0.1.22` / versionCode `23` はExpoのネイティブ生成とローカルGradleのリリースビルドで作成した。11件のAndroidテスト、既存の署名証明書との一致、署名の暗号検証、16KiB整列、CRC、権限・4つのウィジェット受信クラス、最新版の画面と更新URLの検証処理を確認した。110,478,145バイト、SHA-256 `f7b01da10bd9ae51ea1c3850de1431c3c08dbf0592b2d63c23b8299b8c583701`。非公開R2への登録と[APK配布の本番公開](https://github.com/tachi-hideki-crelo/kotoseto/actions/runs/38480659858)が完了し、[更新APK](https://taskroom.crelo1119.workers.dev/api/native/apk/0.1.22/f7b01da10bd9ae51ea1c3850de1431c3c08dbf0592b2d63c23b8299b8c583701.apk)を実際に全件取得して、ローカルの署名検証済みAPKとのサイズ・SHA-256一致を確認した。公開先でHEAD 200、Range 206、不正範囲416、別の版・ハッシュ・クエリの404、旧クライアント向けの安全な互換応答、既存のGoogle・メール認証設定を確認した。配布設定変更後のLint・型検査・441件のテスト・Web/Workerビルド・Android/iOS書き出しも成功した。実機でのインストール・操作は未確認。

## 日別一覧の完了非表示と個人用の完了通知（2026-10-13）

- PC・スマホのカレンダーの日別一覧へ完了タスクの表示設定を反映した。件数集計・50件ごとのページ分割より前に非表示対象を除外し、7日・1か月・3か月の経過、日本時間、月末・ミリ秒の境界を検証した。履歴や完了タスクの概要からは引き続き確認できる。
- プロジェクトの設定とタスク詳細へ「タスクの完了を通知する」を追加した。初期値はOFF。通知はアカウントごとにPC・スマホ間で共有し、参加メンバーも自分の設定を変更できる。新しいタスクと個別設定がない既存タスクはプロジェクト設定へ連動し、タスクの個別変更を維持する。
- 完了操作と通知を同じDBトランザクションへ保存し、完了した本人を除く、通知をONにしている現在の参加者へ通知する。詳細・ボード・概要・ウィジェットも共通の完了処理を使う。再送・競合・通知保存失敗時の巻き戻しを検証した。アプリ内の通知からタスク詳細へ移動でき、既存のプッシュ配信にも対応する。
- 専用D1に `0013_completion_notifications.sql` の2表・2索引を追加し、移行履歴を記録した。適用前に非公開R2へSQLを退避し、`daily/2026-10-12.sql`（86.12 KB、2026-10-13 05:08:07 JST）の保存、一時設定の削除、復元地点を確認した。タスク1件・チャット4件・個人メモ2件・参加関係2件を維持し、外部キーの整合性を確認した。実復元は行っていない。
- Android `0.1.20` / versionCode `21` はExpo公式のrepack機能で作成した。SDK・依存・設定・ネイティブコードのfingerprintが版番号以外で一致し、既存0.1.19のネイティブファイル101件・権限・コンポーネントを保持した。署名の暗号検証、16KiB整列、CRC、最新版の画面処理を確認し、既存Expo配布先へ登録した。111,203,247バイト、SHA-256 `76bec2b24872a30e02074d63382fd496ea1de86e888e6ae141a608bf356906e5`。実機でのインストール・操作は未確認。
- 検証はLint・Web/スマホの型チェック・396件の単体/APIテスト・Web全132件・実React Native画面とローカルAPIによるスマホ4件・Web/Workerビルド・Android/iOS書き出し。記録は `output/completion-notifications/2026-10-13/`。

## 概要カードの状態別集計と保存期間の案内（2026-10-12）

- PC・Expoアプリの「チームの進捗」を表示項目から外し、「未着手」「進行中」を追加した。既存の進捗カードは同じ位置で2枚へ置き換え、個別の表示順と非表示設定を維持する。「すべてのタスク」「完了したタスク」の設定説明と詳細一覧に「完了したタスクの保存期間は1年間です」を表示する。PCの標準5枚は広い画面で1行、狭い画面では2列にする。
- 新しい2項目は期限の有無に関係なくステータスで集計し、アクセス可能なプロジェクト全体・自分の担当・プロジェクト別に件数を返す。概要の詳細一覧は50件ずつ読み込み、一覧からの完了操作と再集計を維持する。2,000件を超える保存データ・未割り当て・他プロジェクトの権限境界を検証した。
- PC/Webとスマホの保存先は分離したままにする。新版は概要カードの読み書きに `summaryCardsVersion: 2` を指定する。旧版への応答は旧カードIDへ変換してクラッシュを防ぎ、旧版のテーマやビューの保存で新版の状態別カードや順番を消さない。旧オフラインキャッシュも読み込み時に移行する。DBのマイグレーションは不要。
- Android `0.1.19` / versionCode `20` の[更新APK](https://expo.dev/artifacts/eas/ZlzvxqalFc9q0EH-eqL8mI_tWvMw5uA8bjgfOdcyVGM.apk)を既存Expoプロジェクトへ登録した。旧版と同じ署名・権限・パッケージ、CRC、画面文言の同梱を検証し、実際の更新処理で配布ファイルを取得して照合した。110,383,937バイト、SHA-256 `d1e466622f0483f159481ec97dc7abfbfa11a1f9accae4f8563cd2f8b4a19d54`。実機でのインストール・操作は未確認。

## 定期設定とプロジェクトの削除・退出・追放（2026-10-12）

- PCとExpoアプリの定期タスク管理に「設定を削除」を追加した。繰り返し設定だけを削除し、作成済みのタスクは日時・内容・バージョンを保って残す。自動追加と削除が重なっても削除後の回を作らず、確認・取消・通信失敗・同じ操作の再送に対応する。
- プロジェクトの作成者をホストとして保存し、作成者だけがプロジェクト削除とメンバー追放を行える。ワークスペース所有者という理由だけでは他の作成者のプロジェクトを削除できない。招待メンバーにも設定画面を開き、読み取りと自分の退出を用意した。ホスト自身の退出・追放は拒否する。
- 退出・追放は参加権限、旧招待と通知を取り消し、担当タスクを未割り当てにする。そのメンバーが作成した定期タスクを停止する。プロジェクトの削除は共有タスク・チャット・定期設定・添付のメタデータなどを同じDBトランザクションで削除し、個人メモと他のプロジェクトを維持する。画面とURLをホームに戻し、他端末にも参加権限変更を通知する。
- 添付本体の削除キーをDBへ保存し、5分ごとの処理が古い順に最大20件ずつ削除する。R2・DBの失敗後は再実行でき、削除中の遅延アップロードも回収する。アップロードのDB保存だけが完了し応答が失われた場合、保存済み添付を誤削除しない。
- 本番D1のTime Travelで7日間の復元ウィンドウを確認し、適用前のブックマーク `0000031c-00001813-00005102-3abd47a5e53d3830ecb574c43a509268` を記録した。専用アカウントのDBへ検証済み `0012_project_lifecycle.sql` を管理画面から適用し、既存プロジェクト2件・タスク1件・チャット4件・定期設定1件・個人メモ2件を維持した。ホスト2件の対応、削除待ち表・索引・適用履歴と外部キー違反ゼロを確認した。SQLコピーの新規取得と実復元は実施していない。
- Biome、Web/Expo型検査、公開設定検査、376件の単体・APIテスト、126件のWeb E2E、実際のネイティブ画面と一時APIを使う5件のUIテスト、10件のAndroid単体テスト、Web/Worker本番ビルド、Android/iOSのExpo書き出し、CNGとローカルGradleでのAndroidビルドが成功した。専用の差分レビュー機能が提供されていないため、全変更範囲を別工程として2回レビューし、通信失敗時の添付保護を修正した。最終レビューに未解消の重大・本番影響・セキュリティの指摘はない。公開対象は既存mainのActionsフローと専用Workerだけとし、適用・配布・公開後の検証結果は `output/project-lifecycle/2026-10-12/` に記録する。
- Android `0.1.18` / versionCode `19` の署名済み[更新APK](https://expo.dev/artifacts/eas/bGobHG7KGCF0dMKOvn7yzgxQDHFaXM1jcXF4MbCC0DU.apk)を既存Expoプロジェクトへ登録し、FINISHEDを確認した。110,383,937バイト、SHA-256 `dfeaaf39c47774abc92c7ffcd843a25430b52908d510535b9520d015c0437910`。旧版と同じ署名、CRC、版・パッケージ・権限・ウィジェット・画面の同梱を確認し、実際のネイティブ更新処理で公開配布先から取得して照合した。Android/iOS実機での操作と更新インストールは未確認。

## 定期タスクの登録時の一括追加（2026-10-12）

- 初回だけ作成し、追加日を過ぎた次の回を5分ごとの処理へ任せていた挙動を修正した。登録時点の日本時間で追加日が到来している次回以降も、初回と同じトランザクションで作成する。10月12日に初回期限14日・2日ごと・7日前の追加を設定すると14日・16日・18日の3件をその場で作成し、20日分の追加は13日からとなる。日・週・月・年すべてに適用する。
- 作成した回の次へ設定の進行位置を進め、再送や同時登録、後続の自動追加で重複させない。失敗時は初回・追加分・通知・設定・操作履歴をまとめて取り消す。最大366回の追加候補をJSONで束ねた2つのSQL文にし、DBのクエリ数・パラメータ数の制限内に収める。元の月末・うるう年の基準日、開始と期限の期間、未着手での追加を保つ。
- PCとスマホが使う共通APIの修正で、スマホは定期タスクに対応した既存0.1.17 APKへサーバー側から適用する。DBの保存形式とネイティブ画面は変更していない。Android実機での登録確認は未実施。
- 修正前に提示例のAPI回帰テストで1件しか作られないことを再現し、修正後は3件と次回の追加日を確認した。Biome、Web/Expo型検査、公開設定検査、359件の単体・APIテスト、新しい一時DBでの120件のWeb E2E、Web/Worker本番ビルド、Android/iOSのExpo書き出しが成功した。全変更範囲を2回の別工程として差分レビューし、未解消の重大・本番影響・セキュリティの指摘はない。検証記録は `output/recurring-catchup/2026-10-12/`。

## 定期タスク（2026-10-12）

- PC・Expoアプリのタスク作成に、日・週・月の間隔または1年ごとと、期限の0〜365日前に追加する設定を追加した。初回はすぐ作成し、2回目以降を未着手で自動追加する。月末やうるう年でも元の期限を基準に計算し、期限の時刻と開始から終了までの期間を保つ。設定とアカウントから停止・再開でき、設定はプロジェクトの参加者に共有される。各回の編集はその回だけに反映する。
- 新しい5分ごとのCronで最大10設定を処理する。設定の進行位置・タスク・通知をD1 batchで保存し、同時実行と再配信でも同じ回を二重作成しない。作成者の参加権限を毎回確認し、担当者が退会した場合は未割り当てにする。初回の添付・チャットや個人メモとの関連を次回へ複製しない。
- ユーザーの明示承認後、専用Workerの既存 `BACKUP_RECOVERY_AT` で更新前のSQLコピーを1回実行した。非公開R2の `daily/2026-10-12.sql` の77.58 KB・13:16:16 JSTという保存メタデータを確認した。SQL本文の取得は行っておらず、実復元を確認した結果ではない。専用D1へ `0011_recurring_tasks.sql` を管理画面から適用し、追加テーブル・2列・3索引・適用履歴、既存1件が繰り返し未設定のまま維持されたことを確認した。
- Biome、Web/Expoの型検査、公開設定検査、344件の単体・APIテスト、119件のWeb E2E、実際のスマホ画面と一時APIを使う4件のUIテスト、10件のAndroid単体テスト、Web/Worker本番ビルド、Android/iOSのExpo書き出し、CNGとローカルGradleでのAndroidビルドが成功した。全変更範囲を2回レビューし、未解消の重大・本番影響・セキュリティの指摘はない。専用の差分レビュー機能が提供されていなかったため、別工程として同等の観点でレビューした。
- Android `0.1.17` / versionCode `18` の署名済み[更新APK](https://expo.dev/artifacts/eas/kz4EjWFo5OTVqCYSJyjl-dWfBvKnySMW9WCvAlFXXVc.apk)を既存Expoプロジェクトへ登録し、FINISHEDと正しいプロジェクトIDを確認した。110,371,649バイト、SHA-256は `d09a9c87172673b1c6b2ae18545234769e8fc98216c2c0d7c6095e4445b74be0`。旧版と同じ署名、APKのCRC・パッケージ・版・権限・ウィジェット・新しい画面の同梱を確認し、実際のネイティブ更新処理で配布先から取得してSHA-256を照合した。実機での操作・更新インストールは未確認。検証記録は `output/recurring-tasks/2026-10-12/`。

## 日付選択とTOPカードの並び替え（2026-10-11）

- PCの期限設定を幅560px・日付54px以上の月間カレンダーに変更した。スマホのWeb・Expoアプリでも数字入力を使わず、月の移動・今日の選択・解除ができるカレンダーを表示する。320px幅と日本時間の日時設定、選択後の保存・再表示、年をまたぐ月の移動を確認した。
- TOPの概要カードを全体のドラッグで並び替え、個人の配置設定へ順番を保存する。保存失敗時は元の順番と再試行の案内へ戻る。Enterで詳細を開き、スペースと矢印でも並び替えできる。表示項目の設定や再読み込み後も順番を保持する。
- GitHubへ未コミットだったWebの配色・チャット・未読件数・完了履歴・カード詳細・モーダルと、スマホの配色・ウィジェット・更新案内を含む変更全体を公開対象として確認した。認証・参加権限・期限・履歴とページング・共有データの更新・オフライン・通信失敗をレビューし、旧Androidの署名取得、詳細を開くキー操作、編集競合後の再取得が終わる前に古い値を適用できる問題、履歴とウィジェットの日別ページングで時差付きカーソルがずれる問題を修正した。
- 完了履歴の索引を追加する `0004_completed_history.sql` と、投稿の到着順・個人の既読状態を追加する `0005_chat_unread.sql` を公開前のDB変更に含む。GitHubの公開用トークンはWorkers Scripts Writeのみのため、D1への自動適用で7403となり公開前に停止した。既存の管理画面で事前適用・検証する運用を維持し、その後にGitHub Actionsの検証・Worker公開を進める。既存のマイグレーションを書き換えず、専用Cloudflareアカウントと既存D1/Workerを使う。
- Lint、Web/Expo型検査、179件の単体・APIテスト、59件のChrome E2E、Webの本番ビルド、Worker dry-run、Android/iOSのExpo書き出し、Android XML25ファイルと公開設定の検査が成功した。既存の500kB超のJS警告は継続する。Android/iOS実機での表示・更新インストールは未確認。
- Android `0.1.5` / versionCode `6` の[EASビルド](https://expo.dev/accounts/kotoseto/projects/kotoseto/builds/b2a196b3-0165-46c2-b11c-8a9c797b58b0)でJUnit5件と `assembleRelease` が成功した。[更新APK](https://expo.dev/artifacts/eas/-PQgqGZcLrqeYFL4d5gzwcBUG74ZmbpQHisELykmdN8.apk)は110,050,570バイト。署名証明書が前回と一致し、ZIPのCRC、8種類の2×2定義、不透明背景、非公開FileProvider、日付カレンダーと既存ウィジェット操作・配色の同梱を確認した。環境ファイル・署名鍵・既存APKをソース送信とGitの対象から除外した。検証記録は `output/date-and-summary/2026-10-11/`。
- push前に未コミット分の差分全体を4回レビューし、修正後の最終レビューに未解消の重大・本番影響・セキュリティの指摘はない。秘密情報・デバッグコード・生成物の混入と差分の形式を検査した。
- 初回pushのコミット `4247583` はGitHub Actionsの検証・ビルド・179件のテストが成功した。D1の権限不足で公開前に停止したため、管理画面から `0004`・`0005` を適用した。索引2つ、テーブル2つ、トリガー1つと投稿3件の採番を確認し、既存のタスク2件・投稿3件を維持した。両ファイル名を `d1_migrations` に記録した。Worker公開用トークンの権限は維持し、公開手順と記録の追補を1回レビューした。

以下は各変更時点の検証・公開状況の記録。

## ブラウザの確認を非表示にした後のタスク削除（2026-10-11）

- Webのタスク削除で `window.confirm` を使うと、ブラウザの「今後表示しない」で確認を抑制した後、削除が毎回キャンセル扱いになっていた。既存の共通モーダルを使ったアプリ内の確認へ変更し、タスク名と共有データから削除する旨を表示する。
- 削除ボタンで確認を開く時点では書き込まない。「タスクを削除する」を選んだ時だけ既存の認可・バージョン確認付きAPIへ送信する。キャンセル・Escape・閉じる・枠外タップでは入力とタスクを保持し、削除ボタンへキーボードのフォーカスを戻す。削除中・添付中・オフラインでの実行を防ぎ、再試行に同じ操作IDを使う。失敗は詳細へ表示し、競合後は最新データを取得してから明示的に入力を読み直せる。
- 回帰E2Eを7件追加した。初回で見つかったフォーカスの復帰と、削除競合後に古い詳細を再適用する問題を修正し、同じ7件の再実行と全体96件のChrome E2Eが成功した。全体268件の単体・APIテスト、Lint、Web/Expo型検査、公開前チェック、Web本番ビルド、Worker dry-run、Android/iOSのExpo書き出しも成功した。PCと360pxのタッチ画面、長いタスク名、確認の抑制、失敗・競合・連打・オフラインを確認した。
- 差分全体を2回レビューし、最終結果に未解消の重大・本番影響・セキュリティの指摘はない。専用の差分Review機能は利用できないため、同等観点の独立した差分レビューを行った。API・DB・ネイティブアプリのコード変更と依存追加はない。本番タスクを削除する検証は行わず、一時D1/R2だけで検証した。既存の500kB超のWeb JS警告は継続する。検証記録は `output/task-delete-confirm/2026-10-11/`。

## スマホのプロジェクト選択の修正（2026-10-11）

- 初期画面の「タスクビュー」でプロジェクト選択欄が非表示になる条件を修正した。「すべて」と参加中のプロジェクトを直接切り替え、選択状態を色と読み上げ属性で表示する。一覧・カレンダー・カード・過去のタスクでも選択欄を維持し、チャットは従来の未読件数付き選択画面を使う。タスクビューからもプロジェクトの作成・設定へ進める。
- 選択時はウィジェットの絞り込み・月の集計結果を解除して、そのプロジェクトのタスクを表示する。保存済みプロジェクトのオフライン閲覧を維持し、オフラインでの作成と添付アップロード中の切り替えは無効にする。APIの参加権限・保存先・PCとスマホの表示設定分離は変更していない。DBマイグレーションと依存追加はない。
- ネイティブのホスト描画を置換したReactコンポーネント回帰テスト11件を追加した。初期画面・各表示モード、選択と全件への復帰、対象タスクの絞り込み、作成ボタン、プロジェクト0件、オフライン、添付中を確認した。全体268件の単体・APIテスト、Lint、Web/Expo型検査、Web本番ビルド、Worker dry-run、Android/iOSのExpo書き出しが成功した。制限環境でAPIテストの初期化が停止したため、同じテストを一時DBとローカル通信が可能な環境で再実行し全件成功した。テストの削除・skip・弱体化はしていない。今回Web画面とAPI処理に変更はなく、既存Web E2Eは再実行していない。実機での表示・更新インストールは未確認。
- Android `0.1.13` / versionCode `14` の[EASビルド](https://expo.dev/accounts/kotoseto/projects/kotoseto/builds/53a4a036-17a3-4fdb-bdb5-86616a35771f)が成功した。[更新APK](https://expo.dev/artifacts/eas/8He3DjDnvVXzuXnseMbcTS4g98sL8rE8M7ru5qB5pc0.apk)は110,158,906バイト。既存署名との一致、ZIPのCRC、選択欄・「すべて」・作成ボタンの同梱と4つのウィジェット受信クラスを確認した。ソース送信に環境ファイル・署名鍵・既存APKを含めていない。push前の全差分レビューを2回行い、最終レビューに重大・本番影響・セキュリティの未解消指摘はない。検証記録は `output/project-selection/2026-10-11/`。

## スマホの表示設定・プロジェクト・期間カレンダー（2026-10-11）

- スマホの「設定とアカウント」から表示テーマ、完了タスクの表示、概要カードの表示と順番を設定できる。概要カードは上下ボタンで移動し、タップで対象タスクを確認する。左上の名称はアプリアイコンへ変更した。
- スマホでプロジェクトを作成し、既存の管理権限に従って名前・説明・色・絵文字を変更できる。保存後の取得に失敗しても、再試行でプロジェクトを重複作成しない。
- 保存したカレンダービューとメインカレンダーで、開始〜終了のタスクを週ごとの連続したバーとして表示する。日付の両端、日本時間、週・月をまたぐ期間、重なるタスクを検証した。日付からその日の一覧とタスク追加、バーから詳細を開く。
- ビューの並び・種類・条件、概要カードの表示と順番、テーマ、完了タスクの表示を本人・スペース別の `mobile_page_layouts` に保存する。PC/Webの `page_layouts` と保存先・更新バージョンを分離し、古いWebクライアントにも対応する。タスク・チャット・本人のメモは共通データを維持し、完了タスクの非表示で削除しない。旧版キャッシュに含まれるPCの配置は読み込まず、初回更新はオンラインで行う。
- 本番D1の復元地点と適用前の件数を記録し、管理画面から `0010_mobile_page_layouts.sql` の表・初期コピーを適用した。既存のタスク3件・チャット4件・個人メモ2件・Web表示設定2件を維持し、スマホ表示設定2件のコピー一致と外部キー2つを確認した。適用済みファイル名を `d1_migrations` に記録した。認証・公開用トークンの権限は変更していない。
- Lint、Web/Expo型検査、257件の単体・APIテスト、89件のChrome E2E、Web本番ビルド、Worker dry-run、Android/iOSのExpo書き出しが成功した。プラットフォーム間の分離、認証・認可、共有データの維持、更新競合・再試行、期間バー、表示設定の境界を確認した。依存は追加していない。既存の500kB超のWeb JS警告は継続する。
- Android `0.1.12` / versionCode `13` の[EASビルド](https://expo.dev/accounts/kotoseto/projects/kotoseto/builds/14738a54-ee23-4d6d-90f9-0cea3b45df6d)が成功した。[更新APK](https://expo.dev/artifacts/eas/CLewwi1gidKSntJTM4tM1QQ1jE6FoI9xAuhmZnSNMnE.apk)は110,157,730バイト。ZIPのCRC、既存署名との一致、今回の設定・プロジェクト・カレンダー画面と4つの既存ウィジェット受信クラスを確認した。環境ファイル・署名鍵・既存APKをソース送信とGitの対象から除外した。実機での更新インストールと表示は未確認。検証記録は `output/mobile-display/2026-10-11/`。
- push対象全体を3回レビューし、ログイン状態の失効時に戻れなくなる問題、画面を離れた後の保存応答で移動する問題を修正した。最終レビューに未解消の重大・本番影響・セキュリティの指摘はない。専用の差分Review機能は利用できないため、独立した同等観点のレビューを行った。

## 個人メモとボードのステータス表示（2026-10-11）

- Web・スマホに「メモ」タブを追加した。作成・編集・検索・削除と50件ずつの追加取得に対応し、所有者本人だけが読める。プロジェクト管理者からの取得・編集・変換も拒否する。端末の永続タスクキャッシュへ本文を追加しない。
- 保存済みメモからプロジェクトを選んでタスクを作成できる。共有されるのは作成したタスクだけで、元のメモは個人メモとして残る。タスク作成とメモのリンク更新を同じD1バッチで行い、通信再試行・同時変換・編集競合を検証した。TXT・Markdown・HTML・JSONの4形式で出力でき、HTMLをエスケープし、JSONに内部IDを含めない。
- ボードは表示設定と上部の絞り込みに含まれるステータスの列だけを表示する。空の選択列は維持し、隠れた列をキーボード移動の対象から除く。PCとスマホで共通の判定を使う。
- 本番D1のTime Travelで変更前の復元地点を記録し、管理画面から `0009_personal_notes.sql` の表・索引を適用した。外部キーと文字数・バージョン制約を確認し、適用済みファイル名を記録した。既存のタスク3件・チャット4件は維持した。公開用APIトークンの権限は変更していない。
- Lint、Web/Expo型検査、245件の単体・APIテスト、89件のChrome E2E、Web本番ビルド、Worker dry-run、Android/iOSのExpo書き出しが成功した。コミット `74ee836` の[GitHub Actions](https://github.com/tachi-hideki-crelo/kotoseto/actions/runs/38114472043)で検証と本番Workerの公開が成功した。
- Android `0.1.11` / versionCode `12` の[EASビルド](https://expo.dev/accounts/kotoseto/projects/kotoseto/builds/558d9619-5351-4cc3-8f98-381fc85b2d86)が成功した。[更新APK](https://expo.dev/artifacts/eas/mqmNWn3cryomZfD4NiUbwe9mvCVhp5Ios2JneHogtI4.apk)は110,135,146バイト。ZIPのCRC、既存署名との一致、個人メモの画面と出力処理、4つの既存ウィジェット受信クラスを確認した。実機での更新インストールと表示は未確認。既存の500kB超のJS警告は継続する。検証記録は `output/notes-board/2026-10-11/`。

## Androidウィジェットのサイズと月間カレンダー（2026-10-10。本番API反映・APK作成済み、実機確認待ち）

- タスク一覧を2×2、カレンダーを4×4とし、各表示枠の保存した種類に応じてAndroidの既定サイズと最小リサイズ寸法を切り替える。月曜始まりの月間表に、タスクのある日の丸印と今日の日付の強調を表示する。本文・件数・表示枠番号・絞り込み条件・更新時刻はホーム画面に表示しない。背景は不透明な薄いラベンダーを維持する。
- 月間集計を7日分から月全体へ広げ、「今月」のカレンダーでは過去の日付に残る未完了タスクも対象とした。認証・参加プロジェクト・担当・優先度・未完了の絞り込みを保持する。APIの戻り値形式やDBを変更しない。
- Lint、Web/Expo型検査、14ファイル164件のテスト、Android/iOSのExpo書き出しとWorker dry-runが成功。追加のiOS月間表示テスト後も関連3ファイル16件が成功した。月初・月末、日本時間の月境界、閏年、4〜6週、不要な表示の除去、プロジェクト権限と条件を確認した。AndroidリソースXML24ファイルも検査した。変更範囲のレビューに未解消の重大な指摘はない。
- バージョンを0.1.2、Android versionCodeを3に更新した。EASアーカイブに環境ファイル・署名鍵・既存APKが含まれないことを検査した。ユーザーからソース送信とAPI反映の明示的な許可を受け、既存Expo/EAS「kotoseto/kotoseto」の[更新APKビルド](https://expo.dev/accounts/kotoseto/projects/kotoseto/builds/f41bd4a6-8c5c-4209-9ae3-2d16aede700c)が `FINISHED` になった。[APK](https://expo.dev/artifacts/eas/AYY8m-eLaBKqUGYioSfR_4_np0SuLXChtKlTgrkL2u8.apk)をHTTP 200で取得し、前回との署名証明書の一致、ZIPのCRC、4受信クラス、4枠それぞれの2×2と4×4の定義、不透明な背景を同梱ファイルで確認した。約110MB、検証記録は `output/widget-calendar/2026-10-10/verification.json`。
- 専用Cloudflareアカウントの既存Worker `taskroom` に、ウィジェット取得関数の月初・月末の3箇所だけを反映した。新しい版 `225b6a87` がアクティブであることと、保存した条件・未完了の絞り込み・メンバーの取得制限を維持していることを確認した。既存Web資産、DB、他の未公開変更は反映していない。標準curlで本番ヘルス・公開設定のHTTP 200、`local:false`・`googleReady:true`、ウィジェット取得の未認証HTTP 401を確認した。実機での選択画面・リサイズ・配置後の表示と本番ログイン後のウィジェット取得は未確認。既存の小さいカレンダーは設定を保存し直して4×4以上へ広げるか再追加する。GitHubへのpushは行っていない。

## Androidウィジェットのプレビューと背景（2026-10-10。APK作成済み、実機確認待ち）

- Android 15以降のウィジェット選択画面へ表示枠ごとの設定済みプレビューを生成する。表示枠番号・項目名・プロジェクト名・期間・担当・優先度・タスクまたは日別件数で見分けられるようにした。アプリ内にも保存済みプレビューと「保存してホーム画面に追加」を追加した。ホーム画面の背景を不透明な薄いラベンダーとし、濃い文字を指定した。静的プレビューにも表示枠番号を付けた。
- プレビュー生成のOS制限時は古い内容を消して再試行する。保存内容の変更判定から更新時刻だけの変更を除き、生成回数を抑えた。ログアウト・アカウント切替・認証失効・24時間のキャッシュ期限後には生成プレビューも消去する。権限外のプロジェクト名とタスクをプレビューへ出さず、参加権限と共有設定は既存のサーバー側判定を使う。API・DBに変更はない。Glanceの実行時依存だったWorkManagerを、既存と同じ2.7.1でコンパイル時にも参照した。
- Lint 146ファイル（検証記録を含む）、Web/Expo型検査、公開設定の形式チェック、単体・統合テスト13ファイル155件、Android/iOS JavaScript書き出し、Worker dry-runとXML15ファイルの形式確認が成功した。追加の8件では設定ラベル・表示枠別の内容・空データ・日本時間・権限取消・他プロジェクトの除外・保存完了前の追加防止・未対応ホーム画面・無効な枠番号・ネイティブ処理の失敗を確認した。全体テストの初回はローカル通信制限により中断し、許可された環境では155件すべて成功した。最初のAndroidビルドでWorkManagerの参照不足を検出し、修正後にLint・Expo型検査・関連19件を再確認した。
- 修正後の[EAS Androidビルド](https://expo.dev/accounts/kotoseto/projects/kotoseto/builds/8a62aa7e-69f4-424c-914b-bb85579bc951)は `FINISHED`、`assembleRelease` が成功し、[更新APK](https://expo.dev/artifacts/eas/1q1CvBdzRcFQ_aH7aM1LCrjjYnhrqOsjxGeGQuw6HA8.apk)を取得できた。バージョン `0.1.1` / versionCode `2`、約110MB。取得したAPKで前回と署名証明書の一致、ZIPのCRC、4つの受信クラス、4枠のプレビューレイアウトとベクター画像、不透明な背景色と追加ボタンの同梱を確認した。検証記録は `output/widget-ui/2026-10-10/verification.json`。変更範囲のレビューで未解消の重大な指摘はない。Android/iOS実機での選択画面・配置後の表示・追加確認ダイアログ・ログアウト後のOS側更新は未確認。GitHubへのpushとWeb本番公開は行っていない。

## 設定モーダルの枠外タップ（2026-10-10。ローカル確認済み、未公開）

- 「設定とアカウント」にカード詳細と同じ枠外クリック・タップで閉じる動作を適用した。枠内の操作や両方向のドラッグでは閉じず、閉じるボタンとEscapeも使用できる。設定の自動保存はモーダルを閉じても続く。共通モーダルの既存オプションを使い、タスク編集など他の入力画面の動作は維持した。API・認可・DBへの変更や依存追加はない。
- Lint 142ファイル、Web/Expo型検査、公開設定の形式チェック、単体・統合テスト11ファイル147件、関連Chrome E2E 13件、Web本番ビルドとWorker dry-runが成功した。追加の回帰E2E 2件でPCの枠内操作・両方向のドラッグ・背景ボタンへのクリックが遷移しないこと・保存中の閉じる操作・再表示と再読み込み後の保存済み設定・Escapeと閉じるボタン、390pxのタッチ端末での内外タップを確認した。既存の保存失敗・オフライン・他メンバーの設定・カード詳細も関連テストで確認した。変更範囲のレビューに未解消の重大な指摘はない。
- 実画面は `output/completed-task-visibility/2026-10-10/backdrop-*.png`、確認用プレビューは `http://127.0.0.1:8798/?project=project-web`。今回専用の一時D1/R2で検証し、既存のプレビューのデータは維持した。既存の500kB超のJS警告は継続し、GitHubへのpush・本番公開は行っていない。

## カード詳細モーダルの枠外タップ（2026-10-10。ローカル確認済み、未公開）

- TOPカードの詳細モーダルを枠外のクリック・タップでも閉じられるようにした。枠外で押して枠外で離した場合に閉じ、枠内のクリック、枠内から枠外へドラッグ、枠外から枠内へのドラッグでは閉じない。閉じるボタンとEscapeキーの操作も維持する。共通モーダルに既定値falseのオプションを加え、カード詳細だけで有効にした。個別タスクの編集で入力中の値が枠外クリックで失われないことを確認した。
- Lint 142ファイル、Web/Expo型検査、公開設定の形式チェック、単体・統合テスト11ファイル147件、Chrome E2E 51件、Web本番ビルドとWorker dry-runが成功した。追加の回帰E2E 2件はPCで6種類のカード・枠内クリック・両方向のドラッグ・背景のホームボタンを押しても遷移しないこと・編集入力の保持・キーボード操作と、390pxのタッチ端末で内側と外側のタップを確認した。対象2件、全体51件の順に成功し、実画面は新規一時DBを使った撮影用の1件で保存した。変更範囲のレビューに未解消の重大な指摘はない。
- 実画面は `output/summary-details/2026-10-10/backdrop-*.png`、確認用プレビューは `http://127.0.0.1:8797/?project=project-web`。今回専用の一時D1/R2を使い、既存のプレビューのデータは維持した。API・共有データ・保存期間は変更していない。既存の500kB超のJS警告は継続し、GitHubへのpush・本番公開は行っていない。

## TOPカードの詳細と履歴タブ名（2026-10-10。ローカル確認済み、未公開）

- TOPの6種類のカードをボタンに変更し、選択した項目に該当するタスク一覧をダイアログで表示する。一覧から既存の個別タスク詳細へ進める。「チームの進捗」では完了率と未着手・進行中・完了の内訳を表示する。「過去の完了したタスク」のタブ・見出し・設定案内を「過去のタスク」へ変更し、保存期間の文言と完了履歴の内容は維持する。
- プロジェクト・本人の担当範囲・期限条件をサーバー側で確認する読み取りAPIを追加した。カードの集計と同じ期限条件を共有し、個人設定で非表示にした完了タスクも含む全保存データを対象にする。更新日時とIDで50件ずつ読み込み、スクロールで続きへ進む。件数とページはD1の同じバッチで取得する。通信失敗時は再読み込みができ、追加取得に失敗しても取得済みの行を保持する。期限別の一覧は30秒ごとと復帰時に再評価し、他の一覧はタスク変更・再接続などに応じて更新する。依存追加・新しいDBマイグレーションはない。
- Lint 142ファイル、Web/Expo型検査、公開設定の形式チェック、単体・統合テスト11ファイル147件、Chrome E2E 49件、Web本番ビルドとWorker dry-runが成功した。APIの検証を拡張し、2,000件を超える保存タスクのページ分割・同時刻とオフセット付きカーソル・認証と認可・参加取消・自分の担当・不正入力・日本時間の期限境界・空の内訳を確認した。追加E2E 5件で6項目の一覧、個別詳細、進捗内訳、非表示の完了タスク、追加取得と再試行、日付変更、空・オフライン、リアルタイム更新、タブ名、キーボード、360〜1440px、ダーク表示を確認した。
- 機能E2Eの初回はタスク名のテスト用ラベルを修正し、次の4件は成功した。全体48件が成功後、日付変更の検証を追加した49件の再実行で、前回のテスト投稿が初期投稿を表示範囲から押し出し、既存のチャット検証2件が失敗した。今回専用の一時DBだけを作り直し、最終49件はすべて成功した。変更範囲のレビューに未解消の重大な指摘はない。既存のプレビューのデータは維持した。
- 実画面は `output/summary-details/2026-10-10/`、確認用プレビューは `http://127.0.0.1:8796/?project=project-web`。テスト後にプレビュー専用の新規一時D1/R2を用意した。既存の500kB超のJS警告（メインJS約637kB）は継続する。GitHubへのpush・本番公開は行っていない。

## チャットタブの未読件数（2026-10-10。ローカル確認済み、未公開）

- チャットタブの数字を全投稿数から、自分以外の人による未読投稿数へ変更した。0件では表示せず、チャットを開くと消える。既読状態はユーザー・プロジェクト別にD1へ保存し、再読み込みや同じアカウントの別ブラウザでも保持・同期する。他のメンバー・他のプロジェクトの未読件数には影響しない。
- 実際に表示した投稿の到着順まで既読にし、新しい投稿との競合や古い既読リクエストでも未読を誤って消さない。表示中の新着は自動で既読にするが、バックグラウンド・検索結果・オフラインの表示中は既読にしない。保存エラーには再試行を用意した。全件の未読集計と、プロジェクトの最新50件取得により、他のプロジェクトの投稿がスナップショット上限を埋めた場合にも対応した。
- `0005_chat_unread.sql` とDrizzle生成物を追加。新規DBと既存投稿を持つDBの双方で適用を確認した。8793・8794の既存プレビューにもデータを維持したまま0005だけを適用した。本番DBには適用していない。
- Lint 140ファイル、Web/Expo型検査、公開設定の形式チェック、単体・統合テスト11ファイル146件、Chrome E2E 44件、Web本番ビルドとWorker dry-runが成功した。追加のAPIテスト9件とE2E 7件で、アカウント別・プロジェクト別の件数、再読み込み、別ブラウザの同期、自分の投稿と編集、同時刻・過去時刻の投稿、既読の競合、認可と権限取消の競合、200件超の投稿、検索、通信失敗と再試行、バックグラウンド・オフラインを確認した。E2Eは対象7件と全体44件を実行し、初回のオフラインテストのセレクターを実際のクラス名に修正してから全体44件が成功した。画像の保存は、撮影専用の新規DBで最初の1件を再実行して成功した。変更範囲のレビューに未解消の重大な指摘はない。
- 実画面は `output/chat-unread/2026-10-10/`、確認用プレビューは `http://127.0.0.1:8795/?project=project-web`。今回専用の一時D1/R2で検証し、既存のプレビューのデータは維持した。既存の500kB超のJS警告は継続する。GitHubへのpush・本番公開は行っていない。

## 完了履歴のタブ配置（2026-10-10。ローカル確認済み、未公開）

- 「過去の完了したタスク」を進行状況の下から、タスクビュー・チャットの横のタブへ移動した。選択すると履歴を直接表示し、そのときだけ50件ずつ取得する。検索・追加読み込み・詳細表示・再開・表示範囲・通信エラーとオフライン表示は継続する。スマホでは3つのタブを横に配置し、長い履歴タブ名を折り返す。
- 履歴欄の説明を「タスク保存期間は完了から1年間です。1年を過ぎたタスクは、古い順にチーム全員の共有データから削除されます。」へ変更した。
- Lint 136ファイル、Web/Expo型検査、公開設定の形式チェック、単体・統合テスト10ファイル137件、Chrome E2E 37件、Web本番ビルドとWorkerのdry-runが成功した。履歴E2Eではタブの並び・選択時だけの取得・指定文言・タスクとチャットへの切り替え・360/390/768/1440pxのはみ出しも確認した。全体E2Eは2回実行し、初回に検出したドラッグ直後のテスト操作を調整した。ドラッグ用ライブラリはリリース後50msだけ誤クリックを抑止するため、次のボタンへポインターを移動してからクリックする実際の操作に合わせた。最終回は37件すべて成功。今回の変更範囲をレビューし、未解消の重大な指摘はない。
- 実画面は `output/completed-history-tabs/2026-10-10/`、確認用プレビューは `http://127.0.0.1:8794/?project=project-web&tab=history`。既存の8788〜8793のデータを保ち、今回専用の一時D1/R2で検証した。既存の500kB超のJS警告は継続する。GitHubへのpush・本番公開は行っていない。

## 完了履歴と1年保存（2026-10-10。ローカル確認済み、未公開）

- タスク画面の下に、折りたたみ式の「過去の完了したタスク」を追加した。開いたときに50件取得し、スクロールで50件ずつ続きを読み込む。検索・詳細表示・未完了への再開に対応する。プロジェクトと自分の担当タスクの範囲を維持し、個人設定で非表示にしたタスクも履歴で確認できる。通信失敗時は再読み込みでき、次ページの失敗では既に読み込んだ行を保持する。履歴は端末へ永続保存せず、オフラインでは接続が必要なことを表示する。
- 保存期間は完了から日本時間のカレンダーで1年。毎日03:00 JSTの既存Cronで、1年を過ぎた完了タスクを古い順に共有データから削除する。履歴欄の見出しの下と設定の説明に、チーム全員のデータから削除することを明記した。完了後の編集では保存期限を延ばさず、再開して再完了した場合は新しい完了日時から1年を数える。未完了のタスクは対象外。うるう日の翌年期限は2月28日の同時刻とする。
- 日次の削除は1回最大2,000件で、残りはログに記録して次回に継続する。タスク・タスク通知・タスク側の添付リンクを1つのD1バッチで削除し、削除直前にも完了状態と保存期限を確認する。バッチ失敗時は削除を取り消して次回再試行する。元のチャットやチャット側の共有添付は残す。Wrangler用の `0004_completed_history.sql` に履歴と保存期限のインデックスを追加した。公開時の適用が必要で、本番DBにはまだ適用していない。
- Webの通常取得は未完了タスク最大2,000件と直近の完了タスク50件に分け、完了履歴が未完了の表示枠を埋めないようにした。TOPの件数・進捗とサイドバーの件数は、参加範囲の全保存タスクをサーバーで集計する。旧クライアントの通常取得を維持した。詳細はAPIから再取得するため、通常取得の50件より古いタスクも開ける。カレンダーのイベントと操作ハンドラーの不要な更新を抑え、移動の保存完了後に最新の詳細を読み込む。開いた詳細の再取得失敗やオフライン移行では入力を保持し、失敗理由と再読み込みボタンを表示する。同期接続時の再取得は成功済みの詳細・履歴を対象とし、初回のエラー画面は手動の再試行を維持する。短時間に重なった通知はまとめて再取得する。
- Lint 136ファイル、Web/Expo型検査、公開設定の形式チェック、単体・統合テスト10ファイル137件、Chrome E2E 37件、Web本番ビルドとWorkerのdry-runが成功した。追加の単体・統合テストで2,007件の履歴を41ページ取得し、認証・権限外・権限剥奪・検索文字・不正入力・同時刻のカーソル・年の境界・再開と再完了・削除のロールバックと再試行・2,000件を超える滞留を確認した。ビルドしたWorkerの日次Cron経由でも期限切れタスクの削除と未完了の保持を確認した。追加E2E 4件で107件のページング・失敗後の再取得・検索・通常取得外の古い詳細・再開・再取得失敗とオフライン時の下書き保持・360/390/768/1440px・ライトとダークを確認した。差分レビューは2回実施し、1回目で検出した詳細再取得時の入力保持を修正した。修正とテストの操作調整後、テスト用プロジェクトが蓄積した一時DBでも最終の全体E2E 37件が成功した。2回目のレビューで未解消の重大な指摘はない。
- 実画面は `output/completed-history/2026-10-10/`、最終の確認用プレビューは `http://127.0.0.1:8793/?project=project-web`。既存の8788〜8792のデータを保ち、今回専用の一時D1/R2で検証した。最終確認用の8793はテスト終了後に初期サンプルへ戻した。既存の500kB超のJS警告（メインJS約628kB）は残っている。GitHubへのpush・本番公開、スマホ実機での確認は行っていない。以前の個人表示設定は通常ビューの非表示の設定であり、今回の1年後の共有データ削除が保存期間の上限となる。

## 完了したタスクの個人表示設定（2026-10-10。ローカル確認済み、未公開）

- ユーザーの確認に従い、タスク自体の削除ではなく自分の画面での非表示を実装した。「設定とアカウント」の「完了したタスクの表示」から、そのまま表示・完了時・7日後・1か月後・3か月後の5項目を選択できる。初期設定はそのまま表示。既存の個人レイアウトに保存し、同じアカウントの別ブラウザへ同期する。他のメンバーの設定や共有タスク・完了日時は変更しない。
- 一覧・ボード・カレンダー・カード・タスク検索の表示へ適用する。TOPの件数とチームの進捗は非表示のタスクも集計する。設定を戻すと再表示でき、未完了に戻したタスクも表示する。7日は完了からの経過時間、1か月・3か月は日本時間のカレンダー月で判定し、月末を翌月の最終日に補正する。30秒ごとと画面へ戻った時に経過時間を再評価する。
- 保存APIは5項目をサーバー側で検証し、既存の認可・競合検知・重複実行防止を維持する。古い保存データは「そのまま表示」で読み込み、旧クライアントがテーマ・配置・TOPカードのみを保存しても設定を保持する。保存失敗は設定画面に表示し、保存済みの選択を維持する。オフラインでは保存済み設定を適用した閲覧のみ。依存追加・DBマイグレーションはない。
- Lint 131ファイル、Web/Expo型検査、公開設定の形式チェック、テスト9ファイル120件、Chrome E2E 33件、Web本番ビルドとWorkerのdry-runが成功した。追加17件の単体・統合テストで期間境界・月末・年末・うるう年・完了後の編集・再完了・旧形式・本人のみの保存・競合・不正入力・共有データの維持を確認した。追加E2E 4件で全ビュー・別ブラウザ・他メンバー・完了操作・経過による自動更新・失敗後の再保存・オフライン再読み込み・360/390px・ダーク表示を確認した。単体・統合テストは2回、機能E2Eは2回実行し、新規テストの比較形式・時計・メニューの操作手順を調整した。全体E2Eは1回で33件すべて成功。差分レビュー1回で未解消の重大な指摘はなく、検証用Workerの未処理エラーログは0件。
- 実画面は `output/completed-task-visibility/2026-10-10/`、確認用プレビューは `http://127.0.0.1:8791/?project=project-web`。8788/8789/8790の既存データを保ち、別の一時D1/R2を使用する。既存の500kB超のJS警告（メインJS約618kB）は残っている。GitHubへのpush・本番公開は行っていない。

## 進行状況のカードのドラッグ修正（2026-10-10。ローカル確認済み、未公開）

- ドラッグ中のタスクを `DragOverlay` と `createPortal` で画面の手前へ表示し、列のスクロール領域や移動先のタスクに隠れないようにした。元のカードの位置は薄く残し、移動中のカードの幅・内容を維持する。
- タイトル・説明・余白・フッターからドラッグできる。6px動かすまでドラッグを開始せず、タイトルの通常クリックは詳細を開く。完了ボタンはドラッグの対象から除外した。従来の移動ハンドルとキーボード（Spaceで持ち上げ、左右で列の選択、Spaceで確定、Escapeで取り消し）も使用できる。
- ポインターが乗っている列を移動先とする。取り消し・移動先なし・オフラインの場合はタスクを更新しない。更新は既存の競合検知・認可付きAPIを使用する。依存追加やDB・API・認証の変更はない。
- Lint 130ファイル、Web/Expo型検査、公開設定の形式チェック、テスト9ファイル103件、Chrome E2E 29件、Web本番ビルドとWorkerのdry-runが成功した。追加したE2E 4件で重なり・カード全体からの開始・保存と再読み込み・クリック・完了・キーボード・取り消し・オフライン・360/390pxでの横スクロールを確認した。回帰E2Eは3回実施し、列判定とテスト側のセンサー起動待ちを調整した後、全体E2Eを1回実行して29件すべて成功した。差分レビュー1回で未解消の重大な指摘はない。
- 実画面を `output/board-drag/2026-10-10/` に保存した。確認用プレビューは `http://127.0.0.1:8790/?project=project-web`。既存の8788/8789のデータを保ち、別の一時D1/R2を使用する。500kB超のJS警告（メインJS約615kB）は残っている。GitHubへのpush・本番公開、スマホ実機での確認は行っていない。

## TOPの集計カード選択と期限別集計（2026-10-10。ローカル確認済み、未公開）

- TOPの「表示するカード」から、すべてのタスク・今日が期限・３日以内・期限切れ・完了したタスク・チームの進捗の6項目を選択できる。全項目の非表示にも対応する。選択は既存の個人レイアウトとしてアカウントに保存し、再読み込みや同じアカウントの別ブラウザへ引き継ぐ。他のメンバーの表示には影響しない。初期表示は既存の4項目を維持する。
- ユーザー確認に従い、「３日以内」は日本時間で明日〜3日後が期限の未完了タスクを数える。今日が期限のものは含めない。「期限切れ」は期限が過ぎた未完了タスクだけを数え、時刻付き期限は実際の期限時刻で判定する。日付のみの期限は、その日本時間の日付が終わるまで期限切れにしない。プロジェクト・自分のタスクの表示範囲で集計し、30秒ごとと画面へ戻った時に時刻を再評価する。
- 保存APIは選択肢・重複・件数をサーバーで検証する。既存のメンバー権限、個人の保存範囲、競合検知と重複実行防止を維持した。古い保存データは従来の4項目に補完し、古いクライアントからビュー・テーマのみが送られても保存済みのカード選択を保つ。保存失敗時には選択を保持し、画面内にエラーを表示する。DBマイグレーションや依存追加はない。
- Lint 129ファイル、Web/Expo型検査、公開設定の形式チェック、テスト9ファイル103件、Chrome E2E 25件、Web本番ビルドとWorkerのdry-runが成功した。追加した単体・統合テスト10件とE2E 3件では、日付・時刻・月末年末・うるう年の境界、完了済み除外、本人だけの保存、競合、不正入力、旧形式、全非表示、失敗後の再保存を確認した。360・390・768・1440pxとダーク表示を確認し、実画面を `output/summary-cards/2026-10-10/` に保存した。E2Eは1回ですべて成功し、差分レビューで未解消の重大な指摘はない。
- 確認用プレビューは `http://127.0.0.1:8789/?project=project-web`。既存の8788のデータを保ち、別の一時D1/R2を使用した。既存の500kB超のJS警告は残っている。GitHubへのpush・本番公開は行っていない。

## チャットの左右表示と色分け（2026-10-10。ローカル確認済み、未公開）

- 添付されたLINEの画面を参考に、自分の投稿を右側のミント色、他のメンバーの投稿を左側のラベンダー色の吹き出しへ変更した。自分かどうかはログイン中のユーザーIDと投稿者IDで判定する。他のメンバーには名前とアイコン、自分には「自分」を表示し、時刻と編集・タスク化ボタンを吹き出しの外に配置した。
- ライト・ダーク表示と360・390・768・1440pxで左右と配色を確認した。一般メンバーでログインすると自身の投稿が右側になること、検索結果・過去の投稿・新規送信・編集後も左右が保たれることを確認した。長いURLと添付ファイル名をスマホで折り返す。認証・認可・API・DBの処理は変更していない。
- Lint 127ファイル、Web/Expo型検査、テスト9ファイル93件、Chrome E2E 22件、Web本番ビルドとWorkerのdry-runが成功した。E2Eを2回実施し、初回に検出したスマホでの相手側吹き出しの余白不足を修正した。最終回は22件すべて成功。実画面を `output/chat-ui/2026-10-10/` に保存し、既存のローカルプレビューでも更新後の表示を確認した。既存プレビューのデータを保つため、E2Eは別ポートの一時D1/R2で実施した。
- 本番ビルドの既存の500kB超のJS警告は残っている。GitHubへのpush・本番公開は行っていない。

## パステルUIへの変更（2026-10-10。ローカル確認済み、未公開）

- ユーザーが選んだ画像案②「やわらかパステル」をもとに、Web全体をラベンダー・ミント・白の配色と丸いパネルへ変更した。サイドバー、概要、一覧、ボード、カード、カレンダー、チャット、タスク入力、各設定・通知ダイアログ、ログイン、PWA更新通知を統一した。文字と操作部分を大きくし、スマホの一覧ではタスク名と補足情報を分けて表示する。長いタスク名は全文を折り返す。
- 保存済みの表示テーマ・個人レイアウトと既存の業務データを維持する。ライトとダークの双方で主要ラベルの文字コントラスト4.5以上をブラウザで確認した。進捗表示とナビゲーションの選択状態に読み上げ用の属性を追加した。認証・認可・API・DBの処理は変更していない。
- Lint 126ファイル、Web/Expo型検査、公開設定の形式チェック、テスト9ファイル93件、Chrome E2E 19件（既存12件・UI確認7件）、Web本番ビルドとWorkerのdry-runが成功した。UI確認を4回実施し、テーマ切替時の一時的な低コントラスト、ログインの横方向のはみ出し、一覧ヘッダー・チャットの配色、スマホ入力画面のラベル幅を修正した。360〜1920pxの表示、設定・チャット・入力の操作を確認し、実画面の画像を `output/ui-refresh/2026-10-10/` に保存した。
- Bunがこの実行環境にないため、既存のNode.jsとインストール済みCLIで上記の検証を実施した。WebビルドにはメインJSが500kBを超える警告が残っている。今回のUI変更はGitHubへのpush・本番公開を行っていない。ExpoアプリのUI変更は今回の対象に含めていない。

## バックアップ認証の修復完了（2026-10-10）

- 2026-10-10 02:05:31.877 JSTに専用アカウントの本番Workerが `backup_completed` を記録した。非公開R2 `taskroom-backups` に新しい `daily/2026-10-09.sql`（画面表示27.66KB、最終更新02:05:31 JST）を確認した。実行Worker版は `e3df2740-24aa-4ad9-8041-282233125f49`。既存の `daily/2026-09-27.sql` も残っており、保存済みSQLは2件。SQL本文・トークン値・署名付きURLは取得・表示していない。
- 01:10・01:31 JSTの再実行では401が継続した。通信設定の修正後、01:52 JSTに同じWorker Secretでトークン検証200・有効期間内・対象DB参照200を確認したが、SQL Exportだけが401・Cloudflareコード10000だった。ユーザーの承認を受け、既存の `Taskroom D1 backup export` を専用アカウント `3190db9afa5dd4f904afce396da579d8` のD1 ReadからD1 Editへ変更すると、次の再実行で保存成功した。トークン値は再発行せず、Secretも維持した。
- 権限対象は専用アカウントだけで、開始日2026-09-27・有効期限2027-09-28・IP制限なしは維持した。この権限では同アカウントに将来追加するD1も編集・削除可能になる。WorkerはSQL Exportに使用し、きねや用アカウントへアクセスしていない。
- Workersで未対応の `redirect: "error"` が診断とSQLダウンロードを妨げる問題も修正した。Export・診断・SQLダウンロードは `manual` を使い、3xxへ自動追従しない。診断は有効性とDB参照を独立して確認し、HTTPステータス・固定分類・真偽値だけを記録する。外部エラー本文や秘密情報を記録せず、診断失敗でも元のExportエラーを保持する。
- 管理者の非秘密変数 `BACKUP_RECOVERY_AT` により指定したUTCの1分だけ再実行できる。今回の `2026-10-09T17:05:00.000Z` は成功確認後に削除してデプロイし、設定に残っていないことを確認した。公開APIは追加せず、通常通知は並行実行する。週次コピー・直近4回分の保持設定は維持した。次の通常週次Cronは2026-10-11 04:00 JST。
- Lint 125ファイル、Web/Expo型検査、公開前チェック、Web/Worker本番ビルド、iOS/Android JavaScript書き出し、9ファイル93件のテスト、Chrome E2E 12件が成功した。時間境界・無効な日時・無効/期限外トークン・DBアクセス拒否・通信失敗・ログ秘匿を検証した。公開用WorkerをMiniflareで実行する回帰テスト4件ではSQL保存・転送拒否・401/403後の診断通信を確認した。コミット `201b4c3` の[GitHub Actions](https://github.com/tachi-hideki-crelo/kotoseto/actions/runs/37961671743)も検証と本番公開が成功した。

## D1標準復元と週次SQLコピーへの変更（2026-10-09〜10）

- 復元の基本をD1 Time Travelとし、R2へのSQLコピーを週1回・直近4回分の保存へ変更した。週次Cronは `0 19 * * SAT`（土曜19:00 UTC／日曜04:00 JST）。Cloudflareの曜日番号が日曜=1から始まるため、初回公開の曜日ずれを本番画面で検出し、曜日名へ修正した。既存キー `daily/YYYY-MM-DD.sql` を維持し、新しいSQLの保存成功後にだけ古いコピーを整理する。未圧縮SQL4回分を保持し、保存・整理の間は一時的に5回分となる。
- 毎日03:00 JSTの添付・端末整理からSQLコピーを分離した。通知の毎分Cron、チャットの添付7日、タスク完了後の添付7日の期限は維持した。週次コピーの失敗原因は `backup_failed` に分類して残し、外部サービスの生のエラーメッセージや署名付きURLは記録しない。
- 専用アカウントの本番D1 `taskroom` のTime Travel画面で、過去7日への復元ウィンドウが表示されることを確認した。実際の復元・本番の巻き戻しは実施していない。頻度変更時点では残っていたR2コピーの401は、上記2026-10-10の権限変更後に解消し、SQL作成を確認した。
- Lint 124ファイル・Web/Expo型検査・公開前チェック・Web/Worker本番ビルド、テスト73件、ブラウザE2E 12件が成功。Cron振り分け、4回分の保持、失敗時の保持とログ秘匿、毎日の整理を検証した。曜日修正後も同じ検証が成功した。
- 2026-10-10、コミット `7a15fe5` の[GitHub Actions](https://github.com/tachi-hideki-crelo/kotoseto/actions/runs/37950710436)で検証と本番公開が成功。専用アカウントの本番WorkerでCron 3件を確認し、週次コピーの次回実行予定が土曜2026-10-10 19:00 UTC（日曜2026-10-11 04:00 JST）であることを照合した。公開APIの `/api/health`・`/api/config` は200で、`local:false`・`googleReady:true`。これは稼働とスケジュール登録の確認で、R2への保存成功を示すものではない。

## 週次切替前のバックアップ実環境確認（2026-10-09。当時の記録）

- コトセト専用アカウント `3190db9afa5dd4f904afce396da579d8` のCloudflareダッシュボードで確認した。毎日03:00 JSTのジョブは実行されているが、2026-10-09 03:01:26.565 JSTの `daily_maintenance_step_failed` は `step: backup`・`cause: BackupExportHTTP401` だった。WorkerからD1 Export APIへの認証エラーが継続している。トークン更新後も復旧を確認できていない。
- 非公開R2 `taskroom-backups` の `daily/` には、手動保存済みの `daily/2026-09-27.sql`（27.09KB、最終更新2026-09-28 03:25:09 JST）1件だけがある。今日03:00 JSTの成功時に作成されるはずの `daily/2026-10-08.sql` はなく、日次7世代は成立していない。SQL本文とトークンは取得・表示していない。
- この時点で必要だった認証修復と `backup_completed`・新しいSQLの確認は、上記2026-10-10に完了した。DBバックアップに添付ファイル本体は含まれない。

## チャット本文の検索（2026-09-28）

- プロジェクト内の過去の投稿を本文から検索できるAPIと、Web・Expoアプリの検索画面を追加した。2〜100文字で送信したときだけ検索し、新しい順に最大50件を表示する。現在の200件のスナップショットより古い投稿も対象にする。英字の大文字・小文字は区別せず、日本語は入力した文字列と一致するものを探す。
- APIはログインとプロジェクト参加権限を確認し、検索SQLでも参加権限を再検証する。入力はバインドし、`%`・`_`を特別扱いしない。未ログイン・権限外・短すぎる入力、古い投稿、50件上限を統合テストで確認した。
- Lint 123ファイル、型検査、統合67件、Chrome E2E 12件、Web/Worker本番ビルド、iOS/Android JavaScript書き出しが成功した。検索結果からのタスク化では投稿と有効な添付を再取得し、既にタスク化された場合は最新データを確認する。検索を含む[Android内部配布APK](https://expo.dev/accounts/kotoseto/projects/kotoseto/builds/fdc39612-c4f1-4ae1-b7ff-47be66af5653)もビルド成功。実端末での検索操作は未確認。現段階は既存のプロジェクト・日時インデックスを使う部分文字列検索であり、投稿が大幅に増えた場合はFTS等への移行とD1読み取り量の測定が必要。

## 名称とアイコンの変更（2026-09-27）

- ログイン・サイドバー・読み込み画面、HTMLタイトルと説明、PWA名を「コトセト」に変更。旧ロゴの登録商標記号を除去した。
- 整列したカードとチェックを組み合わせたSVGアイコンを制作。180/192/512px PNGと、背景を塗り切ったmaskable PNGを生成した。旧アイコンURLも新デザインを返す。
- Google Authのブランディングを「コトセト」と新アイコンへ変更し、「ブランディングの変更を保存しました」の表示を確認した。Googleの管理用プロジェクト名・OAuthクライアント名と、既存の接続先・権限は維持している。
- Lint（86ファイル）、型検査、統合・共有テスト32件、Chrome E2E 12件、本番ビルド、公開前チェックが成功。1440px/390pxの画面を目視し、E2Eでは360/390/768/1440pxを確認した。
- 専用アカウント `3190db9afa5dd4f904afce396da579d8` へのログインを確認して公開。名称変更時のWorker版は `e3a4cba1-1b6d-4399-8537-efb5465b215e`。
- 公開HTML・マニフェスト・SVG・PNG4種はHTTP 200で、ローカル本番ビルドとSHA-256が一致。`/api/health` は200、`/api/config` は `local:false`・`googleReady:true`。
- 既存ブラウザーのPWAをユーザー操作で更新後、タイトルとサイドバーの「コトセト」、新アイコン、既存プロジェクト・タスクの表示、更新通知の消去を確認。ダーク表示の目視とブラウザーエラーログ0件も確認した。iOS/Android実機でのインストール済みホーム画面アイコン更新は未確認。

名称・アセット生成手順と、継続する内部識別子は [BRANDING.md](BRANDING.md) を参照。

## Expo版の実装（2026-09-27）

- `apps/native` にiOS/Android共通のExpo Routerアプリを追加。Better AuthのExpo連携をサーバーにも追加し、`kotoseto` のURLスキームだけを認証コールバックに許可した。
- Googleログイン、参加プロジェクトのタスク一覧・月カレンダー・カード、プロジェクトチャットの閲覧・送信、投稿からのタスク作成、タスクの編集を実装。Webと同じAPI型・入力検証を利用し、更新番号による競合検知と操作IDによる再送重複防止を使う。
- 画面復帰・再接続・表示中の60秒ごとに再取得。取得済みタスクはユーザー別に端末へ最大24時間保存し、オフラインは閲覧のみ。ログアウトや認証失効の検知時にキャッシュを削除する。
- Lint、Web/Expoの型検査、統合37件、Chrome E2E 12件、Web/Workerの本番ビルド、iOS/AndroidのJavaScript書き出し、Expo Doctor 21項目を確認した。署名済みアプリのビルドとiOS/Android実機でのGoogleログイン・操作は未実施。

## Expo版の機能追加（2026-09-27）

- チャットとタスクで、画像・PDF・Office文書を選択して添付できるようにした。端末内コピーの実サイズを確認し、1件20MiB・1投稿または1タスク5件の上限をUIでも守る。送信先サーバーでは参加権限・形式の署名・容量を再検証する。非公開ファイルの閲覧は認証付きで取得し、OSの共有画面を使う。
- チャットに参加者のメンション候補を追加し、同名の参加者はメールアドレスで区別する。投稿ごとの下書きを保持する。古い投稿や通知から開いた投稿も、元投稿と期限内の添付を引き継いでタスク化できるようにした。投稿の再送操作IDはプロジェクト別に保持する。
- 画面内通知の一覧・既読処理・対象タスクまたは投稿への移動と、チャットの過去投稿の読み込みを追加した。通知経由の投稿表示が、過去投稿のページング位置に影響しないようにしている。
- Webと同期される個人ページに一覧・カレンダー・ボード・カードの複数ビューを縦に表示し、ビューの追加・編集・削除・並び替えを追加した。配置の競合時は入力や並び替えの意図を保持して再確認できる。
- Lint 109ファイル、型検査、統合45件、Chrome E2E 12件、Web/Worker本番ビルドとiOS/AndroidのJavaScript書き出し、Expo Doctor 21項目が成功した。署名済みアプリの作成、実機のGoogleログイン・添付共有・通知操作は未確認。

## プッシュ通知とウィジェット（Android実機確認待ち）

- Expoの通知許可・端末登録、毎分CronからExpo Push Serviceへの配信、チケットとレシートの追跡、再試行、端末登録の整理を追加。配信時は有効なログインセッションと現在のプロジェクト参加権限を確認し、本文にはタスク名やチャット内容を入れない。未着のレシートが後続確認を妨げないよう確認順を回す。
- 個人別・端末間同期の4表示枠を追加。各枠でカレンダー／プロジェクト／自分のタスク、対象プロジェクト・担当・期間・優先度を設定できる。カレンダーの日別件数は一覧の表示上限に左右されない集計とした。
- iOSはExpo Widgets/WidgetKit、AndroidはローカルExpo ModuleとJetpack Glanceで表示する。アプリの再同期時に更新し、24時間経過後はOSの次回ウィジェット更新時に非表示にする。ログアウト時・認証失効時には内容を消す。
- Expo専用Organization `kotoseto` にEASプロジェクトを連携した。ローカルのLint（123ファイル）、型検査、テスト64件、Chrome E2E 12件、Web/Worker本番ビルド、iOS/Android JavaScript書き出しが成功。Glance更新・通知操作の競合・期限フィルタ・iOSプレースホルダーとログイン導線を修正。FCM設定とオフライン時のウィジェット保持を含む署名付きAndroid APKの[当時のEASビルド](https://expo.dev/accounts/kotoseto/projects/kotoseto/builds/a86948e5-98a7-4515-ba88-18a99e8a6cd4)が成功し、配布URLはHTTP 200で応答。チャット検索を含む新ビルドは上記を参照。Android/iOS実機の操作とFCM実配信は未確認。手順は [MOBILE.md](MOBILE.md)。
- iOSのWidgetKit生成ファイルはあるが、Macの `xcodebuild -list` はCoreSimulatorフレームワークの欠落で失敗した。iOSのネイティブビルド・署名・実機確認は未実施。
- Google Cloudの既存 `Taskroom` プロジェクトへFirebaseを追加し、Spark無料プラン・Googleアナリティクス無効を確認。Androidアプリ `dev.crelo.kotoseto` の登録とFCM v1 API有効を確認した。`google-services.json` はアプリIDとプロジェクトIDの一致を検査した上でExpoに設定した。専用サービスアカウントにFCM API管理者権限を付与し、秘密鍵をEASのFCM v1 Credentialsへ登録した。登録後にダウンロード済みの一時鍵ファイルを削除した。
- Cloudflare CLIが専用アカウント `3190db9afa5dd4f904afce396da579d8` を指すことを確認し、本番D1をSQLエクスポートした後、`0003_mobile.sql` を適用。`push_devices`・`push_deliveries`・`widget_slots` の作成を実DBで確認した。コミット `3fe777a` の[GitHub Actions実行](https://github.com/tachi-hideki-crelo/kotoseto/actions/runs/36338174670)でCIと自動公開が成功し、公開直後のWorker版 `bdc637dc-6e11-438e-ab3e-a3b09dc1ef3d` が100%稼働していることを確認した。`/api/health` は200、`/api/config` はGoogle認証設定済み、新しい通知APIの未ログインアクセスは401だった。
- Workers FreeのD1呼び出し上限を超えないよう、毎分の期限通知・プッシュ送信・レシート確認を小分けにした。古いトークンの配信失敗が更新済みの端末登録を消さないようにし、失効した別アカウントの端末登録は安全に引き継ぐ。大量通知とトークン更新の回帰テストを追加した。

## Web初期版の実装済み機能

Better T-Stack基盤、共有型・入力検証、Google OAuth接続コード、D1スキーマ、プロジェクト認可、タスク、個人レイアウト、一覧/月・週カレンダー/ボード/カード、ドラッグ更新、チャット、メンション、添付、タスク化、元投稿参照、通知、PWA、オフライン閲覧、週次SQLコピー、公開前の設定チェック。

## 確認状況（2026-09-27時点。最新結果は冒頭を参照）

| 実行した確認 | 結果 |
| --- | --- |
| `bun run lint` | 成功。123ファイル、指摘なし |
| `bun run check-types` | 成功 |
| `bun run test` | 64件成功。大量通知、レシート確認順、期限切れ通知、トークン更新、古い通知の取得権限、iOSプレースホルダー、端末登録の競合も確認 |
| `bun run test:e2e:only` | Chrome 12件成功。本番ビルドと独立した一時D1/R2/同期環境を使用 |
| Web/Worker本番ビルドと公開 | 成功。`bun run deploy` で新アカウントの `https://taskroom.crelo1119.workers.dev` に公開 |
| 画面の目視 | 1440px・390pxの画像を確認。E2Eでは360/390/768/1440pxの操作と横方向のはみ出しも確認 |
| `bun run preflight` | 新アカウントID・D1 ID・公開オリジンの形式と一致検査に成功 |
| 本番の基本確認 | `/api/health` は200、`/api/config` は `local:false`・`googleReady:true`。未ログインの業務API・添付取得・WebSocket接続は401。管理者・招待メンバーのGoogleログイン成功、ブラウザーエラーなし |
| 本番の業務データ | 「動作確認」プロジェクトで管理者のタスクを一覧・ボード・カードに表示し、カード配置は再読み込み後も保持。招待メンバーが投稿したチャットからタスクを1件登録し、元投稿からタスクを開けることを確認 |
| 本番D1 | `user` 2件、`project_members` 2件、受諾済み `invitations` 1件、`messages` 1件、`tasks` 2件（投稿由来1件）を読み取り確認 |

E2Eでは、2つのブラウザ環境間の同期、競合時の入力保持、チャット添付のタスク化、元投稿参照、個人ビュー設定の同期、ボード/カレンダーのドラッグ、オフライン再読み込み、オンライン表示のままAPIだけ到達できない場合の閲覧と編集停止、24時間のキャッシュ期限、ログアウト後のIndexedDB消去を確認しました。サーバーの未処理例外も検査しています。

コードを見直し、添付整理と更新の競合、R2の部分失敗後の再試行、ログアウトとキャッシュ書き込みの競合、古い通信応答によるキャッシュ復活、Unicodeファイル名、日付境界、WebSocket終了コードを修正・再検証しました。テストのskipや検証条件の緩和は行っていません。

バックアップの試験ではCloudflare Export APIの応答を模擬し、ローカルR2への保存・直近4回分の保持（2026-10-09に7回分から変更）・16MiBを超える分割保存と、新しいローカルD1への復元を検証しました。本番のExportとR2への保存は2026-10-10に別途成功を確認しました。新しいCloudflare D1への復元は未確認です。

## 本番接続の進捗（2026-09-27）

- Taskroom専用Cloudflareアカウント `3190db9afa5dd4f904afce396da579d8` と `crelo1119.workers.dev` を画面・CLIの双方で確認した。新しいD1 `taskroom` を作成し、`0001_initial.sql` を適用。公開設定には新アカウントID、D1 ID、`https://taskroom.crelo1119.workers.dev` を反映した。
- 新アカウントでR2を有効化し、非公開バケット `taskroom-files` と `taskroom-backups` を作成した。画面とアカウントIDを明示したCLIで2件を確認し、r2.dev公開アクセスとカスタムドメインが無効であることを確認した。
- Google Cloudの `crelo1119@gmail.com` に専用プロジェクト `Taskroom`（`quixotic-hash-509813-e7`）を作成し、Google Authのブランディングを登録。OAuthクライアント `Taskroom Web` から旧CloudflareサブドメインのJavaScript生成元とリダイレクトURIを削除し、新アカウントのオリジンとコールバックURLを登録した。新しいクライアントシークレットを新Workerの非公開Secretに登録し、実際のGoogleログインで確認した。旧シークレットは無効化済み（反映に時間がかかる場合がある）。
- 新Workerに `BETTER_AUTH_SECRET`・`GOOGLE_CLIENT_ID`・`GOOGLE_CLIENT_SECRET`・`BACKUP_API_TOKEN` を非公開Secretとして登録し、名前のみCLIで確認した。当初のバックアップ用トークンは新アカウントのD1 Read権限だった。2026-10-10に承認を受けてD1 Editへ変更し、画面上の有効期限2027-09-28は維持している。
- `bun run deploy` でWeb・API・同期Workerを公開し、毎分の通知処理と毎日18:00 UTC（日本時間03:00）のバックアップ処理を登録した。Secret登録後にCloudflare画面を更新してCron 2件と次回実行予定を確認した。本番URLで初期管理者のGoogleログインとD1へのユーザー・ワークスペース保存を確認した。
- Googleの既存セッションが管理者を自動選択し、別アカウントでの招待検証を妨げたため、Better Authに `prompt: "select_account"` を設定した。統合テストで認証URLを確認し、再公開後の実Google画面でもアカウント選択表示を確認した。
- 招待用の別GoogleアカウントをGoogle Authのテストユーザーへ追加し、「動作確認」プロジェクトへの期限付き招待を発行した。本人のログイン後に招待が受諾され、本番D1でもユーザー2人・参加者2人・受諾済み招待1件を確認した。招待メンバーに既存タスクとチャットが表示され、テスト投稿のタスク化まで確認した。
- 同じタブで招待リンクのハッシュへ移動すると確認画面が表示されない不具合を修正し、成功時にURLから招待トークンを消すようにした。ページを再読み込みしないハッシュ変更の回帰E2Eを追加してから再公開した（Worker版 `f8573af9-c7f9-4966-b29c-00109c13173f`）。
- Workerの実ログで、切断済みWebSocketへの同期通知が `Can't call WebSocket send() after close().` となった事例を確認した。閉じたソケットを早期除外し、送信中に切れた場合も他の接続への通知を継続するよう修正し、切断済みと稼働中の2接続を使う統合テストを追加した。Lint・型検査・統合32件・E2E 12件を通して再公開した（当時のWorker版 `c93b927b-104c-4441-bf50-9e6aa6978b92`）。
- 公開直後のCloudflare画面では、Workerが当日233リクエスト・CPU累計2,321ms、D1が約258kB・読み取り約1,940行・書き込み443行、R2が0オブジェクト・0Bだった。WorkerのMetrics表示はエラー0件だったが、Observabilityには切断済み同期接続と中断したOAuthフローに関連するエラーログが3件あった。表示された当期の請求対象使用額は$0.00。短時間のテスト利用の値であり、チーム運用時の費用上限を保証するものではない。
- 招待メンバーから自動生成の2×2 PNG（73B）をチャットに添付して送信した。本番R2の非公開 `taskroom-files` に `image/png`・73Bのオブジェクト1件、本番D1に準備完了の添付1件と投稿への関連1件を確認した。ログイン済み画面では画像を開け、Cookieなしの同じ添付URLは401だった。R2の概算容量表示は反映が遅れ、確認時点で0Bのままだった。
- WranglerのR2一覧は設定ファイルの `account_id` だけでは旧アカウントIDを選択した。R2のCLI操作では `CLOUDFLARE_ACCOUNT_ID=3190db9afa5dd4f904afce396da579d8` を明示すると新アカウントの2バケットを確認できた。今後のR2操作でもIDを明示する。
- D1 CLIは逆に `CLOUDFLARE_ACCOUNT_ID` を付けると認証エラー7403になり、設定ファイルに任せた同じ読み取りは成功した。R2とD1の違いを復元手順に記録した。
- 公開前チェックに、明示的なCloudflare `account_id` とバックアップ用IDの一致検査を追加した。誤ったCLI既定アカウントへの公開を防ぐ。
- Google Authのテストユーザーは初期管理者と招待先の2人で、一覧に保存されたことを確認した。

## 実環境で未確認

- 招待メンバーによる権限外API・別プロジェクト添付・同期へのアクセス拒否の実通信確認（未ログイン添付401とローカル統合テストは確認済み）
- チーム運用時のCloudflare利用量・請求額の継続観測と無料枠への収まり
- 別実機・別回線の同期、iOS/Androidブラウザでのホーム画面追加
- 本番D1 Time Travelの実際の巻き戻しと、新しいCloudflare D1へのSQL復元。手動保存済みSQLは新規ローカルSQLiteへ復元し、整合性と外部キー違反ゼロを確認済み。本番のSQL Export・R2保存は2026-10-10に確認済みだが、次回以降の通常週次実行は継続観測が必要

## 後続工程

Android内部配布APKで認証・通信・添付共有・通知・ウィジェットを実機確認します。FCM v1資格情報の登録は完了しましたが、実機配信は未確認です。iOSの署名と実機確認は、Apple Developerアカウントと端末を利用できる時に行います。

## 公開前の注意

ローカルアカウント・初期データは開発/E2E設定だけで利用します。本番はGoogle認証が必要です。招待と添付は本番で確認済みですが、チームへの本格配布前に別実機間の同期、権限外アクセスの実通信、D1標準復元を確認してください。週次SQLコピーは保存成功を確認済みで、通常Cronの継続実行を観測します。

Webビルドには500KBを超えるJavaScriptチャンクの警告が残っています（主画面約631KB、gzip約199KB）。カレンダーは遅延読み込みに分離済みです。実端末で初回表示を計測し、必要に応じて追加分割します。

開発用Vite画面では、next-themesの初期化用scriptに対するReactのコンソール警告を確認しています。新しいブラウザタブで画面は動作しています。本番のブラウザE2Eでは未処理例外は検出していません。
