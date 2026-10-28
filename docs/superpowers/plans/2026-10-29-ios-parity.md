# iOS 版アプリ（その 1: iOS で動かし、Android 版とそろえる）実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `apps/native` を iOS シミュレーターでビルド・起動し、全画面を Android 版と同じ見た目と操作にそろえる。

**Architecture:** 共通の React Native コードはそのまま使い、iOS で崩れる・合わないところだけを直す。ネイティブ設定は `app.json` と config plugin で行い、`ios/` は Expo の生成機能（CNG）で作ってコミットしない。動作確認はローカルの API とテスト用データだけを使う。

**Tech Stack:** Expo SDK 57、React Native 0.86、Expo Router、expo-widgets（WidgetKit）、Xcode 26.6、iOS 26.5 シミュレーター、Vitest

**Spec:** `docs/superpowers/specs/2026-10-29-ios-app-design.md`

## Global Constraints

- Expo の API を使う前に、`https://docs.expo.dev/versions/v57.0.0/` の該当ページを読む（`apps/native/AGENTS.md` の規則）。記憶で書かない。
- `ios/` と `android/` を手で作らない・直さない・コミットしない。ネイティブの設定は `app.json` か `apps/native/plugins/` の config plugin で行う。
- 依存を足すときは `bunx expo install <package>` を使う。今回は、足さずに済むなら足さない。
- Android 版の見た目・動き・文言は変えない。共通コードを iOS のために変えるときは、Android の結果が変わらないことをテストか画面で確かめる。
- 動作確認はローカルの API（`http://127.0.0.1:8787`）とテスト用データだけを使う。本番の API・データ・アカウントは使わない。
- ユーザーに見える文言は日本語。既存の画面の言い回しに合わせる。
- 確認の記録は `output/ios-parity/2026-10-29/` に置く（`output/` はコミットされない）。

## Review Focus

- **Android の後退**: 共通コードの修正で Android の表示や文言が変わる。→ Task 3 で Android の文言が今と完全に同じことをテストで固定し、Task 4 の修正はすべて Android 側の結果を確かめる。
- **iPad**: `app.json` は `supportsTablet: true` なので、iPad でも App Store の審査を受ける。広い画面の 2 カラム表示（`columns-context`）が iPad で崩れないこと。→ Task 2 で iPad シミュレーターの画面も撮る。
- **小さい画面と横向き**: ノッチの無い iPhone SE と、横向き（`orientation: "default"`）でヘッダー・下のナビ・入力欄が欠けないこと。→ Task 2 で撮る。
- **キーボード**: チャットの入力欄、シートの中の入力欄、タスク詳細の入力欄がキーボードで隠れないこと（ルートの `KeyboardAvoidingView` と、画面ごとの `Platform.OS === "ios"` の分岐が二重に効いていないこと）。→ Task 2 で撮り、ずれは Task 4 で直す。
- **ダークモードとオフライン**: ダークでステータスバーの文字が読めること、API に届かないときに Android と同じ案内が出ること。→ Task 2 で撮る。

---

### Task 1: iOS シミュレーターでビルドし、起動の手順を残す

**Files:**
- Modify: `docs/MOBILE.md`（iOS シミュレーターでの起動手順の節を足す）
- Modify（ビルドに必要な場合だけ）: `apps/native/app.json`、`apps/native/plugins/*.cjs`

**Interfaces:**
- Produces: シミュレーターで起動したアプリ（Task 2〜4 が使う）。起動手順は `docs/MOBILE.md` の新しい節「iOS シミュレーターで動かす」。

- [ ] **Step 1: CocoaPods が要るか確かめる**

`https://docs.expo.dev/versions/v57.0.0/` と `https://docs.expo.dev/guides/local-app-development/` を読み、SDK 57 の `expo run:ios` が CocoaPods を使うかを確認する。
この Mac には `pod` も Homebrew も無く、Ruby は 2.6。要る場合は `gem install --user-install cocoapods` を試す。Ruby が古くて入らない場合は止めて、持ち主に Homebrew の導入（パスワードが要る）を頼む。

- [ ] **Step 2: ローカルの API を起動する**

