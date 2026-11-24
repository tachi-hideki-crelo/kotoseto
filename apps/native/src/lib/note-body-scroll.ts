// Room kept between the caret line and the edge of the visible sheet (above
// the save button and the keyboard).
export const NOTE_CARET_MARGIN = 24;
// Border and top padding of the body box, above the first line of text.
export const NOTE_MIRROR_INSET = 13;

// The text an invisible copy of the memo body lays out to find the caret:
// everything before it. A trailing zero-width space keeps a new, empty last
// line in the measured height.
export function caretMirrorText(text: string, caret: number) {
  return `${text.slice(0, Math.max(0, Math.min(caret, text.length)))}\u200b`;
}

// Scroll offset that brings the caret (its bottom, in the sheet's content)
// into the visible part of the sheet, or null when it is already visible.
export function noteCaretScrollTarget(
  caretBottom: number,
  viewport: { height: number; offset: number },
) {
  if (viewport.height <= 0 || caretBottom <= 0) return null;
  const target = caretBottom + NOTE_CARET_MARGIN - viewport.height;
  return target > viewport.offset ? target : null;
}
