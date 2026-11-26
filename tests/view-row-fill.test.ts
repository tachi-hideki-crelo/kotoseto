import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
  const noWrite = { write: false };
  it("holds going straight back to the room before the last change, and looks once more later", () => {
    const allowed = fillFlipGuard();
    expect(allowed("a", 0)).toEqual({ write: true });
    expect(allowed("b", 10)).toEqual({ write: true });
    // Giving "b" changed what it is measured from, and "a" comes back: looked
    // at again once FILL_FLIP_MS have passed since "b" was given.
    expect(allowed("a", 20)).toEqual({
      write: false,
      retryAfter: FILL_FLIP_MS - 10,
    });
    // One second look is on its way already.
    expect(allowed("a", 30)).toEqual(noWrite);
    // Nothing new to write.
    expect(allowed("b", 40)).toEqual(noWrite);
  });
  it("follows the page changing straight back on the second look", () => {
    const allowed = fillFlipGuard();
    allowed("a", 0);
    allowed("b", 10);
    allowed("a", 20);
    expect(allowed("a", 10 + FILL_FLIP_MS, true)).toEqual({ write: true });
  });
  it("stays put once the second look flips back again", () => {
    const allowed = fillFlipGuard();
    allowed("a", 0);
    allowed("b", 10);
    allowed("a", 20);
    allowed("a", 20 + FILL_FLIP_MS, true);
    // "a" brought "b" back: a flip, held with no further look.
    expect(allowed("b", 30 + FILL_FLIP_MS)).toEqual(noWrite);
  });
  it("looks again after a change the page made", () => {
    const allowed = fillFlipGuard();
    allowed("a", 0);
    allowed("b", 10);
    allowed("a", 20);
    allowed("a", 20 + FILL_FLIP_MS, true);
    expect(allowed("c", 1000)).toEqual({ write: true });
    expect(allowed("a", 1010)).toEqual({
      write: false,
      retryAfter: FILL_FLIP_MS - 10,
    });
  });
});

describe("lists that take a row's room", () => {
  it("add the room in every rule that limits their height", () => {
    // The room is taken back out of the limit to find a list's own height;
    // a rule without it would make the room grow on every measure.
    // Every stylesheet of the web app, so a rule added in a new one is held
    // to it too. Comments taken out first: a rule written in one is not a
    // rule.
    // Found from this file, wherever the tests are run from.
    const source = fileURLToPath(new URL("../apps/web/src", import.meta.url));
    const css = readdirSync(source, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".css"))
      .map((file) => readFileSync(join(source, file), "utf8"))
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    // Rules for the lists themselves: the last part of a selector names one
    // (not a list's children, nor another class that starts the same).
    // What is inside :not(…) and the like taken out first, so its commas and
    // spaces never split a selector.
    const forList = (selector: string) =>
      selector
        .replace(/\([^()]*\)/g, "()")
        .split(",")
        .some((one) =>
          /\.(task-table|board-cards|timeline-scroll)(?![\w-])/.test(
            one
              .trim()
              .split(/[\s>+~]+/)
              .at(-1) ?? "",
          ),
        );
    const limits = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(
      ([, selector = "", body = ""]) =>
        forList(selector)
          ? // The last one in a rule may go without its semicolon. A limit
            // set as max-block-size is the same height, so held to it too.
            [...body.matchAll(/max-(?:height|block-size):\s*([^;]+)/g)].map(
              ([, value = ""]) => value.trim(),
            )
          : [],
    );
    expect(limits.length).toBeGreaterThanOrEqual(4);
    for (const limit of limits)
      expect(limit).toMatch(/^calc\(\d+px \+ var\(--view-fill, 0px\)\)$/);
  });
});
