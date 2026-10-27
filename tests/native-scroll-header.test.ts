import { describe, expect, it } from "vitest";
import {
  createScrollHeader,
  initialScrollHeader,
  nextScrollHeader,
  replayScrollSample,
  type ScrollHeaderState,
} from "../apps/native/src/lib/scroll-header";

const HEADER = 100;
const page = { contentHeight: 2000, viewportHeight: 600 };

function scrollThrough(ys: number[], start = initialScrollHeader) {
  return ys.reduce<ScrollHeaderState>(
    (state, y) => nextScrollHeader(state, { ...page, y }, HEADER),
    start,
  );
}

describe("native scroll header", () => {
  it("hides the header after scrolling down and shows it on the way back up", () => {
    const hidden = scrollThrough([0, 10, 20, 30, 40]);
    expect(hidden.hidden).toBe(true);
    expect(scrollThrough([60, 80, 90], hidden).hidden).toBe(true);
    expect(
      scrollThrough([80, 70, 60], scrollThrough([90], hidden)).hidden,
    ).toBe(false);
  });

  it("ignores small movements in either direction", () => {
    expect(scrollThrough([0, 10, 20]).hidden).toBe(false);
    const hidden = scrollThrough([0, 40, 300]);
    expect(scrollThrough([290, 280], hidden).hidden).toBe(true);
  });

  it("always shows the header at the top, including the pull-down bounce", () => {
    const hidden = scrollThrough([0, 300]);
    expect(scrollThrough([0], hidden).hidden).toBe(false);
    expect(scrollThrough([-40], hidden).hidden).toBe(false);
  });

  it("keeps the header until its height is measured", () => {
    expect(
      nextScrollHeader({ hidden: false, anchor: 0 }, { ...page, y: 300 }, 0)
        .hidden,
    ).toBe(false);
  });

  it("does not flip back when hiding leaves the list less than a header to scroll", () => {
    // Shown, the list scrolls 150; hidden, the viewport grows by 100 and it scrolls 50.
    const hidden = nextScrollHeader(
      { hidden: false, anchor: 0 },
      { y: 30, contentHeight: 750, viewportHeight: 600 },
      HEADER,
    );
    expect(hidden.hidden).toBe(true);
    const next = nextScrollHeader(
      hidden,
      { y: 40, contentHeight: 750, viewportHeight: 700 },
      HEADER,
    );
    expect(next.hidden).toBe(true);
  });

  it("measures from the first offset after a section change", () => {
    // A list kept at 800 across a section change must not hide on a small move.
    expect(scrollThrough([800, 790]).hidden).toBe(false);
    expect(scrollThrough([800, 830]).hidden).toBe(true);
  });

  it("shows a hidden header once the list is too short to scroll", () => {
    const hidden = scrollThrough([0, 300]);
    const shrunk = nextScrollHeader(
      hidden,
      { y: 300, contentHeight: 600, viewportHeight: 600 },
      HEADER,
    );
    expect(shrunk.hidden).toBe(false);
  });

  it("does not treat the bounce past the end as scrolling up", () => {
    const hidden = scrollThrough([0, 300, 1400]);
    expect(scrollThrough([1460, 1400], hidden).hidden).toBe(true);
  });

  it("keeps the header near the end, where hiding it would pull the list back", () => {
    // max offset is 1400; hiding at 1350 would leave the list only 1300 to scroll.
    const nearEnd = { hidden: false, anchor: 1320 };
    expect(scrollThrough([1350], nearEnd).hidden).toBe(false);
    expect(
      nextScrollHeader(
        initialScrollHeader,
        { contentHeight: 650, viewportHeight: 600, y: 50 },
        HEADER,
      ).hidden,
    ).toBe(false);
  });

  it("keeps a replayed offset within a shortened list", () => {
    expect(
      replayScrollSample(
        { y: 300, contentHeight: 2000, viewportHeight: 600 },
        false,
        false,
        HEADER,
        700,
      ).y,
    ).toBe(100);
  });

  it("matches a replayed sample to the header as it is now", () => {
    const sample = { y: 300, contentHeight: 2000, viewportHeight: 600 };
    expect(replayScrollSample(sample, false, true, HEADER, 900)).toEqual({
      // 900 - 700 leaves 200 to scroll.
      y: 200,
      contentHeight: 900,
      viewportHeight: 700,
    });
    expect(
      replayScrollSample(
        { ...sample, viewportHeight: 700 },
        true,
        false,
        HEADER,
        2000,
      ).viewportHeight,
    ).toBe(600);
    expect(replayScrollSample(sample, true, true, HEADER, 2000)).toEqual(
      sample,
    );
  });

  it("does not hide a just-shown header when its content changes", () => {
    // Shown again after scrolling up; the list then re-measures its content.
    const shown = { hidden: false, anchor: 500 };
    const replayed = replayScrollSample(
      { y: 500, contentHeight: 2000, viewportHeight: 700 },
      true,
      false,
      HEADER,
      2000,
    );
    expect(nextScrollHeader(shown, replayed, HEADER).hidden).toBe(false);
  });

  describe("in the order the app sends events", () => {
    function setup() {
      const changes: boolean[] = [];
      const header = createScrollHeader((hidden) => changes.push(hidden));
      header.measure(HEADER);
      return { header, changes };
    }
    const at = (y: number, viewportHeight = 600) => ({
      y,
      contentHeight: 2000,
      viewportHeight,
    });

    it("keeps a just-shown header through repeated re-measures", () => {
      const { header, changes } = setup();
      header.scroll(at(0));
      header.scroll(at(300));
      // Hidden, so the list is taller by the header's height.
      header.scroll(at(500, 700));
      header.scroll(at(450, 700));
      expect(changes).toEqual([true, false]);
      header.contentHeight(2000);
      header.contentHeight(2010);
      header.contentHeight(2000);
      expect(header.hidden).toBe(false);
      expect(changes).toEqual([true, false]);
    });

    it("shows a hidden header when the list shrinks without scrolling", () => {
      const { header, changes } = setup();
      header.scroll(at(0));
      header.scroll(at(300));
      header.contentHeight(600);
      expect(header.hidden).toBe(false);
      expect(changes).toEqual([true, false]);
    });

    it("holds the header while frozen, then measures from where the list is", () => {
      const { header, changes } = setup();
      header.scroll(at(0));
      header.freeze(true);
      header.scroll(at(400));
      header.scroll(at(800));
      expect(changes).toEqual([]);
      header.freeze(false);
      header.scroll(at(810));
      expect(header.hidden).toBe(false);
      header.scroll(at(840));
      expect(header.hidden).toBe(true);
    });

    it("show() starts over from the next sample", () => {
      const { header, changes } = setup();
      header.scroll(at(0));
      header.scroll(at(300));
      header.show();
      header.contentHeight(650);
      header.scroll(at(800, 600));
      header.scroll(at(790, 600));
      expect(header.hidden).toBe(false);
      expect(changes).toEqual([true, false]);
    });

    it("shows the header after a drag that auto-scrolled to the top", () => {
      const { header, changes } = setup();
      header.scroll(at(0));
      header.scroll(at(300));
      header.scroll(at(500, 700));
      expect(header.hidden).toBe(true);
      header.freeze(true);
      header.scroll(at(0, 700));
      expect(header.hidden).toBe(true);
      header.freeze(false);
      expect(header.hidden).toBe(false);
      expect(changes).toEqual([true, false]);
    });

    it("does not hide the header when a shortened list grows back", () => {
      const { header, changes } = setup();
      header.scroll(at(0));
      header.scroll(at(300));
      // A search leaves too little to scroll; the list snaps to the top.
      header.contentHeight(600);
      expect(header.hidden).toBe(false);
      // Clearing the search restores the list without any scrolling.
      header.contentHeight(2000);
      expect(header.hidden).toBe(false);
      expect(changes).toEqual([true, false]);
    });

    it("keeps the measured height when a layout reports zero", () => {
      const { header } = setup();
      header.measure(0);
      header.scroll(at(0));
      header.scroll(at(300));
      expect(header.hidden).toBe(true);
    });
  });
});
