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
  // At the top, or once the list is too short to scroll it back into view.
  if (y <= 0 || (state.hidden && max < headerHeight))
    return { hidden: false, anchor: y };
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
  return {
    ...sample,
    contentHeight,
    viewportHeight: sample.viewportHeight + grown,
  };
}
