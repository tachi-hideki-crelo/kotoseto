import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { viewDragHint } from "../apps/web/src/components/ViewGrid";

describe("web view drag preview", () => {
  it("says what letting go will do", () => {
    expect(viewDragHint(true, false)).toBe(
      "矢印キーで移動先を選び、Enter で確定",
    );
    expect(viewDragHint(false, false)).toBe(
      "置きたい位置まで動かして、離してください",
    );
    expect(viewDragHint(false, true)).toBe("離すと、この位置に決まります");
    // Editing turned off mid-drag: the saved order stays.
    expect(viewDragHint(false, true, true)).toBe(
      "いまは並び替えできません。離すと元の並びのままです",
    );
  });

  it("moves the panels while dragging instead of marking a target", () => {
    const grid = readFileSync("apps/web/src/components/ViewGrid.tsx", "utf8");
    expect(grid).toContain("liveDropIndex(point, others)");
    expect(grid).toContain("{displayed.map((view) => children(view))}");
    const css = readFileSync("apps/web/src/index.css", "utf8");
    expect(css).not.toContain("ここに移動");
    expect(css).not.toContain(".view-drop-");
  });
});