Run（リポジトリのルートで、裏で動かす）: `bun run db:migrate:local && bun run db:seed:local && bun run dev:server`
Expected: `http://127.0.0.1:8787` で待ち受ける。開発環境では、`127.0.0.1` からの要求は `demo-owner` として扱われる（`apps/server/src/security.ts` の `isLocal`）。

- [ ] **Step 3: ネイティブのファイルを作り直して、シミュレーターでビルドする**

Run（`apps/native` で）:
```bash
bunx expo prebuild --platform ios --clean
EXPO_PUBLIC_API_ORIGIN=http://127.0.0.1:8787 bunx expo run:ios --device "<iPhone 17 などの名前>"
```
端末の名前は `xcrun simctl list devices available` で調べる。古い `ios/`（9 月に作ったもの）は `--clean` で作り直す。
Expected: ビルドが成功し、アプリ本体とウィジェット（`ExpoWidgetsTarget`）がシミュレーターに入り、ホーム画面が開く。

- [ ] **Step 4: ビルドが失敗したら直す**

原因が設定なら `app.json` か config plugin で直す（`ios/` は直さない）。`plugins/withWorkspaceBundleInputs.cjs` は Android の Gradle だけを対象にしているので、iOS では何もしないことを確かめる。直すたびに Step 3 をやり直す。

- [ ] **Step 5: ログイン状態を確かめる**

アプリがローカルの API のデータ（`Crelo チーム` のプロジェクト 3 件）を表示するか確かめる。ログイン画面が出る場合は、メールで新規登録して入る（ローカルではメールの確認は無効）。使ったテスト用の認証情報はチャットに書かず、`output/ios-parity/2026-10-29/test-account.md` に残す。

- [ ] **Step 6: `docs/MOBILE.md` に手順を書く**

「iOS シミュレーターで動かす」の節を足す。内容: 前提（Xcode、iOS シミュレーター、Step 1 で分かった CocoaPods の要否）、Step 2〜3 のコマンド、ローカルではログインがどう扱われるか。

- [ ] **Step 7: コミットする**

```bash
git add docs/MOBILE.md apps/native/app.json apps/native/plugins
git commit -m "docs: iOS シミュレーターでのビルド手順を足す"
```
（`app.json` や plugin を直した場合は、`fix: iOS のビルドが通るようにする` として別のコミットにする）

---

### Task 2: 全画面を撮影して、Android 版との違いを一覧にする

**Files:**
- Create: `output/ios-parity/2026-10-29/differences.md`（コミットしない）
- Create: `output/ios-parity/2026-10-29/before/*.png`（コミットしない）

**Interfaces:**
- Consumes: Task 1 で起動したアプリ
- Produces: `differences.md` の表。列は「番号 / 画面 / 違い / 原因 / 直し方（または直さない理由）」。Task 4 がこの表の行を 1 つずつ直す。

- [ ] **Step 1: iPhone（ライト・ダーク）で全画面を撮る**

撮る画面: ログイン、ホームの各ビュー（一覧・ボード・カレンダー・タイムライン）とメモ、タスク詳細（表示と編集）、プロジェクト、チャットとスレッド、カレンダーの日別、設定（表示設定・プロフィール・通知・友だち・繰り返しタスク・Google カレンダー・ウィジェット）、シート（`ModalSheet`、`ChatOptionsSheet`、日付・時刻の選択）。
ファイル名は `before/<画面>-<light|dark>.png`。ダークは端末の外観の設定で切り替える。

- [ ] **Step 2: Review Focus の条件で撮る**

- iPad（2 カラム表示を含む）、iPhone SE（ノッチなし）、iPhone の横向き
- キーボードを開いた状態: チャットの入力欄、シートの中の入力欄、タスク詳細の入力欄
- オフライン: ローカルの API を止めた状態のホーム

- [ ] **Step 3: 操作を確かめる**

