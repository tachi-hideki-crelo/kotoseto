import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { monthGrid } from "../apps/native/src/lib/calendar";
import {
  linkedWidget,
  parseHomeLink,
  tasksForWidget,
  usableWidget,
} from "../apps/native/src/lib/home-link";
import type { WidgetSlot } from "../packages/api/src/mobile";
import type { Task } from "../packages/shared/src";

const config: WidgetSlot = {
  slot: 2,
  kind: "calendar",
  projectId: "project-web",
  assignee: "me",
  period: "today",
  priority: "high",
  sort: "due",
  name: null,
  addButton: false,
};
function task(id: string, patch: Partial<Task> = {}): Task {
  return {
    id,
    projectId: "project-web",
    title: id,
    description: "",
    status: "todo",
    priority: "high",
    assigneeId: "owner",
    dueDate: "2026-10-10",
    dueAt: null,
    sourceMessageId: null,
    version: 1,
    createdAt: "2026-10-10T00:00:00Z",
    updatedAt: "2026-10-10T00:00:00Z",
    completedAt: null,
    ...patch,
  };
}
it("opens the requested app sections and preserves the month and widget scope", () => {
  expect(
    parseHomeLink({ mode: "calendar", widget: "2", month: "2026-11" }),
  ).toEqual({ mode: "calendar", widget: 2, month: "2026-11" });
  expect(parseHomeLink({ mode: "list", widget: "1" })).toEqual({
    mode: "list",
    widget: 1,
  });
  expect(
    parseHomeLink({
      project: "project-web",
      mode: "chat",
      message: "message-1",
    }),
  ).toMatchObject({ mode: "chat", project: "project-web" });
  expect(parseHomeLink({})).toBeNull();
  for (const invalid of [
    { widget: "5" },
    { widget: "1.5" },
    { mode: "widgets" },
    { month: "2026-13" },
    { project: "../foreign" },
    { mode: ["list", "calendar"] },
  ])
    expect(() => parseHomeLink(invalid)).toThrow();
});
it("calendar navigation overrides the time period, keeps the saved project, owner and priority, and keeps completed tasks only on calendars", () => {
  const data = [
    task("next-month", { dueDate: "2026-11-01" }),
    task("today"),
    task("completed", { status: "done" }),
    task("someone-else", { assigneeId: "member" }),
    task("other-project", { projectId: "other" }),
    task("low", { priority: "low" }),
  ];
  expect(
    tasksForWidget(data, config, "owner", true, "2026-10-10").map(
      (item) => item.id,
    ),
  ).toEqual(["next-month", "today", "completed"]);
  expect(
    tasksForWidget(data, config, "owner", false, "2026-10-10").map(
      (item) => item.id,
    ),
  ).toEqual(["today"]);
});
it("task list widget filters honor a seven-day boundary, unassigned tasks and mine", () => {
  const data = [
    task("first"),
    task("last", { dueDate: "2026-10-16" }),
    task("too-late", { dueDate: "2026-10-17" }),
    task("yesterday", { dueDate: "2026-10-09" }),
    task("no-date", { dueDate: null }),
    task("unassigned", { assigneeId: null }),
  ];
  expect(
    tasksForWidget(
      data,
      { ...config, kind: "mine", assignee: "all", period: "week" },
      "owner",
      false,
      "2026-10-10",
    ).map((item) => item.id),
  ).toEqual(["first", "last"]);
  expect(
    tasksForWidget(
      data,
      { ...config, assignee: "unassigned", period: "all" },
      "owner",
      false,
      "2026-10-10",
    ).map((item) => item.id),
  ).toEqual(["unassigned"]);
});
it("the app calendar matches Monday-first rows and covers leap years and six-week months", () => {
  const october = monthGrid([], "2026-10");
  expect(october[0].date).toBe("2026-09-28");
  expect(october).toHaveLength(35);
  expect(
    monthGrid([], "2024-02").find((day) => day.date === "2024-02-29")?.inMonth,
  ).toBe(true);
  expect(monthGrid([], "2026-03")).toHaveLength(42);
});

it("opens the home from a widget tap even when the app is already showing another screen", () => {
  expect(parseHomeLink({ mode: "page" })).toEqual({ mode: "page" });
  // A bare root link is ignored by the running app, so the widget must name the home mode.
  expect(parseHomeLink({})).toBeNull();
  const source = readFileSync(
    "apps/native/modules/kotoseto-glance/android/src/main/java/dev/crelo/kotoseto/glance/KotosetoGlanceModule.kt",
    "utf8",
  );
  expect(source).toContain(
    'val route = if (content.noteList) "kotoseto:///?mode=notes" else "kotoseto:///?mode=page"',
  );
});

