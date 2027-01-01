# パソコンにアプリとして入れるボタン 設計書

- 作成日: 2027-01-01（持ち主が承認）
- 対象: Web の設定画面と使い方ページ
- きっかけ: [Publickey の記事](https://www.publickey1.jp/blog/26/webweb_install_apichromeedge.html)（Web Install API が Chrome と Edge に入った）

## 目的

コトセトをタブに埋もれさせず、専用の窓ですぐ開けるようにする。

## 決定事項

| 論点 | 決定 |
|---|---|
| 場所 | 設定の「表示とタスク」の最後に「パソコンにアプリとして入れる」の行を足す。ログイン画面・ホームには出さず、自動の案内もしない |
| 押したとき | ブラウザの確認画面が出る。入れ終わったら一言伝え、取り消しには何も表示しない。失敗したら、ブラウザのメニューから入れる方法を案内する |
| 行を出さないとき | 非対応のブラウザ、すでにアプリの窓で開いているとき、Android（専用アプリがある） |
| 使い方ページ | Chrome・Edge・Mac の Safari での入れ方を載せる |
| マニフェスト | `id: "/"` を足す |
| サーバー・DB | 変更しない |

## 作り方の比較

- **`navigator.install()` を自前のボタンから呼ぶ（採用）**: 見た目がほかの行とそろい、取り消しと失敗を見分けられる。
- `<install>` 要素: 見た目をブラウザが決めるので、ほかの行とそろわない。
- `beforeinstallprompt`: Android でも使えるが、ボタンを出せる時機がブラウザ任せになる。

## 確かめた事実

- PC 版の Chrome・Edge 158 以降で、既定で使える（[Edge のブログ](https://blogs.windows.com/msedgedev/2026/12/10/making-the-web-a-better-place-to-discover-and-install-apps/)）。Android は[後日対応](https://chromestatus.com/feature/5183481574850560)、Safari と Firefox は非対応。
- 引数なしの `navigator.install()` は、マニフェストに `id` が無いと `DataError` になる。Chrome 159 で、`id: "/"` を足すとこのエラーが消えることを確かめた。
- `id` が無いときの既定値は `start_url`（`/`）なので、`id: "/"` にしても、入れてあるアプリは同じものとして扱われる。
- 利用者が取り消すと `AbortError` になる（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/install)）。