- 戻る: スタックで開く画面（タスク詳細・プロジェクト・ビュー・設定の各画面）で、左端からのスワイプと画面上の「‹ 戻る」の両方で戻れる。ホームのチャットのスレッドは、画面上の「‹」で閉じられる（ホームはスタックの一番下なので、スワイプでは戻らない）。
- シートは、×と外側のタップで閉じられる。
- 更新: `AppUpdateNotice` が出ず、設定画面の版の表示が「バージョン 0.1.48」（ビルド番号なし）になる。
- 通知: 設定の通知を有効にすると、iOS の許可ダイアログが出る。シミュレーターで通知のトークンが取れずに失敗する場合は、出る文言を記録する（実際の配信は作業 3 で確かめる）。
- Google ログイン: 生成された `ios/app/Info.plist` の `CFBundleURLSchemes` に `kotoseto` があることを確かめる。実際のログインは本番の Google アカウントが要るので、作業 3 の実機確認に回し、PR にそう書く。
- ウィジェット: シミュレーターのホーム画面にコトセトのウィジェット（小・中・大）を置き、「ウィジェットを編集」で表示枠を選ぶと内容が出る。押すとアプリのウィジェット設定が開く。

- [ ] **Step 4: Android の画面と見比べて、`differences.md` を書く**

比べる相手は `output/` の Android の画面写真（例: `output/slack-chat-layout/2026-10-17/android-*.png`）。無い画面は、Android のコード上の表示（`Platform.OS === "android"` の分岐）と比べる。
iOS と Android で OS の仕組みが違うだけのもの（ステータスバーの形、OS のダイアログの見た目、文字の描画）は「直さない」とし、理由を書く。
既知の行として、次を必ず入れる: ウィジェット設定画面の説明文（Task 3 で直す）。

- [ ] **Step 5: 一覧を持ち主に見せる**

`differences.md` の要点を日本語でまとめて報告する。直す・直さないの判断が分かれる行があれば、ここで持ち主に聞く。

---

### Task 3: ウィジェット設定画面の説明を、iOS で実際にできることにそろえる

**Files:**
- Create: `apps/native/src/lib/widget-guide.ts`
- Modify: `apps/native/src/app/widgets.tsx:263-271`（画面上部の説明 2 つ）、`apps/native/src/app/widgets.tsx:304-312`（表示枠ごとの説明）
- Test: `tests/native-widget-guide.test.ts`

**Interfaces:**
- Produces:
  - `widgetGuide(platform: "ios" | "android"): { intro: string; placement: string | null }`
  - `widgetKindNote(platform: "ios" | "android", kind: WidgetSlot["kind"]): string`（`WidgetSlot` は `packages/api/src/mobile.ts`）
  - `widgets.tsx` は `Platform.OS === "ios" ? "ios" : "android"` を渡す。

- [ ] **Step 1: 失敗するテストを書く**

`tests/native-widget-guide.test.ts`:
- `android keeps today's wording`: `widgetGuide("android").intro` が、今の `widgets.tsx` の 1 つ目の説明文と Android だけの 1 文をつないだものと完全に一致する。`placement` は今の Android だけの 2 つ目の説明文と完全に一致する。`widgetKindNote("android", kind)` が `calendar` / `notes` で今の文と、`project` と `mine` でどちらも今のタスク一覧の文と完全に一致する（今の文は `widgets.tsx` から写す）。
- `ios only describes what the iOS widget does`: `widgetGuide("ios").intro` に「チェック」「矢印」「ホーム画面に追加」を含まない。「ウィジェットを編集」を含む。`placement` は `null`。
- `ios kind notes match widgets.ios.tsx`: `widgetKindNote("ios", "calendar")` は「大きいサイズ」を含む。`project`・`mine`・`notes` は「2件」と「3件」を含む。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `bunx vitest run tests/native-widget-guide.test.ts`
Expected: FAIL（`widget-guide` が無い）

- [ ] **Step 3: `widget-guide.ts` を書き、`widgets.tsx` から使う**

Android の文は、今の `widgets.tsx` の文字列をそのまま移す。iOS の文は次のとおり（`widgets.ios.tsx` の表示に合わせてある: 小は 2 件、中・大は 3 件、カレンダーは大だけ、押すとウィジェット設定が開く）。
- `intro`: 「表示枠を設定して保存すると、下のプレビューとホーム画面に反映されます。ホーム画面を長押しして「編集」→「ウィジェットを追加」からコトセトを追加し、ウィジェットを長押しして「ウィジェットを編集」で表示枠を選んでください。ウィジェットを押すと、この画面が開きます。」
- `calendar`: 「カレンダーは大きいサイズで表示します。タスクのある日は丸印で表示します。」
- `project` と `mine`: 「タスク一覧は、小さいサイズで2件、中・大のサイズで3件まで表示します。」
- `notes`: 「メモ一覧は、小さいサイズで2件、中・大のサイズで3件まで表示します。更新が新しい順に表示します。」

