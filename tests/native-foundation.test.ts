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
import { uploadMetadata } from "../apps/native/src/lib/file-policy";
import { hasMention, mentionToken } from "../apps/native/src/lib/mentions";
import { operationFor } from "../apps/native/src/lib/operation";
import { taskSource } from "../apps/native/src/lib/task-source";
import {
  CACHE_TTL,
  DEFAULT_LAYOUT,
  MAX_FILE_SIZE,
  type Message,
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
  layout: DEFAULT_LAYOUT,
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
    expect(days).toHaveLength(35);
    expect(days[0].date).toBe("2026-09-28");
    expect(days.at(-1)?.date).toBe("2026-11-01");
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

it("accepts an exact 20 MiB document and rejects unsupported or oversized files", () => {
  expect(uploadMetadata("report.pdf", MAX_FILE_SIZE)).toEqual({
    name: "report.pdf",
    size: MAX_FILE_SIZE,
    mime: "application/pdf",
  });
  expect(uploadMetadata("資料\\2026.png", 8).name).toBe("資料_2026.png");
  expect(() => uploadMetadata("report.pdf", MAX_FILE_SIZE + 1)).toThrow("20MB");
  expect(() => uploadMetadata("report.pdf", 0)).toThrow("20MB");
  expect(() => uploadMetadata("script.exe", 8)).toThrow(
    "画像・PDF・Office文書",
  );
});

it("loads a paged chat message and its attachments for task conversion", () => {
  const message: Message = {
    id: "old-message",
    projectId: "project-1",
    authorId: "user-a",
    body: "古い投稿",
    version: 1,
    createdAt: "2026-09-25T00:00:00Z",
    updatedAt: "2026-09-25T00:00:00Z",
    taskId: null,
    mentions: [],
  };
  const file = {
    id: "file-1",
    projectId: "project-1",
    name: "report.pdf",
    mime: "application/pdf",
    size: 100,
    createdAt: "2026-09-25T00:00:00Z",
    targetType: "message" as const,
    targetId: message.id,
  };
  const fetched = { message, attachments: [file] };
  expect(taskSource(snapshot, message.id, fetched)).toEqual(fetched);
  expect(taskSource(snapshot, "another-message", fetched)).toBeNull();
  expect(taskSource(snapshot, message.id, null)).toBeNull();
});

it("distinguishes members with the same name and ignores removed mentions", () => {
  const first = { id: "user-a", name: "佐藤", email: "a@example.com" };
  const second = { id: "user-b", name: "佐藤", email: "b@example.com" };
  const firstToken = mentionToken(first, [first, second]);
  const secondToken = mentionToken(second, [first, second]);
  expect(firstToken).not.toBe(secondToken);
  expect(hasMention(`確認をお願いします ${firstToken}。`, firstToken)).toBe(
    true,
  );
  expect(hasMention(`確認をお願いします ${firstToken}。`, secondToken)).toBe(
    false,
  );
  expect(hasMention(`確認をお願いします ${firstToken}さん`, firstToken)).toBe(
    false,
  );
  expect(hasMention("確認をお願いします", firstToken)).toBe(false);
});
