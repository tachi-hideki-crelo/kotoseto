import { useEffect } from "react";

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
// `max-height: calc(<their own limit> + var(--view-fill, 0px))`.
const FILL_AREA = "[data-view-fill]";
const FILL_VAR = "--view-fill";

function fillOf(panel: HTMLElement) {
  return Number.parseFloat(panel.style.getPropertyValue(FILL_VAR)) || 0;
}

// The panel's height from its own content (a stretched panel is taller), less
// the room its lists were given.
function naturalHeight(panel: HTMLElement) {
  const box = panel.getBoundingClientRect();
  const style = getComputedStyle(panel);
  let margin = 0;
  // The lowest child, with its own bottom margin: only that margin keeps the
  // panel open below it (a margin between children is already in the
  // place of the next one).
  let bottom = box.top;
  for (const child of panel.children) {
    if (!(child instanceof HTMLElement)) continue;
    const childStyle = getComputedStyle(child);
    if (childStyle.position === "absolute" || childStyle.position === "fixed")
      continue;
    const rect = child.getBoundingClientRect();
    if (rect.bottom < bottom) continue;
    bottom = rect.bottom;
    margin = Number.parseFloat(childStyle.marginBottom) || 0;
  }
  bottom += margin;
  const content =
    bottom -
    box.top +
    (Number.parseFloat(style.paddingBottom) || 0) +
    (Number.parseFloat(style.borderBottomWidth) || 0);
  const fill = fillOf(panel);
  // Lists side by side (board columns): the tallest sets the height.
  let shown = 0;
  let wanted = 0;
  for (const area of panel.querySelectorAll<HTMLElement>(FILL_AREA)) {
    const height = area.getBoundingClientRect().height;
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
  return content - Math.max(0, shown - wanted);
}

function fillRows(grid: HTMLElement) {
  const panels = [...grid.children].filter(
    (node): node is HTMLElement =>
      node instanceof HTMLElement && node.matches(".view-panel"),
  );
  const fills = rowFills(
    panels.map((panel) => ({
      top: panel.getBoundingClientRect().top,
      natural: naturalHeight(panel),
    })),
  );
  panels.forEach((panel, index) => {
    const fill = fills[index] ?? 0;
    // Room in whole pixels, changed only by 2px or more (a pixel of room is
    // never worth giving or taking): a sub-pixel measure can never flip it
    // back and forth.
    if (Math.abs(fill - fillOf(panel)) < 2) return;
    if (fill) panel.style.setProperty(FILL_VAR, `${fill}px`);
    else panel.style.removeProperty(FILL_VAR);
  });
}

// Keeps the room in step as panels, their tasks and the page width change.
export function useRowFill(grid: { current: HTMLElement | null }) {
  useEffect(() => {
    const section = grid.current;
    if (!section) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        fillRows(section);
        watch();
      });
    };
    const sizes = new ResizeObserver(schedule);
    const watched = new Set<Element>();
    // The panels, what they hold (a section opened or a title edited inside
    // changes its size) and their lists; new ones as they appear.
    const watch = () => {
      const now = new Set<Element>([
        section,
        ...section.querySelectorAll(
          `.view-panel, .view-panel > *, ${FILL_AREA}`,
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
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      changes.disconnect();
    };
  }, [grid]);
}
