import { useEffect, useLayoutEffect, useRef, useState } from "react";

// Views side by side share their row's height. A view shorter than its row
// shows more of its tasks there (its scrolling list grows; each task keeps
// its height), and any height still left stays as empty space at its bottom.

export interface FillPanel {
  // Where the panel starts: panels with the same top share a row.
  top: number;
  // Its height with no room added to its lists.
  natural: number;
}

// The room to add to each panel's lists so that it reaches the tallest panel
// in its row.
export function rowFills(panels: readonly FillPanel[]): number[] {
  // Panels taken from the top down: one starting less than 2px below the
  // panel before it shares its row, so tops that drift by a fraction of a
  // pixel from one panel to the next still make one row.
  const order = panels
    .map((panel, index) => ({ ...panel, index }))
    .sort((a, b) => a.top - b.top);
  const rowOf: number[] = [];
  const heights: number[] = [];
  let lastTop = Number.NEGATIVE_INFINITY;
  for (const panel of order) {
    if (panel.top - lastTop >= 2) heights.push(0);
    const row = heights.length - 1;
    rowOf[panel.index] = row;
    heights[row] = Math.max(heights[row] ?? 0, panel.natural);
    lastTop = panel.top;
  }
  return panels.map((panel, index) =>
    Math.max(0, Math.round((heights[rowOf[index] ?? 0] ?? 0) - panel.natural)),
  );
}

// The lists that may grow carry this attribute. Their CSS adds the room as
// `max-height: calc(<their own limit> + var(--view-fill, 0px))`, in every
// rule that sets their max-height: the room is taken back out of it to find
// their own limit, so a rule without it would keep adding room.
// Every .task-table, .board-cards and .timeline-scroll in a panel carries the
// attribute: the room reaches each of them through the panel, and is taken
// back only from the lists that carry it.
const FILL_AREA = "[data-view-fill]";
const FILL_VAR = "--view-fill";

function fillOf(panel: HTMLElement) {
  return Number.parseFloat(panel.style.getPropertyValue(FILL_VAR)) || 0;
}

// Panels already warned of, each once.
const warnedStacked = new WeakSet<HTMLElement>();

// Laid over the panel rather than in its flow: no part of its height.
function overlaid(child: Element) {
  const { position } = getComputedStyle(child);
  return position === "absolute" || position === "fixed";
}

// The panel's height from its own content (a stretched panel is taller), less
// the room its lists were given.
function naturalHeight(panel: HTMLElement) {
  const box = panel.getBoundingClientRect();
  const style = getComputedStyle(panel);
  // The lowest edge of its children, each with its own bottom margin. A
  // margin between children sits above the next one (margins that collapse
  // keep the larger of the two, never less than this one), so only the last
  // one's can reach lower. Negative margins are not used in panels.
  // With no child in the flow, the content ends where the padding starts.
  let bottom =
    box.top +
    (Number.parseFloat(style.borderTopWidth) || 0) +
    (Number.parseFloat(style.paddingTop) || 0);
  for (const child of panel.children) {
    if (!(child instanceof HTMLElement)) continue;
    if (overlaid(child)) continue;
    const childStyle = getComputedStyle(child);
    bottom = Math.max(
      bottom,
      child.getBoundingClientRect().bottom +
        (Number.parseFloat(childStyle.marginBottom) || 0),
    );
  }
  const content =
    bottom -
    box.top +
    (Number.parseFloat(style.paddingBottom) || 0) +
    (Number.parseFloat(style.borderBottomWidth) || 0);
  const fill = fillOf(panel);
  // Lists side by side (board columns): the tallest sets the height. The
  // lists of a panel always sit in one row (a board's columns never wrap),
  // so the room given shows once in its height.
  let shown = 0;
  let wanted = 0;
  const spans: { left: number; right: number }[] = [];
  let stacked = false;
  for (const area of panel.querySelectorAll<HTMLElement>(FILL_AREA)) {
    const areaBox = area.getBoundingClientRect();
    const height = areaBox.height;
    // Lists one above another would each take the room, which is counted
    // here once: such a panel is given none (it keeps its own height), and
    // it is said while developing, before it goes unnoticed. Two lists one
    // above another share some of their width; lists side by side never do,
    // however their tops or heights differ (a taller column heading).
    if (
      spans.some(
        (span) =>
          areaBox.left < span.right - 1 && areaBox.right > span.left + 1,
      )
    ) {
      stacked = true;
      if (import.meta.env.DEV && !warnedStacked.has(panel)) {
        warnedStacked.add(panel);
        console.warn("view_fill_areas_stacked", panel.dataset.viewId);
      }
    }
    spans.push({ left: areaBox.left, right: areaBox.right });
    const limit = Number.parseFloat(getComputedStyle(area).maxHeight) - fill;
    // Borders and a sideways scrollbar, which the content height leaves out.
    const frame = area.offsetHeight - area.clientHeight;
    const full = area.scrollHeight + frame;
    shown = Math.max(shown, height);
    wanted = Math.max(
      wanted,
      Number.isFinite(limit) ? Math.min(full, limit) : full,
    );
  }
  return { natural: content - Math.max(0, shown - wanted), stacked };
}

