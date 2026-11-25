import { describe, expect, it } from "vitest";
import {
  FILL_FLIP_MS,
  fillFlipGuard,
  rowFills,
} from "../apps/web/src/lib/view-row-fill";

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

  it("starts a new row 2px or more below the view before it", () => {
    expect(
      rowFills([
        { top: 0, natural: 300 },
        { top: 1.9, natural: 200 },
      ]),
    ).toEqual([0, 100]);
    expect(
      rowFills([
        { top: 0, natural: 300 },
        { top: 2, natural: 100 },
      ]),
    ).toEqual([0, 0]);
  });

  it("keeps tops that drift a little from view to view in one row, in any order", () => {
    expect(
      rowFills([
        { top: 3, natural: 100 },
        { top: 0, natural: 300 },
        { top: 1.5, natural: 200 },
        { top: 400, natural: 50 },
      ]),
    ).toEqual([200, 0, 100, 0]);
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

describe("room that would flip back and forth", () => {
  it("skips going straight back to the room before the last change", () => {
    const allowed = fillFlipGuard();
    expect(allowed("a", 0)).toBe(true);
    expect(allowed("b", 10)).toBe(true);
    // Giving "b" changed what it is measured from, and "a" comes back.
    expect(allowed("a", 20)).toBe(false);
    expect(allowed("a", 30)).toBe(false);
    // Nothing new to write.
    expect(allowed("b", 40)).toBe(false);
  });
  it("still follows the page changing back later, or to anything new", () => {
    const allowed = fillFlipGuard();
    expect(allowed("a", 0)).toBe(true);
    expect(allowed("b", 10)).toBe(true);
    expect(allowed("a", 10 + FILL_FLIP_MS)).toBe(true);
    expect(allowed("c", 10 + FILL_FLIP_MS + 1)).toBe(true);
  });
});
