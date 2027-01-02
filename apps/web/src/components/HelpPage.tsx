import { type ReactNode, useEffect } from "react";
import LegalLinks from "./LegalLinks";

// The public usage guide (/help). It opens without signing in, from the web
// and app settings (使い方ガイド). It shares the legal pages' look but not
// their component, which the support page work also changes.
const SECTIONS = [
  ["start", "はじめかた"],
  ["projects", "プロジェクトと招待"],
  ["tasks", "タスクとビュー"],
  ["chat", "チャットとメモ"],
  ["notifications", "通知・ウィジェット・連携"],
  ["faq", "よくある質問"],
  ["support", "それでも解決しないときは"],
] as const;
type SectionId = (typeof SECTIONS)[number][0];

function Section({ id, children }: { id: SectionId; children: ReactNode }) {
  const title = SECTIONS.find(([key]) => key === id)?.[1];
  return (
    <section id={id} className="help-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
function Question({
  question,
  children,
}: {
  question: string;
  children: ReactNode;
}) {
  return (
    <details className="help-faq">
      <summary>{question}</summary>
      {children}
    </details>
  );
}

export function HelpPage() {
  // The page renders after load, so the browser cannot jump to #faq itself.
  useEffect(() => {
    if (location.hash)
      // Not decoded: the ids are ASCII, and a malformed hash would throw.
      document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, []);
  useEffect(() => {
    const previous = document.title;
    document.title = "コトセトの使い方 — コトセト";
    return () => {
      document.title = previous;
    };
  }, []);
  return (
    <main className="legal-page">
      <article className="legal-document help-document">
        <a className="legal-back" href="/">
          コトセトに戻る
        </a>
        <h1>コトセトの使い方</h1>
        <p>
          コトセトは、仕事ごとにタスクと会話をひとつの場所にまとめるアプリです。Web
          と iPhone・Android のアプリで、同じアカウントを使えます。
        </p>
        <nav className="help-toc" aria-label="目次">
          <ol>
            {SECTIONS.map(([id, title]) => (
              <li key={id}>
                <a href={`#${id}`}>{title}</a>
              </li>
            ))}
          </ol>
        </nav>

        <Section id="start">
          <h3>登録とログイン</h3>
          <p>
            ログイン画面の「新規登録」から、Google
            かメールアドレスで登録できます。新しくログインするときは、どの方法でも、メールに届いた6桁の確認コードを入力します。
          </p>
          <h3>最初のプロジェクトを作る</h3>
          <ul>
            <li>
              Web:
              左のメニューの「プロジェクト」の＋か、ホームの「プロジェクトを作成」を押します。
            </li>
            <li>アプリ: ホームの上の「＋ 作成」を押します。</li>
          </ul>
          <p>
            まずは自分のタスクを入れて使い始め、あとからメンバーを招待できます。招待されて参加した場合は、招待されたプロジェクトがすぐに表示されます。
          </p>
          <h3 id="install">パソコンにアプリとして入れる</h3>
          <p>専用の窓で、タブを探さずに開けるようになります。</p>
          <ul>
            <li>
              Chrome・Edge:
              「設定」の「パソコンにアプリとして入れる」を押します。この項目が無いときは、ブラウザのメニューから入れます。Chrome
              は「キャスト、保存、共有」、Edge
              は「その他のツール」の「アプリ」の中にあります。
            </li>
            <li>
              Mac の Safari（macOS Sonoma 14 以降）:
              メニューバーの「ファイル」→「Dockに追加」を押します。
            </li>
          </ul>
          <p>
            入れたあとは、パソコンの検索欄で「コトセト」と検索すると開けます（Mac
            は ⌘ + スペース、Windows はスタートメニュー）。Mac では、Finder
            の「移動」→「ホーム」の中の「アプリケーション」フォルダ（Chrome
            なら、その中の「Chrome
            Apps」）に入ります。別々のブラウザで入れると、アプリも別々にできます。
          </p>
        </Section>

        <Section id="projects">
          <h3>プロジェクトの設定</h3>
          <p>
            プロジェクトを開いて「プロジェクトの設定」を押すと、名前・絵文字・説明・プロジェクトカラーを変えられます。絵文字は、分類から選ぶか、「かいもの」のような言葉で探せます。プロジェクトのタスクとチャットは、参加している人だけが見られます。
          </p>
          <h3>メンバーを招待する</h3>
          <ul>
            <li>
              「プロジェクトの設定」で、招待するメールアドレスを入れて「招待メールを送信」を押します。「ともだちリストから選ぶ」で、ともだちリストに登録した人から選ぶこともできます。
            </li>
            <li>
              「招待リンク」をコピーして、チャットなどで送ることもできます。
            </li>
            <li>招待は7日間有効で、1つの招待で参加できるのは1人だけです。</li>
          </ul>
          <h3>ともだちリスト</h3>
          <p>
            「設定」の「ともだちリスト」で、一緒に使う人の管理と、届いたプロジェクトの招待の確認ができます。
          </p>
          <h3>ホストとメンバー</h3>
          <ul>
            <li>
              プロジェクトを作った人がホストです。ホストは、設定の変更、招待、メンバーの管理、プロジェクトの削除ができます。
            </li>
            <li>
              ホストは「ホストを譲る」で、ほかのメンバーにホストを渡せます。
            </li>
            <li>
              メンバーは「プロジェクトから退出」で、いつでも抜けられます。
            </li>
          </ul>
        </Section>

        <Section id="tasks">
          <h3>タスクを追加する</h3>
          <p>
            「タスクを追加」から、タスク名・期限・担当者・優先度・説明・添付を入れます。途中までの入力は「下書きに保存」で残せます。
          </p>
          <h3>カテゴリ</h3>
          <ul>
            <li>
              「デザイン」「買い物」のようなカテゴリを自分たちで作り、絵文字を付けて、タスクを見分けられます。1つのタスクに3つまで付けられます。
            </li>
            <li>
              タスクの入力画面の「新しく作る」か、「プロジェクトの設定」の「カテゴリ」で作ります。名前・絵文字・色・並び順は、あとから変えられます。
            </li>
            <li>
              カテゴリはプロジェクトごとに作り、参加者全員で共有します。「ほかのプロジェクトからコピー」で、同じものをまとめて用意できます。
            </li>
            <li>
              一覧では、1つなら絵文字と名前、2つ以上なら絵文字だけを表示します。
            </li>
            <li>
              削除できるのはホストだけです。削除してもタスクは消えず、そのカテゴリだけが外れます。
            </li>
          </ul>
          <h3>ビュー</h3>
          <ul>
            <li>
              同じタスクを、一覧・カレンダー・ボード・タイムラインのビューで見られます。どのビューで変えても、すべてのビューに反映されます。
            </li>
            <li>
              「ビューを追加」でビューを増やし、ビューごとに絞り込みや並び替えを決められます。
            </li>
            <li>
              ビューの設定の「カテゴリ」で、選んだカテゴリのどれかが付いたタスクだけを表示できます。ほかのプロジェクトの同じ名前のカテゴリも、まとめて選ばれます。
            </li>
            <li>
              ビューの並びはあなただけのもので、PC
              とスマホで別々に保存されます。
            </li>
          </ul>
          <h3>タスクの概要</h3>
          <p>
            今日が期限・期限切れなどの件数を、カードで確かめられます。カードを押すと、当てはまるタスクが開きます。
          </p>
          <h3>定期タスク</h3>
          <p>
            タスクを追加するときに「定期タスクにする」を選ぶと、決まった間隔でタスクが自動で追加されます。「設定」の「定期タスクの管理」で、確認・停止・削除ができます。
          </p>
          <h3>過去のタスク</h3>
          <p>完了したタスクは「過去のタスク」で見返せます。</p>
        </Section>

        <Section id="chat">
          <h3>チャット</h3>
          <ul>
            <li>
              プロジェクトごとにチャットがあり、参加している人と会話できます。
            </li>
            <li>
              「@」で人を選ぶと、その人にお知らせが届きます（メンション）。
            </li>
            <li>「スレッドで返信」で、話題ごとにまとめて返信できます。</li>
            <li>
              メッセージの「タスクにする」で、その内容からタスクを作れます。
            </li>
            <li>
              困ったメッセージは「このメッセージの通報・ブロック」から、運営者への通報や、相手のブロックができます。
            </li>
          </ul>
          <h3>メモ</h3>
          <p>
            メモは自分だけが見られます。「タスクに変換」でタスクにしたり、「ダウンロード」でまとめて保存したりできます。
          </p>
        </Section>

        <Section id="notifications">
          <h3>通知</h3>
          <p>
            担当になったタスク、メンション、期限などのお知らせが、ベルのアイコン（通知）に届きます。アプリでは「設定」の「プッシュ通知」をオンにすると、スマホにも届きます。
          </p>
          <h3>ホーム画面のウィジェット（アプリ）</h3>
          <ul>
            <li>
              iPhone:
              ホーム画面を長押しして「編集」→「ウィジェットを追加」からコトセトを追加し、ウィジェットを長押しして「ウィジェットを編集」で表示枠を選びます。
            </li>
            <li>
              Android:
              アプリの「マイページ」→「ウィジェット設定」で表示枠を設定し、「ホーム画面に追加」から追加します。
            </li>
          </ul>
          <h3>Googleカレンダー連携</h3>
          <p>
            「設定」の「Googleカレンダー連携」で、期限のあるタスクを Google
            カレンダーに自動で反映できます。
          </p>
        </Section>

        <Section id="faq">
          <Question question="招待リンクが使えません">
            <p>
              招待の有効期限（7日間）が切れているか、すでにほかの人が使った可能性があります。ホストに、新しい招待を送ってもらってください。
            </p>
          </Question>
          <Question question="添付が開けなくなりました">
            <p>
              チャットの添付は投稿から7日後、タスクの添付はタスクの完了から7日後に開けなくなり、そのあと削除されます。残したいファイルは、期限の前に保存してください。
            </p>
          </Question>
          <Question question="添付の容量がいっぱいになりました">
            <p>
              添付の容量は、プロジェクトのホストごとに、ホストのプロジェクトの合計で数えます（メンバーが上げた添付も含みます）。「設定」の「添付の容量」で使っている量を確かめられます。
            </p>
          </Question>
          <Question question="オフラインのときに編集できません">
            <p>
              インターネットにつながっていないときは、前に読み込んだ内容を見ることだけができます。つながると、また編集できます。
            </p>
          </Question>
          <Question question="完了したタスクが見えなくなりました">
            <p>
              「設定」の「完了したタスクの表示」で、完了したタスクを隠すタイミングを選べます。隠れたタスクは「過去のタスク」で見られます。
            </p>
          </Question>
          <Question question="通知が届きません">
            <p>
              アプリの「設定」の「プッシュ通知」がオンになっているか、スマホの設定でコトセトの通知が許可されているかを確かめてください。
            </p>
          </Question>
          <Question question="スマホと PC でビューの並びが違います">
            <p>
              ビューの並びは、画面の広さに合わせて、PC
              とスマホで別々に保存しています。それぞれで並べ替えてください。
            </p>
          </Question>
          <Question question="退会したい">
            <p>
              「設定」の「退会」から手続きできます。詳しくは
              <a href="/account-deletion">退会について</a>
              をご覧ください。
            </p>
          </Question>
        </Section>

        <Section id="support">
          <p>
            <a href="/support">お問い合わせ</a>
            から、不具合の報告やご要望を送れます。
          </p>
          <p>
            <a href="/?guide=welcome">はじめの説明をもう一度見る</a>
          </p>
        </Section>

        <LegalLinks />
      </article>
    </main>
  );
}
