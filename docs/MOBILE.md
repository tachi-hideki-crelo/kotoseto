# Expoアプリ・プッシュ通知・ウィジェット

## 構成

`apps/native` はExpo SDK 58のアプリです。APIはWeb版と同じWorkerを使い、ウィジェット用の設定と読取結果は認証済みユーザーの参加プロジェクトだけから作ります。設定は4つの表示枠ごとにサーバーへ保存し、端末間で同期します。AndroidはGlanceの4種類、iOSはWidgetKitの表示枠選択で同じ設定を表示します。

チャットの本文は、プロジェクト内の過去の投稿まで2文字以上で検索できます。検索結果は新しい順に最大50件で、オフライン中は検索しません。

ウィジェットはアプリの同期時に取得したタスクを端末内へ保存します。Androidではチェックによる完了操作とカレンダーの月切り替え時、そして約1時間ごとの自動更新でも、WorkManagerのバックグラウンド処理でAPIと通信します（下の「Androidウィジェットの自動更新」）。タップ処理は通信の完了を待たず、進行中の状態を先に表示します。iOSは自動では通信せず、アプリの同期だけで更新します。最終更新時刻はアプリの設定画面で確認でき、通常はホーム画面には表示しません。最後に取得できてから（アプリの同期か、Androidのウィジェットの自動更新と操作のあとの取り直し）24時間を過ぎたデータは、「12/30 18:30 時点」のように同期の時刻を添えて表示し続け、7日を過ぎるとウィジェットの次回更新時に非表示にします。通信の失敗やタスク1件の権限エラーでは、保存済みの内容を消しません。Androidのホーム画面更新時刻はOSが決めるため、期限時刻ぴったりの消去は保証できません。ログアウトとアカウント変更では、端末内のウィジェット用データを消去します。ログインが無効になっただけのときは、ウィジェットを置いていて鍵を持つAndroidでは消さず、鍵での更新をすぐ1回試して、サーバーが断ったら消します。ウィジェットを置いていない端末や、鍵の無い端末（iOSなど）では、その場で消去します。完全オフラインの端末には、権限剥奪を即時に伝えられません。

プッシュ通知は端末で明示的にオンにした場合だけ登録します。本文は「タスクが割り当てられました」などの一般的な文言で、タスク名・チャット本文・添付名をExpoへ送信しません。配信時にも有効なセッションとプロジェクト参加権限を確認します。送信チケットと配信レシートを保存し、`DeviceNotRegistered` の端末を除外します。送信後に通信が切れて受付結果が不明な場合は、二重表示を避けるため自動再送しません。この場合、画面内通知は残ります。画面内通知が正本で、プッシュは補助的な通知です。

## Androidウィジェットの表示と追加

表示枠ごとに、保存済みの内容をアプリ内でプレビューします。Androidのホーム画面には、薄いラベンダーの不透明な背景と濃い文字でタスクまたは月間カレンダーを表示します。表示枠番号・期間・担当はウィジェット上に表示しません。同期の時刻は、最後に取得できてから24時間を過ぎたときだけ表示します。これらはアプリの設定項目として確認できます。

