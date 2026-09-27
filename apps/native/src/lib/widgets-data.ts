import { tokyoDate } from "@taskroom/shared";
import type { api } from "./api";

export type WidgetRead = Awaited<ReturnType<typeof api.widgets.read>>;
export interface WidgetPayload {
  updatedAt: string;
  updatedLabel: string;
  expiresAt: number;
  slots: Array<{
    slot: number;
    title: string;
    kind: "mine" | "calendar" | "project";
    tasks: Array<{ id: string; title: string; dueDate: string | null }>;
    days: Array<{ label: string; count: number }>;
  }>;
}
export function widgetPayload(data: WidgetRead): WidgetPayload {
  const today = tokyoDate();
  const first = new Date(`${today}T00:00:00Z`).getTime();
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
      kind: slot.kind,
      tasks: slot.tasks.slice(0, 8).map((task) => ({
        id: task.id,
        title: task.title,
        dueDate: task.dueDate ?? (task.dueAt ? tokyoDate(task.dueAt) : null),
      })),
      days: Array.from({ length: 7 }, (_, index) => {
        const date = new Date(first + index * 86400_000);
        const day = date.toISOString().slice(0, 10);
        return {
          label: `${date.getUTCDate()}${["日", "月", "火", "水", "木", "金", "土"][date.getUTCDay()]}`,
          count: slot.days.find((item) => item.date === day)?.count ?? 0,
        };
      }),
    })),
  };
}
export function emptyWidgetPayload(): WidgetPayload {
  return { updatedAt: "", updatedLabel: "", expiresAt: 0, slots: [] };
}
