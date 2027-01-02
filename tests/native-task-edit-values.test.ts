import type { Task } from "@taskroom/shared";
import { expect, it } from "vitest";
import {
  taskEditValues,
  taskEditValuesChanged,
} from "../apps/native/src/lib/task-edit-values";

const task = {
  title: "企画書",
  description: "",
  status: "todo",
  priority: "none",
  assigneeId: null,
  startDate: null,
  startAt: null,
  dueDate: null,
  dueAt: "2026-12-27T00:30:00.000Z",
} as Task;

it("reads the form's values from a task, in Japan time", () => {
  expect(taskEditValues(task)).toEqual({
    title: "企画書",
    description: "",
    status: "todo",
    priority: "none",
    assigneeId: null,
    startDate: "",
    startTime: "",
    dueDate: "2026-12-27",
    dueTime: "09:30",
    categories: "",
  });
  expect(
    taskEditValues({ ...task, startDate: "2026-12-01" } as Task).startDate,
  ).toBe("2026-12-01");
});

it("finds a change in any one field, and none once it is typed back", () => {
  const start = taskEditValues(task);
  expect(taskEditValuesChanged(start, { ...start })).toBe(false);
  for (const change of [
    { title: "企画書2" },
    { description: "補足" },
    { status: "done" as const },
    { priority: "high" as const },
    { assigneeId: "someone" },
    { startDate: "2026-12-01" },
    { startTime: "08:00" },
    { dueDate: "" },
    { dueTime: "" },
    { categories: "design" },
  ])
    expect(taskEditValuesChanged(start, { ...start, ...change })).toBe(true);
});

it("does not count the order categories were picked in", () => {
  const values = (categoryIds: string[]) =>
    taskEditValues({ ...task, categoryIds } as Task);
  const start = values(["design", "shop"]);
  expect(taskEditValuesChanged(start, values(["shop", "design"]))).toBe(false);
  expect(taskEditValuesChanged(start, values(["shop"]))).toBe(true);
});

it("compares a time still being typed by what it would be saved as", () => {
  const start = { ...taskEditValues(task), dueTime: "09:00" };
  expect(taskEditValuesChanged(start, { ...start, dueTime: "9" })).toBe(false);
  expect(taskEditValuesChanged(start, { ...start, dueTime: "10" })).toBe(true);
  // Not a time: still input that would be lost.
  expect(taskEditValuesChanged(start, { ...start, dueTime: "99" })).toBe(true);
});

it("has nothing to lose before the task is loaded", () => {
  expect(taskEditValuesChanged(null, taskEditValues(task))).toBe(false);
});
