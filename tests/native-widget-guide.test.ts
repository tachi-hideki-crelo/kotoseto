import { describe, expect, it } from "vitest";
import {
  widgetGuide,
  widgetKindNote,
} from "../apps/native/src/lib/widget-guide";

describe("widget guide", () => {
  it("android keeps today's wording", () => {
    expect(widgetGuide("android")).toEqual({
      intro:
        "表示枠を設定して保存すると、下のプレビューとホーム画面に反映されます。チェックでタスクを完了でき、タスク名を押すとそのタスクの詳細が開きます。カレンダーの矢印で月を切り替えられます。月の見出しを押すとアプリのカレンダーが開きます。「ホーム画面に追加」から、設定した内容を確認して追加できます。",
      placement:
        "位置を移動するときは、長押ししたままドラッグしてください。指を離してサイズ変更の枠が出たら、枠外を押してからもう一度長押しして移動します。選択や移動の操作はホーム画面の仕様によって異なります。",
    });
    expect(widgetKindNote("android", "calendar")).toBe(
      "カレンダーは2×2から追加・サイズ変更できます。タスクのある日は丸印で表示し、日付を押すとその日のタスクを開きます。",
    );
    expect(widgetKindNote("android", "notes")).toBe(
      "メモ一覧は2×2から追加・サイズ変更できます。更新が新しい順に表示し、メモを押すとそのメモを開きます。",
    );
    for (const kind of ["project", "mine"] as const)
      expect(widgetKindNote("android", kind)).toBe(
        "タスク一覧は2×2から追加・サイズ変更できます。",
      );
  });

  it("ios only describes what the iOS widget does", () => {
    const guide = widgetGuide("ios");
    for (const word of ["チェック", "矢印", "ホーム画面に追加"])
      expect(guide.intro).not.toContain(word);
    expect(guide.intro).toContain("ウィジェットを編集");
    expect(guide.placement).toBeNull();
  });

  it("ios kind notes match widgets.ios.tsx", () => {
    expect(widgetKindNote("ios", "calendar")).toContain("大きいサイズ");
    for (const kind of ["project", "mine", "notes"] as const) {
      expect(widgetKindNote("ios", kind)).toContain("2件");
      expect(widgetKindNote("ios", kind)).toContain("3件");
    }
  });
});
