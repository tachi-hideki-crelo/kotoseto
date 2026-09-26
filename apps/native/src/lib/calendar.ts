import { deadline, type Task } from "@taskroom/shared";

export interface CalendarDay {
  date: string;
  inMonth: boolean;
  tasks: Task[];
}

export function monthGrid(tasks: Task[], month: string): CalendarDay[] {
  const [year, number] = month.split("-").map(Number);
  if (!year || !number || number < 1 || number > 12) return [];
  const first = new Date(Date.UTC(year, number - 1, 1));
  const start = new Date(first);
  start.setUTCDate(1 - first.getUTCDay());
  const byDay = new Map<string, Task[]>();
  for (const task of tasks) {
    const due = deadline(task);
    if (!due) continue;
    const list = byDay.get(due) ?? [];
    list.push(task);
    byDay.set(due, list);
  }
  return Array.from({ length: 42 }, (_, index) => {
    const day = new Date(start);
    day.setUTCDate(start.getUTCDate() + index);
    const date = day.toISOString().slice(0, 10);
    return {
      date,
      inMonth: date.startsWith(month),
      tasks: byDay.get(date) ?? [],
    };
  });
}
