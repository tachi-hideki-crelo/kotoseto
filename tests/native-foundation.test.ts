import { describe, expect, it } from "vitest";
import {
  parseTaskCache,
  serializeTaskCache,
} from "../apps/native/src/lib/cache-data";
import { monthGrid } from "../apps/native/src/lib/calendar";
import {
  deadlineFields,
  deadlineInput,
  deadlineTimeInput,
} from "../apps/native/src/lib/deadline-input";
import { operationFor } from "../apps/native/src/lib/operation";
import {
  CACHE_TTL,
  type Snapshot,
  type Task,
  taskFieldsSchema,
} from "../packages/shared/src/index";

const task: Task = {
  id: "task-1",
  projectId: "project-1",
  title: "確認",
  description: "",
  status: "todo",
  priority: "medium",
  assigneeId: null,
  dueDate: null,
  dueAt: "2026-09-30T15:30:00Z",
  sourceMessageId: null,
  version: 1,
  createdAt: "2026-09-27T00:00:00Z",
  updatedAt: "2026-09-27T00:00:00Z",
  completedAt: null,
};
const snapshot = {
  user: { id: "user-a", name: "A", email: "a@example.com", image: null },
  projects: [],
  people: [],
  tasks: [task],
  messages: [{ id: "message-1", body: "private conversation" }],
  attachments: [{ id: "attachment-1", name: "private.pdf" }],
  notifications: [{ id: "notification-1", title: "private notice" }],
  layout: { theme: "system", views: [] },
  layoutVersion: 1,
  serverTime: "2026-09-27T00:00:00Z",
} as unknown as Snapshot;

describe("native task cache and calendar", () => {
  it("keeps only tasks for the signed-in user within 24 hours", () => {
    const savedAt = Date.parse("2026-09-27T00:00:00Z");
    const raw = serializeTaskCache(snapshot, savedAt);
    expect(raw).not.toContain("private conversation");
    expect(raw).not.toContain("private.pdf");
    expect(raw).not.toContain("private notice");
    expect(parseTaskCache(raw, "user-a", savedAt + 1000)?.tasks).toEqual([
      task,
    ]);
    expect(parseTaskCache(raw, "user-b", savedAt + 1000)).toBeNull();
    expect(parseTaskCache(raw, "user-a", savedAt + CACHE_TTL)).toBeNull();
    expect(parseTaskCache(raw, "user-a", savedAt - 1)).toBeNull();
    expect(parseTaskCache("invalid", "user-a", savedAt)).toBeNull();
  });

  it("places timed deadlines on the Tokyo calendar date", () => {
    const days = monthGrid([task], "2026-10");
    expect(days).toHaveLength(42);
    expect(days.find((day) => day.date === "2026-10-01")?.tasks).toEqual([
      task,
    ]);
    expect(days.find((day) => day.date === "2026-09-30")?.tasks).toEqual([]);
  });

  it("preserves or converts timed deadlines using Tokyo time", () => {
    expect(deadlineInput(task)).toBe("2026-10-01");
    expect(deadlineTimeInput(task)).toBe("00:30");
    const unchanged = deadlineFields(task, "2026-10-01", "00:30");
    expect(unchanged).toEqual({
      dueDate: null,
      dueAt: task.dueAt,
    });
    expect(
      taskFieldsSchema.safeParse({ title: "確認", ...unchanged }).success,
    ).toBe(true);
    expect(deadlineFields(task, "2026-10-02", "00:30")).toEqual({
      dueDate: null,
      dueAt: "2026-10-01T15:30:00.000Z",
    });
    expect(deadlineFields(task, "2026-10-02", "")).toEqual({
      dueDate: "2026-10-02",
      dueAt: null,
    });
    expect(deadlineFields(task, "", "")).toEqual({
      dueDate: null,
      dueAt: null,
    });
    expect(deadlineFields(task, "2026-02-30", "10:00")).toBeNull();
    expect(deadlineFields(task, "2026-10-01", "24:00")).toBeNull();
    expect(deadlineFields(task, "", "10:00")).toBeNull();
  });
});

it("reuses a mutation ID for an identical retry and changes it with the input", () => {
  let sequence = 0;
  const createId = () => `operation-${++sequence}`;
  const first = operationFor(null, { title: "A" }, createId);
  expect(operationFor(first, { title: "A" }, createId).id).toBe(first.id);
  expect(operationFor(first, { title: "B" }, createId).id).not.toBe(first.id);
  expect(sequence).toBe(2);
});
