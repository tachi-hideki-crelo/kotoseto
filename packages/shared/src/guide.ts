// Copy for the first-run welcome guide, shared by the web app and the native
// app. Only the line that says where to create a project differs.
export type GuidePlatform = "web" | "mobile";
export interface WelcomeCard {
  id: "welcome" | "projects" | "tasks" | "chat";
  title: string;
  body: string[];
}

export function welcomeCards(platform: GuidePlatform): WelcomeCard[] {
  return [
    {
      id: "welcome",
      title: "コトセトへようこそ",
      body: ["仕事ごとに、タスクと会話をひとつの場所にまとめられます。"],
    },
    {
      id: "projects",
      title: "プロジェクト",
      body: [
        "仕事やチームごとにプロジェクトを作ります。",
        platform === "web"
          ? "左のメニューの「プロジェクト」の＋から作れます。"
          : "ホームの上の「＋ 作成」から作れます。",
        "メンバーを招待すると、一緒にタスクとチャットを使えます。参加している人だけが見られます。",
      ],
    },
    {
      id: "tasks",
      title: "タスクとビュー",
      body: [
        "タスクを追加して、期限・担当者・優先度を決めます。",
        "一覧・カレンダー・ボード・タイムラインで見られます。ビューの並びは、あなただけのものです。",
      ],
    },
    {
      id: "chat",
      title: "チャットとメモ",
      body: [
        "プロジェクトごとに会話でき、メッセージからタスクを作れます。",
        "メモは自分だけが見られます。",
        "使い方は「設定」の「使い方ガイド」で、いつでも確かめられます。",
      ],
    },
  ];
}
