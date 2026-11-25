import { describe, expect, it } from "vitest";
import { rowFills } from "../apps/web/src/lib/view-row-fill";

describe("room added to views that share a row", () => {
  it("brings each view up to the tallest in its row", () => {
    expect(
      rowFills([
        { top: 0, natural: 300 },
        { top: 0, natural: 500 },
        { top: 0.6, natural: 420 },
        { top: 540, natural: 200 },
      ]),
    ).toEqual([200, 0, 80, 0]);
  });

  it("adds nothing to a view alone in its row", () => {
    expect(
      rowFills([
        { top: 0, natural: 300 },
        { top: 320, natural: 100 },
      ]),
    ).toEqual([0, 0]);
    expect(rowFills([])).toEqual([]);
  });
});
