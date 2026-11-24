// Room kept between the caret line at the end of a memo and the edge of the
// visible sheet (above the save button and the keyboard).
export const NOTE_CARET_MARGIN = 24;

// True when nothing but the current line follows the caret, so new text
// makes the body taller below where the person is looking.
export function caretOnLastLine(text: string, caret: number) {
  return !text.slice(Math.max(0, caret)).includes("\n");
}

// Scroll offset that brings the bottom of the memo body into the visible part
// of the sheet, or null when it is already visible.
export function noteBodyScrollTarget(
  body: { y: number; height: number },
  viewport: { height: number; offset: number },
) {
  if (viewport.height <= 0 || body.height <= 0) return null;
  const target = body.y + body.height + NOTE_CARET_MARGIN - viewport.height;
  return target > viewport.offset ? target : null;
}
