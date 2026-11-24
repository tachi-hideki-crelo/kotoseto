import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  caretOnLastLine,
  NOTE_CARET_MARGIN,
  noteBodyScrollTarget,
} from "../apps/native/src/lib/note-body-scroll";

describe("memo body scrolling", () => {
  it("follows the caret only while it is on the last line", () => {
    expect(caretOnLastLine("first\nsecond", 12)).toBe(true);
    expect(caretOnLastLine("first\nsecond", 8)).toBe(true);
    expect(caretOnLastLine("first\nsecond", 3)).toBe(false);
    // A new line typed at the end leaves the caret on the new, empty last line.
    expect(caretOnLastLine("first\n", 6)).toBe(true);
    expect(caretOnLastLine("", 0)).toBe(true);
  });

  it("scrolls until the end of the body clears the visible edge", () => {
    expect(
      noteBodyScrollTarget({ y: 120, height: 900 }, { height: 300, offset: 0 }),
    ).toBe(120 + 900 + NOTE_CARET_MARGIN - 300);
    // Already in view: no scroll.
    expect(
      noteBodyScrollTarget({ y: 120, height: 200 }, { height: 400, offset: 0 }),
    ).toBeNull();
    // Never scrolls back up past where the person already is.
    expect(
      noteBodyScrollTarget(
        { y: 120, height: 900 },
        { height: 300, offset: 2000 },
      ),
    ).toBeNull();
    // Before the first layout there is nothing to measure.
    expect(
      noteBodyScrollTarget({ y: 0, height: 0 }, { height: 300, offset: 0 }),
    ).toBeNull();
    expect(
      noteBodyScrollTarget({ y: 0, height: 500 }, { height: 0, offset: 0 }),
    ).toBeNull();
  });

  it("lets the body grow inside the sheet's scroll instead of its own box", () => {
    const notes = readFileSync("apps/native/src/components/Notes.tsx", "utf8");
    expect(notes).toContain("scrollEnabled={false}");
    expect(notes).not.toContain("maxHeight: 360");
    expect(notes).toContain(
      "const y = noteBodyScrollTarget(bodyBox.current, viewport.current);",
    );
  });
});

describe("memo widget freshness", () => {
  it("republishes the widgets right after a memo is saved or deleted", () => {
    const notes = readFileSync("apps/native/src/components/Notes.tsx", "utf8");
    expect(
      notes.match(/await onSaved\(\);\n\s+refreshWidgets\(\);/g),
    ).toHaveLength(2);
    expect(notes).toContain("void onRefresh().catch(() => undefined);");
  });

  it("tells the person's other apps about memo changes", () => {
    const service = readFileSync("packages/api/src/notes.ts", "utf8");
    expect(service).toContain("notify(ctx, `user:$" + "{ctx.user.id}`);");
    expect(service.match(/notifyNotes\(ctx\);/g)).toHaveLength(3);
  });
});
