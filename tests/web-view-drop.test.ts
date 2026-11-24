import { describe, expect, it } from "vitest";
import { viewDropLabel } from "../apps/web/src/components/ViewGrid";
import { dropEdge } from "../apps/web/src/components/Views";

describe("web view drag preview", () => {
  it("names the panel and the side the dragged one will land on", () => {
    expect(viewDropLabel(null)).toBe("移動先のビューに重ねてください");
    expect(
      viewDropLabel({ id: "a", side: "before", axis: "column" }, "今日"),
    ).toBe("「今日」の上へ移動");
    expect(
      viewDropLabel({ id: "a", side: "after", axis: "column" }, "今日"),
    ).toBe("「今日」の下へ移動");
    expect(
      viewDropLabel({ id: "a", side: "before", axis: "row" }, "今日"),
    ).toBe("「今日」の左へ移動");
    expect(viewDropLabel({ id: "a", side: "after", axis: "row" }, "今日")).toBe(
      "「今日」の右へ移動",
    );
  });

  it("puts the marker on the matching edge of the target panel", () => {
    expect(dropEdge("before")).toBe("top");
    expect(dropEdge("after")).toBe("bottom");
    expect(dropEdge("before", "row")).toBe("left");
    expect(dropEdge("after", "row")).toBe("right");
  });
});