// The room each panel is to have, as its `--view-fill` value ("" for none).
function plannedFills(grid: HTMLElement) {
  const panels = [...grid.children].filter(
    (node): node is HTMLElement =>
      node instanceof HTMLElement && node.matches(".view-panel"),
  );
  const measured = panels.map(naturalHeight);
  const fills = rowFills(
    panels.map((panel, index) => ({
      top: panel.getBoundingClientRect().top,
      natural: measured[index]?.natural ?? 0,
    })),
  );
  return panels.map((panel, index) => {
    const fill = measured[index]?.stacked ? 0 : (fills[index] ?? 0);
    // Room in whole pixels, changed only by 2px or more (a pixel of room is
    // never worth giving or taking): a sub-pixel measure can never flip it
    // back and forth.
    // No room at all is always taken back, so none is left behind.
    const value = !fill
      ? ""
      : Math.abs(fill - fillOf(panel)) < 2
        ? panel.style.getPropertyValue(FILL_VAR)
        : `${fill}px`;
    return { panel, value };
  });
}

// How soon after giving room a change straight back to the room before it
// counts as the room itself undoing its own effect (a scrollbar appearing
// and going, text wrapping at the edge) rather than the page changing.
export const FILL_FLIP_MS = 250;

export interface FillCheck {
  write: boolean;
  // Look again after this long: a change back held as a flip may be the page
  // changing back after all, and nothing else may come to show it.
  retryAfter?: number;
}

// Stops the room flipping between two answers when giving it changes what it
// is measured from: going back to the room of two changes ago, straight
// after a change, is held, and looked at once more after FILL_FLIP_MS (the
// page resized straight back is followed then). Held again on that second
// look, it is a flip: the room stays as it is until the page changes.
export function fillFlipGuard() {
  let before: string | undefined;
  let now: string | undefined;
  let at = Number.NEGATIVE_INFINITY;
  // A second look is already on its way, or was had, since the last change
  // the page itself made.
  let retried = false;
  return (next: string, time: number, retry = false): FillCheck => {
    if (next === now) return { write: false };
    if (next === before && time - at < FILL_FLIP_MS) {
      if (retried) return { write: false };
      retried = true;
      // Looked at once the time a flip counts in has passed since the
      // change it would undo.
      return { write: false, retryAfter: at + FILL_FLIP_MS - time };
    }
    before = now;
    now = next;
    at = time;
    // Only a change the page made (not the second look) allows another: a
    // second look that wrote a third room could otherwise go round three
    // rooms for ever, each held and looked at again in turn. A change back
    // held after it stays held until the page changes again.
    if (!retry) retried = false;
    return { write: true };
  };
}

