import { z } from "zod";

export const statusSchema = z.enum(["todo", "in_progress", "done"]);
export const prioritySchema = z.enum([
  "none",
  "low",
  "medium",
  "high",
  "urgent",
]);
export type Status = z.infer<typeof statusSchema>;
export type Priority = z.infer<typeof prioritySchema>;
export const STATUS_LABELS: Record<Status, string> = {
  todo: "未着手",
  in_progress: "進行中",
  done: "完了",
};
export const PRIORITY_LABELS: Record<Priority, string> = {
  none: "未設定",
  low: "低",
  medium: "中",
  high: "高",
  urgent: "緊急",
};
export const PRIORITY_ORDER: Record<Priority, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
};
export const PROJECT_COLORS = [
  "#62866b",
  "#c27b61",
  "#6686b0",
  "#a180ad",
  "#bf9c50",
  "#698e94",
];
export const idSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[\w-]+$/);
export const operationSchema = z.object({ operationId: z.uuid() });
const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const date = new Date(`${v}T00:00:00Z`);
    return (
      !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === v
    );
  }, "有効な日付を指定してください");
export const taskFieldsSchema = z
  .object({
    title: z.string().trim().min(1, "タイトルを入力してください").max(200),
    description: z.string().max(10000).default(""),
    status: statusSchema.default("todo"),
    priority: prioritySchema.default("none"),
    assigneeId: idSchema.nullable().default(null),
    dueDate: dateOnly.nullable().default(null),
    dueAt: z.iso.datetime({ offset: true }).nullable().default(null),
    attachmentIds: z.array(idSchema).max(5).default([]),
  })
  .refine(
    (v) => !(v.dueDate && v.dueAt),
    "期限は日付か日時のどちらかを指定してください",
  );
export type TaskFields = z.infer<typeof taskFieldsSchema>;
export const viewSchema = z.object({
  id: idSchema,
  title: z.string().trim().min(1).max(80),
  type: z.enum(["list", "calendar", "board", "cards"]),
  width: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  projectId: idSchema.nullable().default(null),
  status: z.union([statusSchema, z.literal("all")]).default("all"),
  assignee: z.enum(["all", "me", "unassigned"]).default("all"),
  priority: z.union([prioritySchema, z.literal("all")]).default("all"),
  sort: z.enum(["due", "priority", "updated"]).default("due"),
  period: z.enum(["all", "today", "week", "overdue"]).default("all"),
});
export const layoutSchema = z
  .object({
    views: z.array(viewSchema).min(1).max(12),
    theme: z.enum(["light", "dark", "system"]).default("system"),
  })
  .refine(
    (v) => new Set(v.views.map((view) => view.id)).size === v.views.length,
    "ビューIDが重複しています",
  );
export type ViewConfig = z.infer<typeof viewSchema>;
export type Layout = z.infer<typeof layoutSchema>;
export const DEFAULT_LAYOUT: Layout = {
  theme: "system",
  views: [
    {
      id: "view-list",
      title: "タスク一覧",
      type: "list",
      width: 2,
      projectId: null,
      status: "all",
      assignee: "all",
      priority: "all",
      sort: "due",
      period: "all",
    },
    {
      id: "view-calendar",
      title: "カレンダー",
      type: "calendar",
      width: 1,
      projectId: null,
      status: "all",
      assignee: "all",
      priority: "all",
      sort: "due",
      period: "all",
    },
    {
      id: "view-board",
      title: "進行状況",
      type: "board",
      width: 3,
      projectId: null,
      status: "all",
      assignee: "all",
      priority: "all",
      sort: "due",
      period: "all",
    },
  ],
};
export interface Person {
  id: string;
  name: string;
  email: string;
  image: string | null;
}
export interface Project {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  color: string;
  role: "admin" | "member";
  createdAt: string;
}
export interface Task extends Omit<TaskFields, "attachmentIds"> {
  id: string;
  projectId: string;
  version: number;
  sourceMessageId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}
