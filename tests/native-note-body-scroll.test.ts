import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  caretMirrorText,
  NOTE_CARET_MARGIN,
  noteCaretScrollTarget,
} from "../apps/native/src/lib/note-body-scroll";

describe("memo body scrolling", () => {
  it("lays out the text up to the caret, keeping an empty last line", () => {
    expect(caretMirrorText("first\nsecond", 3)).toBe("fir\u200b");
    expect(caretMirrorText("first\n", 6)).toBe("first\n\u200b");
    expect(caretMirrorText("abc", 99)).toBe("abc\u200b");
    expect(caretMirrorText("abc", -1)).toBe("\u200b");
  });

  it("scrolls until the caret clears the visible edge, never back up", () => {
    expect(noteCaretScrollTarget(1020, { height: 300, offset: 0 })).toBe(
      1020 + NOTE_CARET_MARGIN - 300,
    );
    expect(noteCaretScrollTarget(200, { height: 400, offset: 0 })).toBeNull();
    expect(
      noteCaretScrollTarget(1020, { height: 300, offset: 2000 }),
    ).toBeNull();
    expect(noteCaretScrollTarget(0, { height: 300, offset: 0 })).toBeNull();
    expect(noteCaretScrollTarget(500, { height: 0, offset: 0 })).toBeNull();
  });

  it("lets the body grow inside the sheet's scroll instead of its own box", () => {
    const notes = readFileSync("apps/native/src/components/Notes.tsx", "utf8");
    expect(notes).toContain("scrollEnabled={false}");
    expect(notes).not.toContain("maxHeight: 360");
    expect(notes).toContain("{caretMirrorText(body, caret)}");
    // A measurement made for an older caret never drives the scroll.
    expect(notes).toContain("measuredCaret.current !== latestCaret.current");
    expect(notes).toContain("measuredCaret.current = caret;");
  });
});

describe("memo widget freshness", () => {
  it("republishes the widgets right after a memo is saved or deleted", () => {
    const notes = readFileSync("apps/native/src/components/Notes.tsx", "utf8");
    expect(
      notes.match(/refreshWidgets\(\);\n\s+await onSaved\(\);/g),
    ).toHaveLength(2);
    expect(notes).toContain("void onRefresh().catch(() => undefined);");
  });

  it("tells the person's other apps about memo changes", () => {
    const service = readFileSync("packages/api/src/notes.ts", "utf8");
    expect(service).toContain("notify(ctx, `user:$" + "{ctx.user.id}`);");
    expect(service.match(/notifyNotes\(ctx\);/g)).toHaveLength(3);
    // Converting a memo into a task changes the memo too.
    const tasks = readFileSync("packages/api/src/services.ts", "utf8");
    expect(tasks).toContain(
      "const changesOwnData = Boolean(input.sourceNoteId || input.draftId);",
    );
    expect(tasks).toContain(
      "if (changesOwnData) notify(ctx, `user:$" + "{ctx.user.id}`);",
    );
  });
});

it("writes the zero-width space as an escape, so tools cannot strip it", () => {
  const source = readFileSync(
    "apps/native/src/lib/note-body-scroll.ts",
    "utf8",
  );
  expect(source).not.toContain("\u200b");
  expect(source).toContain("\\u200b");
});
