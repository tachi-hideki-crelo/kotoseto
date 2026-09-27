import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYOUT,
  filterTasks,
  layoutSchema,
  matchesFileSignature,
  reminderTime,
  safeFileName,
  type Task,
  taskFieldsSchema,
  tokyoDate,
} from "../packages/shared/src/index";

const task = (
  id: string,
  dueDate: string | null,
  status: Task["status"] = "todo",
): Task => ({
  id,
  projectId: "p",
  title: id,
  description: "",
  status,
  priority: "none",
  assigneeId: "u",
  dueDate,
  dueAt: null,
  version: 1,
  sourceMessageId: null,
  createdAt: "2026-09-24T00:00:00.000Z",
  updatedAt: "2026-09-24T00:00:00.000Z",
  completedAt: status === "done" ? "2026-09-24T00:00:00.000Z" : null,
});
describe("shared dates, filtering and boundaries", () => {
  it("uses Tokyo date across UTC midnight and sets date-only reminders to 09:00 JST", () => {
    expect(tokyoDate(new Date("2026-09-24T15:00:00.000Z"))).toBe("2026-09-25");
    expect(reminderTime({ dueDate: "2026-09-25", dueAt: null })).toBe(
      "2026-09-25T00:00:00.000Z",
    );
    expect(
      reminderTime({ dueDate: null, dueAt: "2026-09-25T01:30:00.000Z" }),
    ).toBe("2026-09-25T01:30:00.000Z");
  });
  it("rejects impossible dates, mutually exclusive deadlines and too many attachments", () => {
    expect(
      taskFieldsSchema.safeParse({ title: "x", dueDate: "2026-02-29" }).success,
    ).toBe(false);
    expect(
      taskFieldsSchema.safeParse({ title: "x", dueDate: "2028-02-29" }).success,
    ).toBe(true);
    expect(
      taskFieldsSchema.safeParse({
        title: "x",
        dueDate: "2026-09-25",
        dueAt: "2026-09-25T00:00:00Z",
      }).success,
    ).toBe(false);
    expect(
      taskFieldsSchema.safeParse({
        title: "x",
        attachmentIds: Array.from({ length: 6 }, (_, i) => `f${i}`),
      }).success,
    ).toBe(false);
  });
  it("applies the same task predicate to all view kinds", () => {
    const tasks = [
      task("a", "2026-09-25"),
      task("b", "2026-09-26", "done"),
      { ...task("c", null), assigneeId: null },
    ];
    for (const type of ["list", "calendar", "board", "cards"] as const) {
      const filtered = filterTasks(
        tasks,
        { ...DEFAULT_LAYOUT.views[0], type, status: "todo", assignee: "me" },
        "u",
      );
      expect(filtered.map((t) => t.id)).toEqual(["a"]);
    }
  });
  it("rejects duplicate view IDs and protects download filenames", () => {
    expect(
      layoutSchema.safeParse({
        ...DEFAULT_LAYOUT,
        views: [DEFAULT_LAYOUT.views[0], DEFAULT_LAYOUT.views[0]],
      }).success,
    ).toBe(false);
    expect(safeFileName("../a\n\r\u0000b.pdf")).toBe(".._a___b.pdf");
    expect(safeFileName("日本語.pdf")).toBe("日本語.pdf");
    expect(
      matchesFileSignature(
        "application/pdf",
        new TextEncoder().encode("<html>"),
      ),
    ).toBe(false);
    expect(
      matchesFileSignature(
        "image/png",
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      ),
    ).toBe(true);
  });
});

it("includes exactly seven Tokyo calendar days and detects timed overdue tasks", () => {
  const now = new Date("2026-09-25T03:00:00Z");
  const tasks = [
    task("today", "2026-09-25"),
    task("six", "2026-10-01"),
    task("seven", "2026-10-02"),
  ];
  expect(
    filterTasks(
      tasks,
      { ...DEFAULT_LAYOUT.views[0], period: "week" },
      "u",
      now,
    ).map((t) => t.id),
  ).toEqual(["today", "six"]);
  const timed = { ...task("late", null), dueAt: "2026-09-25T02:00:00Z" };
  expect(
    filterTasks(
      [timed],
      { ...DEFAULT_LAYOUT.views[0], period: "overdue" },
      "u",
      now,
    ),
  ).toHaveLength(1);
});

it("keeps Unicode filenames well-formed when trimming", () => {
  const name = safeFileName(`x${"🗒".repeat(100)}.pdf`);
  expect(() => encodeURIComponent(name)).not.toThrow();
});
