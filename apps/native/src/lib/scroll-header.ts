// Hides the home header while the list scrolls down and brings it back on the
// way up, like a video app's top bar, so it does not take room from the tasks.

export interface ScrollHeaderState {
  hidden: boolean;
  // Lowest offset since the header was last shown, or highest since it was hidden.
  anchor: number;
}

export interface ScrollSample {
  y: number;
  contentHeight: number;
  viewportHeight: number;
}

// Distance the list must travel in one direction before the header changes.
export const SCROLL_HEADER_STEP = 24;

// Shown, and measuring from wherever the list happens to be: a list can keep
// its offset across a section change, so the first sample sets the anchor.
export const initialScrollHeader: ScrollHeaderState = {
  hidden: false,
  anchor: Number.POSITIVE_INFINITY,
};

export function nextScrollHeader(
  state: ScrollHeaderState,
  sample: ScrollSample,
  headerHeight: number,
): ScrollHeaderState {
  const max = Math.max(0, sample.contentHeight - sample.viewportHeight);
  // Ignore the bounce past either end, which would read as a reversal.
  const y = Math.min(Math.max(sample.y, 0), max);
  // At the top, which also covers a list too short to scroll at all. A list
  // that can still scroll a little reaches the top by scrolling up.
  if (y <= 0) return { hidden: false, anchor: y };
  if (state.hidden) {
    const anchor = Math.max(state.anchor, y);
    return anchor - y > SCROLL_HEADER_STEP
      ? { hidden: false, anchor: y }
      : { hidden: true, anchor };
  }
  const anchor = Math.min(state.anchor, y);
  // Hiding the header makes the list taller. Near the end that would pull the
  // offset back by the header's height and show it again, so keep it there.
  // Before the header is measured that distance is unknown, so keep it too.
  if (
    headerHeight > 0 &&
    y - anchor > SCROLL_HEADER_STEP &&
    y + headerHeight <= max
  )
    return { hidden: true, anchor: y };
  return { hidden: false, anchor };
}

// Replays an earlier sample against new content, as the list does not scroll
// when only its content changes. The list is taller by the header's height
// while the header is hidden, so match its height to the header as it is now.
export function replayScrollSample(
  sample: ScrollSample,
  sampledHidden: boolean,
  hidden: boolean,
  headerHeight: number,
  contentHeight: number,
): ScrollSample {
  const grown =
    sampledHidden === hidden ? 0 : hidden ? headerHeight : -headerHeight;
  const viewportHeight = sample.viewportHeight + grown;
  // A shorter list pulls the offset back, and it stays there when the list
  // grows again, so a later replay must not start from the old offset.
  const max = Math.max(0, contentHeight - viewportHeight);
  return {
    y: Math.min(sample.y, max),
    contentHeight,
    viewportHeight,
  };
}

// The scroll handling behind useScrollHeader, kept apart from React so the
// order of scroll, re-measure and show calls can be tested as the app sends them.
export function createScrollHeader(onHidden: (hidden: boolean) => void) {
  let state = initialScrollHeader;
  let headerHeight = 0;
  let frozen = false;
  // The latest sample and whether the header was hidden when it was taken.
  let last: { sample: ScrollSample; hidden: boolean } | null = null;
  function update(sample: ScrollSample) {
    last = { sample, hidden: state.hidden };
    if (frozen) {
      // Follow the list without changing the header.
      state = { hidden: state.hidden, anchor: sample.y };
      return;
    }
    const changed = nextScrollHeader(state, sample, headerHeight);
    const wasHidden = state.hidden;
    state = changed;
    if (changed.hidden !== wasHidden) onHidden(changed.hidden);
  }
  return {
    scroll: update,
    // A list that shrinks (a search with few results) may no longer scroll, and
    // so never sends the scroll that would bring a hidden header back.
    contentHeight(contentHeight: number) {
      if (!last) return;
      update(
        replayScrollSample(
          last.sample,
          last.hidden,
          state.hidden,
          headerHeight,
          contentHeight,
        ),
      );
    },
    measure(height: number) {
      // Ignore a zero from a passing layout, which would stop the header hiding.
      if (height > 0) headerHeight = height;
    },
    freeze(value: boolean) {
      const released = frozen && !value;
      frozen = value;
      // The drag may have auto-scrolled to the top with no scroll to follow,
      // so judge the last position it reached.
      if (released && last) update(last.sample);
    },
    show() {
      const wasHidden = state.hidden;
      state = initialScrollHeader;
      last = null;
      if (wasHidden) onHidden(false);
    },
    get hidden() {
      return state.hidden;
    },
  };
}
