import type { WidgetSlot } from "@taskroom/api/mobile";
import { PRIORITY_LABELS, type Project, tokyoDate } from "@taskroom/shared";
import type { api } from "./api";

export type WidgetRead = Awaited<ReturnType<typeof api.widgets.read>>;
export interface WidgetCalendarDay {
  date: string;
  label: string;
  count: number;
  inMonth: boolean;
  isToday: boolean;
}
export interface WidgetPayload {
  updatedAt: string;
  updatedLabel: string;
  expiresAt: number;
  slots: Array<{
    slot: number;
    title: string;
    configLabel: string;
    kind: "mine" | "calendar" | "project";
    available: boolean;
    config: Pick<
      WidgetSlot,
      "kind" | "projectId" | "assignee" | "period" | "priority"
    >;
    tasks: Array<{ id: string; title: string; dueDate: string | null }>;
    monthLabel: string;
    days: WidgetCalendarDay[];
  }>;
}

// Monday-first weeks, including only the rows needed to show the whole month.
export function widgetMonthDays(
  counts: Array<{ date: string; count: number }>,
  today: string,
): WidgetCalendarDay[] {
  const month = today.slice(0, 7);
  const first = new Date(`${month}-01T00:00:00Z`);
  const offset = (first.getUTCDay() + 6) % 7;
  const last = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  );
  const length = Math.ceil((offset + last.getUTCDate()) / 7) * 7;
  const byDate = new Map(counts.map((day) => [day.date, day.count]));
  return Array.from({ length }, (_, index) => {
    const day = new Date(first.getTime() + (index - offset) * 86400_000);
    const date = day.toISOString().slice(0, 10);
    const inMonth = date.startsWith(month);
    return {
      date,
      label: String(day.getUTCDate()),
      count: inMonth ? (byDate.get(date) ?? 0) : 0,
      inMonth,
      isToday: date === today,
    };
  });
}
export function widgetConfigLabel(slot: WidgetSlot): string {
  const period = {
    today: "今日",
    week: "今後7日間",
    month: "今月",
    all: "全期間",
  };
  const assignee = { me: "自分", all: "全員", unassigned: "担当なし" };
  return [
    period[slot.period],
    assignee[slot.kind === "mine" ? "me" : slot.assignee],
    slot.priority === "all" ? "全優先度" : PRIORITY_LABELS[slot.priority],
  ].join(" · ");
}

export function widgetDisplayData(
  data: WidgetRead,
  projects: Pick<Project, "id" | "name">[],
): WidgetRead {
  const allowedProjects = new Set(projects.map((project) => project.id));
  return {
    ...data,
    slots: data.slots.map((slot) => {
      if (
        slot.accessRevoked ||
        (slot.projectId && !allowedProjects.has(slot.projectId))
      )
        return {
          ...slot,
          title:
            slot.kind === "project"
              ? "プロジェクトを選択"
              : slot.kind === "mine"
                ? "自分のタスク"
                : "カレンダー",
          accessRevoked: true,
          tasks: [],
          days: [],
        };
      const accessible = {
        ...slot,
        tasks: slot.tasks.filter((task) => allowedProjects.has(task.projectId)),
      };
      if (!slot.projectId || slot.kind === "project") return accessible;
      const project = projects.find((item) => item.id === slot.projectId);
      return project
        ? { ...accessible, title: `${slot.title} · ${project.name}` }
        : accessible;
    }),
  };
}

export function widgetPayload(data: WidgetRead): WidgetPayload {
  const today = tokyoDate();
  const monthLabel = `${Number(today.slice(0, 4))}年${Number(today.slice(5, 7))}月`;
  return {
    updatedAt: data.updatedAt,
    updatedLabel: new Date(data.updatedAt).toLocaleString("ja-JP", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }),
    expiresAt: Date.now() + 24 * 3600_000,
    slots: data.slots.map((slot) => ({
      slot: slot.slot,
      title: slot.title,
      configLabel: slot.accessRevoked
        ? "プロジェクトを選び直してください"
        : widgetConfigLabel(slot),
      kind: slot.kind,
      available: !slot.accessRevoked,
      config: {
        kind: slot.kind,
        projectId: slot.projectId,
        assignee: slot.assignee,
        period: slot.period,
        priority: slot.priority,
      },
      tasks: (slot.kind === "calendar" ? [] : slot.tasks.slice(0, 8)).map(
        (task) => ({
          id: task.id,
          title: task.title,
          dueDate: task.dueDate ?? (task.dueAt ? tokyoDate(task.dueAt) : null),
        }),
      ),
      monthLabel,
      days: slot.kind === "calendar" ? widgetMonthDays(slot.days, today) : [],
    })),
  };
}
export function emptyWidgetPayload(): WidgetPayload {
  return { updatedAt: "", updatedLabel: "", expiresAt: 0, slots: [] };
}