it("opens the memo list from a memo widget and a memo from its row", () => {
  expect(parseHomeLink({ mode: "notes", note: "note-1" })).toEqual({
    mode: "notes",
    note: "note-1",
  });
  expect(() => parseHomeLink({ mode: "notes", note: "../x" })).toThrow();
  const source = readFileSync(
    "apps/native/modules/kotoseto-glance/android/src/main/java/dev/crelo/kotoseto/glance/KotosetoGlanceModule.kt",
    "utf8",
  );
  expect(source).toContain(
    'Uri.parse("kotoseto:///?mode=notes&note=$' + '{note.id}")',
  );
  expect(source).toContain("clickable(actionStartActivity(noteIntent))");
  const home = readFileSync("apps/native/src/app/index.tsx", "utf8");
  expect(home).toContain("openNoteId={noteTarget}");
  const notes = readFileSync("apps/native/src/components/Notes.tsx", "utf8");
  // A widget link never replaces an open editor, and a superseded fetch never clears the next target.
  expect(notes).toContain("編集中のメモを閉じてから開いてください");
  expect(notes).toContain("if (current && !editing.current) setEditor(note)");
  expect(notes).toContain("if (current) noteOpened.current?.()");
});

it("opens an empty memo from the memo widget's add button", () => {
  expect(parseHomeLink({ mode: "notes", note: "new" })).toEqual({
    mode: "notes",
    note: "new",
  });
  const source = readFileSync(
    "apps/native/modules/kotoseto-glance/android/src/main/java/dev/crelo/kotoseto/glance/KotosetoGlanceModule.kt",
    "utf8",
  );
  expect(source).toContain('Uri.parse("kotoseto:///?mode=notes&note=new")');
  expect(source).toContain("if (content.addButton)");
  const notes = readFileSync("apps/native/src/components/Notes.tsx", "utf8");
  expect(notes).toContain("if (openNoteId === NEW_NOTE_LINK)");
  // Waiting for the first sync keeps the request instead of dropping it.
  expect(notes).toContain(
    'setError("接続すると新しいメモを開きます");\n        return;',
  );
  expect(notes).toContain('setEditor("new");\n      noteOpened.current?.();');
});

it("opens a task's details from its title on the widget and keeps home under deep links", () => {
  const source = readFileSync(
    "apps/native/modules/kotoseto-glance/android/src/main/java/dev/crelo/kotoseto/glance/KotosetoGlanceModule.kt",
    "utf8",
  );
  expect(source).toContain('Uri.parse("kotoseto:///task/$' + '{task.id}")');
  expect(source).toContain("clickable(actionStartActivity(taskIntent))");
  const layout = readFileSync("apps/native/src/app/_layout.tsx", "utf8");
  expect(layout).toContain(
    'export const unstable_settings = { anchor: "index" }',
  );
});

it("refuses a widget link to a slot the plan has locked, before its project", () => {
  const slot = { ...config, slot: 3, accessRevoked: false };
  const projects = [{ id: "project-web" }];
  expect(linkedWidget([slot], 3, projects)).toBe(slot);
  // An older server does not send locked.
  expect(linkedWidget([{ ...slot, locked: false }], 3, projects).slot).toBe(3);
  for (const known of [projects, []])
    expect(() => linkedWidget([{ ...slot, locked: true }], 3, known)).toThrow(
      "この表示枠は、今のプランでは使えません",
    );
  for (const [slots, known] of [
    [[slot], []],
    [[{ ...slot, accessRevoked: true }], projects],
    [[], projects],
  ] as const)
    expect(() => linkedWidget(slots, 3, known)).toThrow(
      "ウィジェットのアクセス権を確認してください",
    );
});

it("closes an open widget when the plan no longer covers its slot", () => {
  const third = { ...config, slot: 3 };
  expect(usableWidget(third, "free")).toBeNull();
  expect(usableWidget(config, "free")).toBe(config);
  expect(usableWidget(third, "plus")).toBe(third);
  // The limits are switched off.
  expect(usableWidget(third, undefined)).toBe(third);
  expect(usableWidget(null, "free")).toBeNull();
  // Only a change of the plan closes it: a link just opened may be ahead of the
  // plan in the snapshot.
  const home = readFileSync("apps/native/src/app/index.tsx", "utf8");
  expect(home).toMatch(
    /setWidgetConfig\(\(current\) => usableWidget\(current, plan\)\);\s*\}, \[plan\]\);/,
  );
});