`widgets.tsx` の表示枠ごとの説明は、今は Android だけだが、iOS でも出す。

- [ ] **Step 4: テストが通ることを確かめる**

Run: `bunx vitest run tests/native-widget-guide.test.ts tests/native-widget-android.test.ts tests/native-widget-navigation.test.ts`
Expected: PASS

- [ ] **Step 5: シミュレーターで画面を確かめる**

ウィジェット設定画面を撮り、`output/ios-parity/2026-10-29/after/widgets-light.png` に残す。

- [ ] **Step 6: コミットする**

```bash
git add apps/native/src/lib/widget-guide.ts apps/native/src/app/widgets.tsx tests/native-widget-guide.test.ts
git commit -m "fix: iOS のウィジェット設定画面に、iOS のウィジェットでできることだけを書く"
```

---

### Task 4: 一覧のずれを 1 つずつ直す

**Files:** `differences.md` の各行で決まる。直すのは `apps/native/src/` の共通コードか `app.json`。

**Interfaces:**
- Consumes: Task 2 の `differences.md`

各行について、次を繰り返す。1 行（または同じ原因の数行）ごとに 1 コミット。

- [ ] **Step 1: 直し方を決める**

iOS だけを変えたいときは `Platform.OS === "ios"`（または `Platform.select`）で分ける。両方の OS で正しくなる直し方なら分けなくてよいが、Android の結果が変わらないことを Step 3 で確かめる。

- [ ] **Step 2: 判断を伴う修正はテストから書く**

分岐や計算（余白の量、キーボードの扱い、表示する・しないの判断）を変える場合は、`tests/native-keyboard-layout.test.ts` と同じ書き方（`vi.mock("react-native")` で `Platform.OS` を `ios` / `android` に切り替える）で、両方の OS の結果を固定するテストを先に書き、失敗を確かめてから直す。見た目だけの修正（スタイルの値）は、Step 4 の前後の写真で確かめる。

- [ ] **Step 3: Android が変わらないことを確かめる**

Run: `bunx vitest run tests/native-*.test.ts`
Expected: PASS。スタイルを OS で分けずに変えた場合は、Android の画面でも確かめる（Android の環境が無ければ、変えていないことをコードで示し、PR に書く）。

- [ ] **Step 4: シミュレーターで直ったことを確かめる**

直した画面を撮り、`after/<画面>-<light|dark>.png` に残す。`differences.md` の行に「直した（コミット）」を書く。

- [ ] **Step 5: コミットする**

`fix: iOS で<画面>の<違い>を直す` の形で、変えたファイルだけを `git add` する。

---

### Task 5: 全体を確かめて PR を作る

**Files:**
- Modify: `docs/STATUS.md`（今回の確認の結果を、既存の書き方で足す）

- [ ] **Step 1: 全体の検証を通す**

Run（ルートで）: `bun run ci:build`
Expected: Lint・型検査・Web/Worker ビルド・ネイティブの書き出し・テストがすべて成功する。

- [ ] **Step 2: シミュレーターで最後の通し確認をする**

`bunx expo run:ios` で入れ直し、タスクの作成・完了・編集、チャットの投稿、ビューの切り替え、設定の変更ができることを確かめる。

- [ ] **Step 3: `docs/STATUS.md` を更新してコミットする**

確認したこと（シミュレーターの機種、通った検証、未確認のこと: 実機、Google ログイン、通知の実配信、署名）を書く。

```bash
git add docs/STATUS.md
git commit -m "docs: iOS シミュレーターでの確認の結果を残す"
```

- [ ] **Step 4: レビューして push し、PR を作る**

リポジトリの `CLAUDE.md` の流れに従う。`/code-review` で指摘に対応してから `git push -u origin feat/ios-app`、`gh pr create`（説明は日本語。`differences.md` の要点、直した・直さなかった違い、実行したテストと結果、未確認のことを書く）。PR を作ったら Auto-fix を入れ、`~/.claude/scripts/wait-pr-reviews.sh <PR番号> tachi-hideki-crelo/kotoseto` を裏で動かす。