export interface Message {
  id: string;
  projectId: string;
  authorId: string;
  body: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  taskId: string | null;
  mentions: string[];
}
export interface Attachment {
  id: string;
  projectId: string;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
  targetType: "task" | "message";
  targetId: string;
}
export interface Notification {
  id: string;
  projectId: string;
  kind: "assignment" | "mention" | "due";
  taskId: string | null;
  messageId: string | null;
  title: string;
  readAt: string | null;
  createdAt: string;
}
export interface Snapshot {
  user: Person;
  workspace: { id: string; name: string } | null;
  projects: Project[];
  people: (Person & { projectId: string; role: string })[];
  tasks: Task[];
  messages: Message[];
  attachments: Attachment[];
  notifications: Notification[];
  layout: Layout;
  layoutVersion: number;
  serverTime: string;
  local: boolean;
  truncated: boolean;
}
export const CACHE_TTL = 24 * 60 * 60 * 1000;
export const MAX_FILE_SIZE = 20 * 1024 * 1024;
export const ATTACHMENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const UNUSED_ATTACHMENT_RETENTION_MS = 24 * 60 * 60 * 1000;
export const ALLOWED_MIMES: Record<string, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "image/gif": ["gif"],
  "application/pdf": ["pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [
    "docx",
  ],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ["xlsx"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [
    "pptx",
  ],
};
export function tokyoDate(value: Date | string = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}
export function deadline(task: Pick<Task, "dueDate" | "dueAt">): string | null {
  return task.dueDate ?? (task.dueAt ? tokyoDate(task.dueAt) : null);
}
export function reminderTime(
  task: Pick<Task, "dueDate" | "dueAt">,
): string | null {
  return task.dueAt
    ? new Date(task.dueAt).toISOString()
    : task.dueDate
      ? new Date(`${task.dueDate}T09:00:00+09:00`).toISOString()
      : null;
}
export function filterTasks(
  tasks: Task[],
  view: ViewConfig,
  userId: string,
  now = new Date(),
): Task[] {
  const today = tokyoDate(now);
  const week = tokyoDate(new Date(now.getTime() + 6 * 86400000));
  return tasks
    .filter((t) => {
      const due = deadline(t);
      return (
        (!view.projectId || t.projectId === view.projectId) &&
        (view.status === "all" || t.status === view.status) &&
        (view.assignee === "all" ||
          (view.assignee === "me" ? t.assigneeId === userId : !t.assigneeId)) &&
        (view.priority === "all" || t.priority === view.priority) &&
        (view.period === "all" ||
          (due &&
            (view.period === "today"
              ? due === today
              : view.period === "week"
                ? due >= today && due <= week
                : (t.dueAt
                    ? Date.parse(t.dueAt) < now.getTime()
                    : due < today) && t.status !== "done")))
      );
    })
    .sort((a, b) =>
      view.sort === "priority"
        ? PRIORITY_ORDER[b.priority] - PRIORITY_ORDER[a.priority]
        : view.sort === "updated"
          ? b.updatedAt.localeCompare(a.updatedAt)
          : (reminderTime(a) ?? "9999").localeCompare(
              reminderTime(b) ?? "9999",
            ) || a.title.localeCompare(b.title, "ja"),
    );
}
export function safeFileName(name: string): string {
  return (
    Array.from(name, (char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 || char === "/" || char === "\\"
        ? "_"
        : char;
    })
      .slice(0, 180)
      .join("") || "file"
  );
}
export function matchesFileSignature(mime: string, bytes: Uint8Array): boolean {
  const starts = (...prefix: number[]) =>
    prefix.every((v, i) => bytes[i] === v);
  if (mime === "image/png") return starts(137, 80, 78, 71, 13, 10, 26, 10);
  if (mime === "image/jpeg") return starts(255, 216, 255);
  if (mime === "image/gif") return starts(71, 73, 70, 56);
  if (mime === "image/webp")
    return (
      starts(82, 73, 70, 70) &&
      bytes[8] === 87 &&
      bytes[9] === 69 &&
      bytes[10] === 66 &&
      bytes[11] === 80
    );
  if (mime === "application/pdf") return starts(37, 80, 68, 70, 45);
  if (mime.startsWith("application/vnd.openxmlformats"))
    return starts(80, 75, 3, 4);
  return false;
}
