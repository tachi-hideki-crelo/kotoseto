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

  it("shares a row only within 2px of the same top", () => {
    expect(
      rowFills([
        { top: 0, natural: 300 },
        { top: 1.9, natural: 200 },
        { top: 2, natural: 100 },
      ]),
    ).toEqual([0, 100, 0]);
  });

  it("adds nothing to views of the same height", () => {
    expect(
      rowFills([
        { top: 0, natural: 300 },
        { top: 0, natural: 300 },
      ]),
    ).toEqual([0, 0]);
  });
});
