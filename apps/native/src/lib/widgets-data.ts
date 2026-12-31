import type { WidgetSlot } from "@taskroom/api/mobile";
import {
  type CompletedTaskVisibility,
  PRIORITY_LABELS,
  type Priority,
  type Project,
  tokyoDate,
  UNTITLED_NOTE,
} from "@taskroom/shared";
import type { api } from "./api";
import { deadlineTimeInput } from "./deadline-input";

// Content older than a day is still shown, marked with the time of its sync.
export const widgetStaleMs = 24 * 3600_000;
// After this the widget shows only the message to open the app.
export const widgetLifetimeMs = 7 * 24 * 3600_000;
// How long the Android widget may use the app's login for its own requests.
export const widgetSessionMs = 24 * 3600_000;

export type WidgetTheme = "light" | "dark" | "system";
export type WidgetRead = Awaited<ReturnType<typeof api.widgets.read>> & {
  theme?: WidgetTheme;
  hideCompleted?: boolean;
};
export interface WidgetCalendarDay {
  date: string;
  label: string;
  count: number;
  inMonth: boolean;
  isToday: boolean;
}
export interface WidgetRange {
  start: string;
  end: string;
  done: boolean;
}
// One week's piece of a range bar, by Monday-first column (0-6) and lane.
export interface WidgetBarSegment {
  lane: number;
  from: number;
  to: number;
  // True where the range really starts or ends, not where the week cuts it.
  starts: boolean;
  ends: boolean;
  done: boolean;
}
export interface WidgetPayload {
  updatedAt: string;
  theme: WidgetTheme;
  // "Hide on completion" removes a task from the widget as soon as it is checked.
  hideCompleted: boolean;
  updatedLabel: string;
  staleAt: number;
  // Set only on the iOS timeline entries that show stale content.
  staleLabel: string;
  expiresAt: number;
  slots: Array<{
    slot: number;
    title: string;
    // Set only when the user named the widget.
    name: string;
    configLabel: string;
    kind: WidgetSlot["kind"];
    available: boolean;
    config: Pick<
      WidgetSlot,
      "kind" | "projectId" | "assignee" | "period" | "priority" | "sort"
    >;
    tasks: Array<{
      id: string;
      title: string;
      dueDate: string | null;
      dueLabel: string;
      priority: Priority;
      // Empty when no priority is set.
      priorityLabel: string;
    }>;
    monthLabel: string;
    days: WidgetCalendarDay[];
    // Tasks with both a start and a deadline, drawn as bars on the calendar.
    ranges: WidgetRange[];
    // The newest memos, for a memo widget only.
    notes: Array<{ id: string; title: string; preview: string }>;
    // A memo widget shows an "add memo" button.
    addButton: boolean;
  }>;
}

// Lays out each range across one week, giving overlapping bars separate lanes.
// Bars beyond maxLanes are left out. Mirrors widgetBarSegments in the Android widget.
export function widgetBarSegments(
  ranges: WidgetRange[],
  week: string[],
  maxLanes: number,
): WidgetBarSegment[] {
  const first = week[0];
  const last = week[week.length - 1];
  const lanes: number[] = [];
  const result: WidgetBarSegment[] = [];
  const sorted = ranges
    .filter((range) => range.start <= last && range.end >= first)
    .sort(
      (a, b) => a.start.localeCompare(b.start) || b.end.localeCompare(a.end),
    );
  for (const range of sorted) {
    const from = range.start < first ? 0 : week.indexOf(range.start);
    const to = range.end > last ? week.length - 1 : week.indexOf(range.end);
    if (from < 0 || to < 0) continue;
    let lane = lanes.findIndex((end) => end < from);
    if (lane < 0) lane = lanes.length;
    if (lane >= maxLanes) continue;
    lanes[lane] = to;
    result.push({
      lane,
      from,
      to,
      starts: range.start >= first,
      ends: range.end <= last,
      done: range.done,
    });
  }
  return result;
}