// Keeps the room in step as panels, their tasks and the page width change.
// `paused` while a view is dragged: the panels keep their heights under the
// pointer, and catch up once it is let go.
export function useRowFill(
  grid: { current: HTMLElement | null },
  paused = false,
) {
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const resume = useRef(() => {});
  // Catching up once the drag ends.
  useEffect(() => {
    if (!paused) resume.current();
  }, [paused]);
  // The grid element itself, picked up again after every render: a grid
  // drawn anew (a remount) gets watched in place of the old one.
  const [section, setSection] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (grid.current !== section) setSection(grid.current);
  });
  useEffect(() => {
    if (!section) return;
    let frame = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // The views whose change was held as a flip, looked at once more on the
    // next run: only theirs is a second look.
    let retrying = new Set<HTMLElement>();
    // Each held view, and when it is to be looked at again.
    const waiting = new Map<HTMLElement, number>();
    // One timer, set for the earliest view due: each view is looked at
    // again on its own time, never later because another was held since.
    const lookAgainLater = () => {
      clearTimeout(retryTimer);
      if (!waiting.size) return;
      const due = Math.min(...waiting.values());
      retryTimer = setTimeout(
        () => {
          const now = performance.now();
          // Added to the views still to be looked at again (a drag may hold
          // the run that would): none is lost.
          let moved = 0;
          for (const [panel, at] of waiting)
            if (at <= now) {
              retrying.add(panel);
              waiting.delete(panel);
              moved += 1;
            }
          // Views held over from before (a drag) are looked at by the next
          // run. The rest keep their timer, even while a drag holds that run.
          if (moved) schedule();
          lookAgainLater();
        },
        Math.max(0, due - performance.now()),
      );
    };
    // One guard per view, kept with its panel: a view removed and put back
    // (a new panel, even with the same id) starts afresh, and one flipping
    // holds only its own room, never a steady view's change.
    const guards = new Map<HTMLElement, ReturnType<typeof fillFlipGuard>>();
    const guardOf = (panel: HTMLElement) => {
      let guard = guards.get(panel);
      if (!guard) {
        guard = fillFlipGuard();
        guards.set(panel, guard);
      }
      return guard;
    };
    const fillRows = () => {
      if (pausedRef.current) return;
      const now = performance.now();
      const retry = retrying;
      retrying = new Set();
      const planned = plannedFills(section);
      // Views gone from the grid leave no guard behind: one put back later
      // starts afresh.
      const seen = new Set(planned.map(({ panel }) => panel));
      for (const panel of guards.keys())
        if (!seen.has(panel)) guards.delete(panel);
      for (const panel of waiting.keys())
        if (!seen.has(panel)) waiting.delete(panel);
      for (const { panel, value } of planned) {
        const check = guardOf(panel)(value, now, retry.has(panel));
        if (check.retryAfter !== undefined)
          waiting.set(panel, now + check.retryAfter);
        // A hold that is over (a change taken, or the room back to what it
        // is) has no second look to wait for: one would count a later,
        // ordinary look as a second.
        else if (
          check.write ||
          value === panel.style.getPropertyValue(FILL_VAR)
        )
          waiting.delete(panel);
        if (!check.write || value === panel.style.getPropertyValue(FILL_VAR))
          continue;
        if (value) panel.style.setProperty(FILL_VAR, value);
        else panel.style.removeProperty(FILL_VAR);
      }
      lookAgainLater();
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        fillRows();
        watch();
      });
    };
    const sizes = new ResizeObserver(schedule);
    const watched = new Set<Element>();
    // The panels, what they hold (a section opened or a title edited inside
    // changes its size) and their lists; new ones as they appear. What is
    // laid over a panel (the resize handle) sets no height of its own, as in
    // naturalHeight.
    const watch = () => {
      const now = new Set<Element>([
        section,
        ...section.querySelectorAll(`.view-panel, ${FILL_AREA}`),
        ...[...section.querySelectorAll(".view-panel > *")].filter(
          (child) => !overlaid(child),
        ),
      ]);
      for (const node of watched)
        if (!now.has(node)) {
          sizes.unobserve(node);
          watched.delete(node);
        }
      for (const node of now)
        if (!watched.has(node)) {
          sizes.observe(node);
          watched.add(node);
        }
    };
    // Tasks added or removed change a list's content without resizing it
    // (a list at its limit).
    const changes = new MutationObserver(schedule);
    changes.observe(section, { childList: true, subtree: true });
    watch();
    schedule();
    resume.current = schedule;
    return () => {
      resume.current = () => {};
      cancelAnimationFrame(frame);
      clearTimeout(retryTimer);
      sizes.disconnect();
      changes.disconnect();
    };
  }, [section]);
}
