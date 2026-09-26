# コトセト / Kotoseto

表示名は「コトセト」、英字表記は「Kotoseto」です。画面・ブラウザーのタイトル・PWA・Google OAuth同意画面で同じ名前を使います。

コピーは「やることが整う。毎日が進む。」です。アイコンは整列した3枚のカードとチェックで、仕事の整理と完了を表します。背景は深緑 `#30473d`、カードは生成り `#f7f5ef` と淡い緑 `#d3dfa6` です。

## アイコン

原本は `apps/web/public/kotoseto-icon.svg` です。外部フォントや画像に依存しません。

```sh
node scripts/render-icons.mjs
```

Chromeで180px（Appleホーム画面用）、192px・512px（PWA用）、背景を塗り切った512px（Androidなどのmaskable用）を生成します。Expo版には1024pxの正方形アイコン、透明なAndroidアダプティブアイコン前景、起動画面画像も生成します。重要な図形は中央の安全領域に収めています。原本を変更したらPNGを再生成し、本番ビルドに含めてください。

旧アイコンURLの `icon.svg`、`icon-180.png`、`icon-192.png`、`icon-512.png`、`logo.png` にも同じ新デザインを出力します。古いページやインストール済みPWAから参照されてもリンクを切らさないためです。新しい画面・マニフェストは `kotoseto-icon` のファイルを参照します。

## 継続する識別子

公開URLは `https://taskroom.crelo1119.workers.dev` です。既存のCloudflare Worker・D1・R2の名前、内部パッケージ名、Cookie・端末キャッシュのキーには旧名の `taskroom` を維持します。表示名の変更に伴って、保存データの移行や認証情報の再発行は行いません。

Google Cloudの管理用プロジェクト名 `Taskroom` とOAuthクライアント名 `Taskroom Web` は内部の識別用です。ユーザー向けのGoogle Authブランディングには「コトセト」と新アイコンを設定しました。