// The widget scrolls through every task the server returns.
const widgetTaskLimit = 50;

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
// "10/24" for a date-only deadline, "10/24 18:30" when a time is set (JST).
export function widgetDueLabel(
  dueDate: string | null | undefined,
  dueAt: string | null | undefined,
): string {
  const date = dueDate ?? (dueAt ? tokyoDate(dueAt) : null);
  if (!date) return "";
  const day = `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
  if (dueDate || !dueAt) return day;
  const time = deadlineTimeInput({ dueDate: null, dueAt });
  return `${day} ${time}`;
}
export function widgetConfigLabel(slot: WidgetSlot): string {
  if (slot.kind === "notes") return "更新が新しい順";
  const period = {
    today: "今日",
    week: "今後7日間",
    month: "今月",
    all: "全期間",
    none: "期限未設定",
  };
  const assignee = { me: "自分", all: "全員", unassigned: "担当なし" };
  return [
    period[slot.period],
    assignee[slot.kind === "mine" ? "me" : slot.assignee],
    slot.priority === "all" ? "全優先度" : PRIORITY_LABELS[slot.priority],
  ].join(" · ");
}

export function widgetPriorityLabel(priority: Priority): string {
  return priority === "none" ? "" : PRIORITY_LABELS[priority];
}

export function widgetDisplayData(
  data: WidgetRead,
  projects: Pick<Project, "id" | "name">[],
  theme?: WidgetTheme,
  completedTaskVisibility?: CompletedTaskVisibility,
): WidgetRead {
  const allowedProjects = new Set(projects.map((project) => project.id));
  return {
    ...data,
    theme: theme ?? data.theme,
    hideCompleted:
      completedTaskVisibility === undefined
        ? data.hideCompleted
        : completedTaskVisibility === "immediate",
    slots: data.slots.map((slot) => {
      // The server names a slot the plan does not cover. That comes before a
      // lost project, which choosing another one would not solve.
      if (slot.locked)
        return {
          ...slot,
          name: null,
          accessRevoked: false,
          addButton: false,
          tasks: [],
          days: [],
          ranges: [],
          notes: [],
        };
      if (
        slot.accessRevoked ||
        (slot.projectId && !allowedProjects.has(slot.projectId))
      )
        return {
          ...slot,
          title: slot.name
            ? slot.name
            : slot.kind === "project"
              ? "プロジェクトを選択"
              : slot.kind === "mine"
                ? "自分のタスク"
                : slot.kind === "notes"
                  ? "メモ"
                  : "カレンダー",
          accessRevoked: true,
          tasks: [],
          days: [],
          ranges: [],
          notes: [],
        };
      const accessible = {
        ...slot,
        tasks: slot.tasks.filter((task) => allowedProjects.has(task.projectId)),
      };
      if (!slot.projectId || slot.kind === "project" || slot.name)
        return accessible;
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
    theme: data.theme ?? "system",
    hideCompleted: data.hideCompleted ?? false,
    updatedLabel: new Date(data.updatedAt).toLocaleString("ja-JP", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }),
    staleAt: Date.now() + widgetStaleMs,
    staleLabel: "",
    expiresAt: Date.now() + widgetLifetimeMs,
    slots: data.slots.map((slot) => {
      // The placed widgets head a calendar with its month, never its title, so
      // a locked one is drawn as a list to show why it is empty.
      const kind = slot.locked && slot.kind === "calendar" ? "mine" : slot.kind;
      return {
        slot: slot.slot,
        title: slot.title,
        name: slot.name ?? "",
        // A locked slot's saved filters say nothing about what it shows.
        configLabel: slot.locked
          ? ""
          : slot.accessRevoked
            ? "プロジェクトを選び直してください"
            : widgetConfigLabel(slot),
        kind,
        available: !slot.accessRevoked,
        config: {
          kind: slot.kind,
          projectId: slot.projectId,
          assignee: slot.assignee,
          period: slot.period,
          priority: slot.priority,
          sort: slot.sort,
        },
        tasks: (kind === "calendar" || kind === "notes"
          ? []
          : slot.tasks.slice(0, widgetTaskLimit)
        ).map((task) => ({
          id: task.id,
          title: task.title,
          dueDate: task.dueDate ?? (task.dueAt ? tokyoDate(task.dueAt) : null),
          dueLabel: widgetDueLabel(task.dueDate, task.dueAt),
          priority: task.priority,
          priorityLabel: widgetPriorityLabel(task.priority),
        })),
        monthLabel,
        days: kind === "calendar" ? widgetMonthDays(slot.days, today) : [],
        ranges:
          kind === "calendar"
            ? (slot.ranges ?? []).map(({ start, end, done }) => ({
                start,
                end,
                done,
              }))
            : [],
        addButton: kind === "notes" && (slot.addButton ?? false),
        notes:
          kind === "notes"
            ? (slot.notes ?? []).map(({ id, title, preview }) => ({
                id,
                title: title || UNTITLED_NOTE,
                preview,
              }))
            : [],
      };
    }),
  };
}
export function emptyWidgetPayload(): WidgetPayload {
  return {
    updatedAt: "",
    theme: "system",
    hideCompleted: false,
    updatedLabel: "",
    staleAt: 0,
    staleLabel: "",
    expiresAt: 0,
    slots: [],
  };
}

// The iOS widget draws at most this many rows.
const iosWidgetRows = 3;

// iOS renders entries ahead of time, so everything that changes with the clock
// is planned here: the highlighted day, the stale label and the end.
export function widgetTimeline(
  payload: WidgetPayload,
  now: number,
): Array<{ date: Date; props: WidgetPayload }> {
  const times = [now, payload.staleAt];
  // Tokyo has no daylight saving time, so its midnights are a day apart.
  const today = new Date(`${tokyoDate(new Date(now))}T00:00:00+09:00`);
  for (
    let midnight = today.getTime() + 86400_000;
    midnight < payload.expiresAt;
    midnight += 86400_000
  )
    times.push(midnight);
  const syncedAt = widgetDueLabel(null, payload.updatedAt);
  const staleLabel = syncedAt ? `${syncedAt} 時点` : "前回の内容";
  return [
    ...[...new Set(times)]
      .sort((a, b) => a - b)
      .map((time) => {
        const date = tokyoDate(new Date(time));
        return {
          date: new Date(time),
          props: {
            ...payload,
            staleLabel: time >= payload.staleAt ? staleLabel : "",
            slots: payload.slots.map((slot) => ({
              ...slot,
              tasks: slot.tasks.slice(0, iosWidgetRows),
              notes: slot.notes.slice(0, iosWidgetRows),
              days: slot.days.map((day) => ({
                ...day,
                isToday: day.date === date,
              })),
            })),
          },
        };
      }),
    { date: new Date(payload.expiresAt), props: emptyWidgetPayload() },
  ];
}
