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
    const hidden = scrollThrough([0, 110, 120, 130, 140]);
    expect(hidden.hidden).toBe(true);
    expect(scrollThrough([160, 180, 190], hidden).hidden).toBe(true);
    expect(
      scrollThrough([180, 170, 160], scrollThrough([190], hidden)).hidden,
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

  it("keeps the header until the list has scrolled past it", () => {
    // The list starts below the header, so hiding it earlier leaves a blank band.
    expect(scrollThrough([0, 60]).hidden).toBe(false);
    expect(scrollThrough([0, 60, 100]).hidden).toBe(true);
  });

  it("shows a hidden header once the list is back above where it starts", () => {
    const hidden = scrollThrough([0, 120]);
    expect(hidden.hidden).toBe(true);
    // Less than a step back, but the header's place would otherwise be blank.
    expect(scrollThrough([110, 99], hidden).hidden).toBe(false);
  });

  it("hides the header right up to the end of the list", () => {
    expect(scrollThrough([1300, 1400]).hidden).toBe(true);
  });

  it("keeps a replayed offset within a shortened list", () => {
    expect(
      replayScrollSample(
        { y: 300, contentHeight: 2000, viewportHeight: 600 },
        700,
      ),
    ).toEqual({ y: 100, contentHeight: 700, viewportHeight: 600 });
  });

  describe("in the order the app sends events", () => {
    function setup() {
      const changes: boolean[] = [];
      const header = createScrollHeader((hidden) => changes.push(hidden));
      header.measure(HEADER);
      return { header, changes };
    }
    const at = (y: number) => ({
      y,
      contentHeight: 2000,
      viewportHeight: 600,
    });

    it("keeps a just-shown header through repeated re-measures", () => {
      const { header, changes } = setup();
      header.scroll(at(0));
      header.scroll(at(300));
      header.scroll(at(500));
      header.scroll(at(450));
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
      header.scroll(at(800));
      header.scroll(at(790));
      expect(header.hidden).toBe(false);
      expect(changes).toEqual([true, false]);
    });

    it("shows the header when a drag auto-scrolls to the top", () => {
      const { header, changes } = setup();
      header.scroll(at(0));
      header.scroll(at(300));
      header.scroll(at(500));
      expect(header.hidden).toBe(true);
      header.freeze(true);
      header.scroll(at(250));
      expect(header.hidden).toBe(true);
      // At the top the header returns at once, leaving no blank band.
      header.scroll(at(0));
      expect(header.hidden).toBe(false);
      header.freeze(false);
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