Androidのタスク一覧・カレンダーとも既定2×2です。保存した種類に応じて各表示枠のプロバイダー定義を切り替え、最小リサイズ寸法はどちらも110dpに設定します。Android 9以降の[プロバイダー情報更新API](https://developer.android.com/reference/android/appwidget/AppWidgetManager#updateAppWidgetProviderInfo(android.content.ComponentName,%20java.lang.String))を利用します。実際のセルへの換算はホームアプリに依存します。2×2では文字と日付セルを小さくし、4×4などへ広げると文字と余白が大きくなります。最小セルの解釈と設置サイズはホームアプリが決定します。

カレンダーは月曜始まりで月初から月末までの4〜6週を表示します。今日の日付を強調し、条件に合う未完了タスクがある日には丸印を1つ表示します。タスクの本文と件数は表示しません。Androidで月を切り替えた場合は選択月の全日を対象にし、担当・優先度・プロジェクト条件は保持します。月間の件数集計はタスク一覧の20件制限と独立し、日本時間の日付で集計します。iOSは大きいサイズに月間カレンダーを表示します。

Android 15以降では、[Glanceの生成プレビュー](https://developer.android.com/develop/ui/compose/glance/generated-previews)を使い、ホーム画面のウィジェット選択画面にも保存した内容を反映します。OSによる生成回数制限があるため、短時間に繰り返し変更した場合は更新が遅れることがあります。その間は古い内容を残さず、表示枠番号のある案内用プレビューを表示し、遅延処理で再試行します。古いOS向けにも表示枠番号が異なる静的プレビューを用意しています。

アプリ内の各表示枠にある「保存してホーム画面に追加」からは、保存後の内容を確認して直接追加できます。追加に非対応のホームアプリでは、ウィジェット一覧から該当する表示枠を選ぶ案内を表示します。表示枠のプレビューはアプリの再同期でも更新し、ログアウト・アカウント変更・認証失効時とキャッシュ期限後の整理ではOSに保存した生成プレビューも消去します。OSの実行タイミングにより、期限時刻ぴったりの消去は保証できません。

## EASの準備

`apps/native/eas.json` の `preview` はAndroid内部配布APK用です。Expoの専用Organizationは `kotoseto`、EASプロジェクトIDは `9cef096c-a98c-47af-aa48-a0cae4863550` です。EASのコマンドは `apps/native` から実行します。認証情報や署名鍵をGitへ追加しません。

期限の日付をカレンダーから選ぶ機能、ウィジェットのチェック表示・タップ先・月切り替えの修正、PC版に合わせた配色を含む[署名付き内部配布APKのビルド](https://expo.dev/accounts/kotoseto/projects/kotoseto/builds/b2a196b3-0165-46c2-b11c-8a9c797b58b0)は2026-10-11に成功しています。バージョンは `0.1.5`、Android versionCodeは `6` です。Android端末のブラウザで[更新APKをダウンロード](https://expo.dev/artifacts/eas/-PQgqGZcLrqeYFL4d5gzwcBUG74ZmbpQHisELykmdN8.apk)し、ダウンロードしたファイルを開いて既存アプリへ更新インストールします。前回のAPKと署名証明書が一致することと、4枠それぞれのタスク・カレンダーの2×2定義、不透明背景、更新用の非公開FileProvider、日付選択・タップ処理・配色がAPKに含まれることを確認しています。AndroidのJUnitテスト5件とJSの179件、Lint、型チェック、Android／iOSの書き出し、PCとスマホ幅での画面確認を行っています。検証記録は `output/date-and-summary/2026-10-11/verification.json` です。実機での表示・インストール動作は別途確認が必要です。0.1.3からはアプリ内の更新案内でも更新でき、それ以前の版では手動でAPKを開きます。初回はブラウザからのインストールを許可する必要がある場合があります。ダウンロード期限が過ぎた場合は再ビルドします。

Android端末では、上記リンクを開いてAPKを保存し、通知欄または「ファイル」アプリのダウンロードから開きます。「この提供元のアプリを許可」を求められたら、開いたブラウザまたは「ファイル」アプリに一時的に許可してインストールします。インストール後は同じ設定をオフに戻せます。アプリを起動してGoogleログインし、ウィジェット設定で「保存して反映」を押すと選択画面と設置済みウィジェットを更新します。「保存してホーム画面に追加」から設定済みの枠を追加するか、ホーム画面の空き場所を長押しして「ウィジェット」からコトセトを追加します。アプリで設定を保存し直すと、既存のカレンダーも2×2からサイズ変更できます。ホーム画面が旧サイズを保持する場合は追加し直してください。通知の実機確認時だけ、アプリ内のプッシュ設定とAndroidの通知許可をオンにします。

```sh
cd apps/native
bunx eas-cli@latest login
bunx eas-cli@latest build --platform android --profile preview
```

Firebaseの `Taskroom` にAndroidアプリ `dev.crelo.kotoseto` を登録し、Expo公式の [FCM v1手順](https://docs.expo.dev/push-notifications/fcm-credentials/) に沿って設定しました。`google-services.json` は公開用のプロジェクト識別子を含むアプリ構成ファイルとしてリポジトリに置きます。通知送信専用アカウント `kotoseto-fcm-sender` には `Firebase Cloud Messaging API 管理者` だけを付与し、秘密鍵JSONはEAS CredentialsのFCM v1欄へ登録しました。**秘密鍵はリポジトリへ追加せず、登録後に一時ダウンロードを削除しました。** FCMの設定とAPKビルドだけでは、実機への配信成功を示すものではありません。

iOSの内部配布にはApple Developer Programと登録端末が必要です。WidgetKitのコード生成とJavaScript書き出しだけでは実機確認になりません。

## iOSのApp Store向けビルド

`apps/native/eas.json` の `production` は、App Store（TestFlightを含む）向けのiOSビルド用です。Androidと同じく、この Mac で `eas build --local` を使ってビルドします。

`app.json` には、App Storeへ出すために次を入れています。

- `ios.buildNumber`: アップロードのたびに1つ上げます。同じ版（`version`）のまま、ビルド番号だけを上げて出し直せます。版を上げたときは `1` に戻せます。
- `ios.config.usesNonExemptEncryption: false`: 通信にHTTPSなど標準の暗号化だけを使うという申告です。これでアップロードのたびに暗号化の質問に答える必要がなくなります。独自の暗号化を足すときは見直します。
- `ios.privacyManifests`: ウィジェットとApp Group（`group.dev.crelo.kotoseto`）でデータを共有するUserDefaultsの使用理由（`CA92.1`、`1C8F.1`）。これが無いと、アップロード時に必要な理由の申告が足りないと指摘されます。

ウィジェットの拡張（`dev.crelo.kotoseto.ExpoWidgetsTarget`）の版とビルド番号は、`expo prebuild` がアプリと同じ値を書きます。 `ios.privacyManifests` はアプリの本体にしか入らないため、同じUserDefaultsを使う拡張には `apps/native/plugins/withWidgetPrivacyManifest.cjs` が同じ内容の `PrivacyInfo.xcprivacy` を入れます。このプラグインは `app.json` で `expo-widgets` より前に置きます（Xcodeのプロジェクトを変える処理は逆順に動くため、こうすると拡張ができたあとに動きます）。

### 初回の準備（持ち主）

Apple IDのパスワードと確認コード、証明書の中身はGitやチャットに書きません。入力はターミナルで持ち主が行います。

1. `brew install fastlane` で fastlane を入れます（`eas build --local` のiOSビルドが使います）。CocoaPodsは上の「iOSシミュレーターで動かす」と同じものを使います。
2. 証明書を用意します。

   ```sh
   cd apps/native
   bunx eas-cli@latest login
   bunx eas-cli@latest credentials --platform ios
   ```

   `production` を選び、Apple IDでログインすると、EASがApple Developerにアプリとウィジェットの拡張のバンドルID（App ID）を登録し、配布用の証明書、プロビジョニングプロファイル、App Groupの登録、通知用のキー（APNs）を作ってEASに保存します。通知はExpoの配信サービスを通して送るので、APNsのキーをEASに登録すればサーバー側の変更は要りません。
3. App Store Connect でアプリを登録します（名前「コトセト」、主言語は日本語、バンドルIDは `dev.crelo.kotoseto`）。バンドルIDは2.でApple Developerに登録されたものから選ぶので、2.より先には選べません。名前が使われている場合は、別の名前を決めます。

### ビルドと提出

iCloudの外のworktreeで、上の「iOSシミュレーターで動かす」と同じ環境変数（`LANG`、`LC_ALL`、`RUBYOPT`）を付けて実行します。

```sh
cd apps/native
bunx eas-cli@latest build --platform ios --profile production --local
bunx eas-cli@latest submit --platform ios --path <作られた.ipa>
```

提出したビルドは、App Store Connectの処理が終わるとTestFlightで配れます。

## iOSシミュレーターで動かす

署名なしでiOSシミュレーター向けにビルドし、ローカルのAPIとテスト用データにつないで確認します。本番のAPIとデータは使いません。

準備は次のとおりです。

- XcodeとiOSのシミュレーター（`xcodebuild -downloadPlatform iOS`）を入れる。
- [Homebrew](https://brew.sh/)を入れ、`brew install cocoapods` でCocoaPodsを入れる。macOS標準のRuby 2.6ではExpoのスクリプトが動かないため、`gem install` のCocoaPodsは使わない。
- ローカルのDBを用意する（`bun run db:migrate:local`、`bun run db:seed:local`）。

iCloudと同期するフォルダー（「デスクトップ」と「書類」をiCloudに保存している場合のDesktopなど）の中ではビルドできません。iCloudがビルド中の `.framework` に属性を付け、署名の手順が `resource fork, Finder information, or similar detritus not allowed` で止まります。同期の対象から外す設定や `.nosync` の名前でも直りません。iCloudの外にworktreeを作り、そこでビルドします。

```sh
git worktree add ~/Developer/kotoseto-ios <ブランチ名>
cd ~/Developer/kotoseto-ios && bun install
```

リポジトリのパスに日本語が含まれると、CocoaPodsがコマンドの出力を文字コード不明として扱い、React Nativeの `hermes-engine.podspec` が `incompatible character encodings` で止まります。`apps/native/scripts/cocoapods-utf8.rb` を `RUBYOPT` で読み込み、出力をUTF-8として扱います。CocoaPodsを使うコマンドは、次の環境変数を付けて実行します。

```sh
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
export RUBYOPT="-r$(git rev-parse --show-toplevel)/apps/native/scripts/cocoapods-utf8.rb"
```

別のターミナルで `bun run dev:server` を起動してから、ビルドしてシミュレーターで開きます。`ios/` は生成物のためコミットしません。設定は `app.json` とconfig pluginで変えます。

```sh
cd apps/native
bunx expo prebuild --platform ios --clean
EXPO_PUBLIC_API_ORIGIN=http://127.0.0.1:8787 bunx expo run:ios --device "iPhone 17"
```

Expo・React Native・CocoaPodsを更新したときは、次の3つが今も働くかをシミュレーターで確かめます。どれも型に無い内部の仕組みに頼っているためです。プラグイン以外の2つは、働かなくなっても落ちずに何もしなくなるだけなので、特に気づきにくくなります。

- `apps/native/scripts/cocoapods-utf8.rb`: `Pod::Executable` の読み込みを待って補正を差し込む。日本語のパスで `pod install` が通るか。
- `apps/native/plugins/withWidgetPrivacyManifest.cjs`: `expo-widgets` が作る拡張のターゲットとグループの名前（`ExpoWidgetsTarget`）と、Xcodeのプロジェクトを変える処理が逆順に動くことに頼る。CIでは実際の `expo prebuild` を動かさない（テストは生成済みのプロジェクトの写し `tests/fixtures/widget-extension.pbxproj` で確かめる）ので、`expo prebuild --platform ios` が通り、`ios/ExpoWidgetsTarget/PrivacyInfo.xcprivacy` ができて拡張のResourcesに入るか。
- `apps/native/src/lib/keyboard-safe-area.ts` の `useRevealFocusedInput`: `ScrollView` の `getNativeScrollRef` と `innerViewRef`、`TextInput.State.currentlyFocusedInput` を使う。タスクの編集画面で一番下の入力欄を押したとき、キーボードの上に見えるか。

Expo SDK 58からは、Xcode 27（iOS 27 SDK）でビルドできます。SDK 57以前は、iOS 27で起動しない・落ちるなどの問題があるため、Xcode 27でビルドしないでください。

SDK 58では、AndroidのリリースビルドでR8（コードの縮小）が標準で有効になりました。ウィジェットなどが実機で動くことを確かめるまでは、`app.json` の `expo-build-properties` の `android.enableMinifyInReleaseBuilds: false` で、これまでどおり無効にしています。

アプリはWeb版と違い、ローカルでもログインが必要です。ローカルのAPIは初期状態でGoogleとメールのログインが無効なので、確認用に次のローカル専用の設定を加えます。どちらもコミットせず、本番には使いません。

- `apps/server/.dev.vars` に `AUTH_EMAIL_ENABLED=true`、ダミーの `RESEND_API_KEY`、`AUTH_MAIL_FROM=noreply@example.test` を書き、メールでのログインを表示する。
- ローカルのD1に、新しいセッションを確認済みにするトリガーを作る。確認コードのメールは送られません。

```sh
cd apps/server
bunx wrangler d1 execute taskroom-local --local --config wrangler.dev.jsonc --command "CREATE TRIGGER IF NOT EXISTS local_sim_autoconfirm AFTER INSERT ON session BEGIN UPDATE session SET email_confirmed=1 WHERE id=NEW.id; END;"
```

このトリガーがあるローカルのDBでは、ログイン時のメール確認の流れを確かめられません。確認の流れを試すときや、確認が終わったら、トリガーを外します。

```sh
bunx wrangler d1 execute taskroom-local --local --config wrangler.dev.jsonc --command "DROP TRIGGER IF EXISTS local_sim_autoconfirm;"
```

テスト用データの `demo-owner`（`owner@example.test`）にはパスワードが無いため、`better-auth/crypto` の `hashPassword` で作ったハッシュを、ローカルのD1の `account` に `provider_id='credential'` で追加してからログインします。ログインすると、テスト用ワークスペース「Crelo チーム」のプロジェクトとタスクが表示されます。

## Android実機で確認すること

1. `preview` のAPKを端末へインストールし、GoogleログインでWeb版と同じプロジェクトとタスクが見えることを確認する。
2. 設定画面で表示枠1を自分のタスク、表示枠2をカレンダー、表示枠3をプロジェクト別に保存する。Android 15以降のウィジェット選択画面で設定内容のプレビューを確認し、ホーム画面へそれぞれ追加する。タスク一覧・カレンダーの2×2表示と拡大時の表示、月末・6週ある月の丸印、明るい壁紙・暗い壁紙の両方で不透明な背景と文字の読みやすさ、不要な条件・更新時刻が表示されないこととタップ先を確認する。アプリの「保存してホーム画面に追加」でも、正しい枠が追加されることを確認する。
3. タスクの期限や担当者を変更し、アプリを同期した後にウィジェットへ反映されることを確認する。別端末の設定変更も再同期後に反映されることを確認する。
4. アプリ内でプッシュをオンにして、別の参加者から割当・メンションを行う。通知をタップして対象画面へ移動し、二重配信がないことを確認する。
5. プロジェクトから参加者を削除し、そのアカウントで同期した後にウィジェットのタスクが消え、新しいプッシュが送られないことを確認する。ログアウト後も同様に確認する。

## 本番DBと運用

`0003_mobile.sql` は2026-09-27に既存D1へ適用済みです。適用前のSQLバックアップは `apps/server/.wrangler/backups/pre-mobile-2026-09-27.sql` に権限600で保存しました。個人情報・認証セッションを含むためGitへ追加しません。公開用トークンにはD1の変更権限がないため、DBマイグレーションは管理画面または認可済みCLIで事前適用し、検証してからGitHub ActionsのWorker公開を進めます。毎分のCronが画面内通知を作成し、プッシュを配信します。日次ジョブは無効なセッションの端末登録、古い配信記録、完了から1年を過ぎたタスクを整理します。Expo送信先へのHTTP失敗は本文やトークンを記録せず、イベント名と失敗分類をログへ残します。


## Androidウィジェットの自動更新

- **いつ:** ウィジェットが1つ以上置かれ、鍵があるときだけ、約1時間ごとに、通信できるときに更新します。間隔はサーバーの設定 `WIDGET_REFRESH_MINUTES`（30〜1440分）に従います。端末が休止している間（Doze）は、OSの都合で遅れます。ある表示枠を初めて置いたときは、すぐに1回更新します。
- **何を:** 置いてある表示枠だけを読みます。内容の時刻・24時間・7日の判定は、表示枠ごとです。切り替えて見ている別の月は取り直さず、切り替えから24時間で今月に戻します。
- **手動:** 24時間を過ぎた内容の下に出る「12/30 18:30 時点・タップで更新」（小さいサイズは「↻」）を押すと、アプリを開かずに更新します。鍵が無いときは、アプリを開きます。
- **失敗したとき:** 通信の失敗は、間を空けて2回までやり直します。サーバーのエラーは、次の回を待ちます。内容を消すのは、鍵を断られたとき（401）だけです。
- **止める:** ウィジェットをすべて外すか、ログアウトすると止まります。

## Androidウィジェットの操作と日付画面

タスクのチェックボックスを押すとアプリを起動せず完了できます。押した直後はチェックと「完了中…」を表示して再操作を止め、成功後はチェックと「完了」を約1分残してから一覧から取り除きます。表示を消す時刻はOSのバックグラウンド実行状況により遅れる場合があります。サーバーが今の内容を読んで状態だけを完了にします（`POST /api/native/widget/complete`）。同じ操作の再送は二重に処理しません。同時に別の変更があったときは上書きせず通知します。通信失敗時はチェックを外し、再試行の案内を表示します。成功前に共有データを完了扱いにはしません。タスク名はタスク詳細、見出しや余白は同じ表示条件のタスク一覧を開きます。

カレンダーの `‹` / `›` で前月・翌月へ切り替えます。選択した月と「読み込み中…」を先に表示し、古い通信結果が新しい月を上書きしないようにします。通常のアプリ同期でも選んだ月を保持し、表示条件やアカウントが変わった時には消去します。月の見出しや余白を押すと、同じ月・表示条件のアプリ内カレンダーを開きます。月別APIは表示枠のプロジェクト・担当・優先度と現在のメンバー権限で未完了タスクを数えます。日付は `kotoseto:///calendar-day?date=YYYY-MM-DD&slot=N` でアプリを開き、日別APIで50件ずつ読み込みます。「この日にタスクを追加」は選択日を期限に引き継ぎます。全プロジェクトの枠では追加先を選べます。

ウィジェットは、アプリのログインCookieではなく、専用の鍵で通信します（サーバー側は [OPERATIONS.md](OPERATIONS.md) の「ウィジェットの鍵」）。鍵はAndroid KeystoreでAES-GCM暗号化してnoBackup領域に保存し、アプリの画面側（JavaScript）には渡し直しません。送信先はコトセトのHTTPS APIの `/api/native/widget/*` だけに固定し、リダイレクト先へは送信しません。アプリは同期のあとに、鍵が無い・発行から1日以上たった・ログインし直した、のどれかのときだけ発行し直します。端末の識別番号を2つ持って交互に使うので、新しい鍵を保存し終えるまで前の鍵が使え、応答が途中で失われても内容は消えません。保存したあと、前の鍵をサーバーへ返します。鍵が無いか90日の期限が切れても、保存済みの内容は最後に取得できてから7日まで表示します（更新・チェック・月の切り替えは、アプリを開いて同期するまで使えません）。0.1.61までの版が保存したログインCookieは、新しい版が見つけた時点で消します。サーバーが鍵を拒否した場合（401）は、ウィジェットと選択画面のプレビューを消して再同期を案内します。

位置移動・長押し選択・サイズ変更モードはホームアプリの管理です。長押ししたまま移動し、指を離してサイズ変更モードになった場合は枠外で解除してもう一度長押しします。アプリからホームアプリの選択状態を変更するAPIはありません。アプリ側は余白にクリック操作を付けず、ホーム画面の操作を妨げないようにしています。

## Androidアプリ内の更新案内

起動時・アプリ復帰時・使用中15分ごとに `/api/native/release` を確認し、端末のversionCodeより新しいAPKだけ案内します。「更新する」でAPKをアプリ専用キャッシュに取得し、SHA-256・パッケージ名・versionCode・versionName・現在の署名証明書との一致を確認してAndroidのインストール確認を開きます。初回のインストール許可と更新の承認はAndroidの画面でユーザーが行います。配布APKの取得先とリダイレクトは確認済みのExpo/EAS CDNホストに限定し、ログインCookieは付けません。

新しい署名付きAPKの完成・検証後、次のコマンドで公開メタデータを生成します。

```sh
node scripts/create-native-release.mjs output/widget-fixes/2026-10-10/verification.json 'https://expo.dev/artifacts/eas/VERIFIED_PUBLIC_ARTIFACT.apk' output/widget-fixes/2026-10-10/android-release.json '今回の更新内容'
```

コトセト専用Cloudflare Worker `taskroom` のText変数 `ANDROID_RELEASE` へ生成されたJSONを登録すると、旧バージョンのアプリに案内が出ます。未完成のビルドや検証前のAPKは登録しません。再デプロイでは `keep_vars: true` によりダッシュボードで公開した情報を保持します。今後のリリースごとにversionCodeを増やし、完成したAPKでこの変数を更新します。0.1.3以降はアプリ内の更新案内からインストールできます。更新機能を導入する前のAPKからは、最初の更新だけAPKを手動でインストールします。

実機確認は別途必要です。2×2の6週カレンダー、月境界・連続で矢印を押した場合の選択月保持・月の見出しから同じ月のアプリカレンダーへの遷移・日付を押して新規追加・完了直後のチェック表示と他端末反映・オフライン時の未完了維持・ログアウト後のデータ消去・新しい検証済みAPKを使う更新通知とインストールを確認してください。

## アプリの見た目

PC版と同じ色定義を `apps/native/src/lib/theme.tsx` で管理し、端末のライト／ダーク設定に合わせます。ホーム、一覧、カレンダー、チャット、タスク編集、ビュー編集、ウィジェット設定、更新案内の背景・文字・カード・入力欄・ボタンへ適用しています。チャットは自分の投稿を右のミント色、ほかの投稿を左のカード色で表示します。Androidホーム画面のウィジェットは、壁紙に左右されない不透明な明るい背景を維持します。

## タスクの期限の日付選択

タスク編集の「期限（日付）」を押すと、月曜始まりのカレンダーで日付を選べます。月の移動・今日の選択・日付の解除に対応し、320px幅でも画面内に収まります。数字用キーボードは開きません。時間を指定している場合に日付を解除すると、時刻も解除します。オフラインなど編集できない状態では日付も変更できません。
