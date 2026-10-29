import type { WidgetSlot } from "@taskroom/api/mobile";

type WidgetPlatform = "ios" | "android";

const intro =
  "表示枠を設定して保存すると、下のプレビューとホーム画面に反映されます。";

// The iOS widget only displays the slot (widgets.ios.tsx): no check, no month
// arrows, and tapping it opens the widget settings screen.
export function widgetGuide(platform: WidgetPlatform): {
  intro: string;
  placement: string | null;
} {
  if (platform === "ios")
    return {
      intro: `${intro}ホーム画面を長押しして「編集」→「ウィジェットを追加」からコトセトを追加し、ウィジェットを長押しして「ウィジェットを編集」で表示枠を選んでください。ウィジェットを押すと、この画面が開きます。`,
      placement: null,
    };
  return {
    intro: `${intro}チェックでタスクを完了でき、タスク名を押すとそのタスクの詳細が開きます。カレンダーの矢印で月を切り替えられます。月の見出しを押すとアプリのカレンダーが開きます。「ホーム画面に追加」から、設定した内容を確認して追加できます。`,
    placement:
      "位置を移動するときは、長押ししたままドラッグしてください。指を離してサイズ変更の枠が出たら、枠外を押してからもう一度長押しして移動します。選択や移動の操作はホーム画面の仕様によって異なります。",
  };
}

export function widgetKindNote(
  platform: WidgetPlatform,
  kind: WidgetSlot["kind"],
): string {
  if (platform === "ios")
    return kind === "calendar"
      ? "カレンダーは大きいサイズで表示します。タスクのある日は丸印で表示します。"
      : kind === "notes"
        ? "メモ一覧は、小さいサイズで2件、中・大のサイズで3件まで表示します。更新が新しい順に表示します。"
        : "タスク一覧は、小さいサイズで2件、中・大のサイズで3件まで表示します。";
  return kind === "calendar"
    ? "カレンダーは2×2から追加・サイズ変更できます。タスクのある日は丸印で表示し、日付を押すとその日のタスクを開きます。"
    : kind === "notes"
      ? "メモ一覧は2×2から追加・サイズ変更できます。更新が新しい順に表示し、メモを押すとそのメモを開きます。"
      : "タスク一覧は2×2から追加・サイズ変更できます。";
}
