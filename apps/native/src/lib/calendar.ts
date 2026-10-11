import { type Task, timelineRange, timelineSpan } from "@taskroom/shared";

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
  const offset = (first.getUTCDay() + 6) % 7;
  start.setUTCDate(1 - offset);
  const last = new Date(Date.UTC(year, number, 0));
  const length = Math.ceil((offset + last.getUTCDate()) / 7) * 7;
  const ranges = tasks.flatMap((task) => {
    const range = timelineRange(task);
    return range ? [{ task, range }] : [];
  });
  return Array.from({ length }, (_, index) => {
    const day = new Date(start);
    day.setUTCDate(start.getUTCDate() + index);
    const date = day.toISOString().slice(0, 10);
    return {
      date,
      inMonth: date.startsWith(month),
      tasks: ranges
        .filter(({ range }) => range.start <= date && date <= range.end)
        .map(({ task }) => task),
    };
  });
}

export function monthWeeks(tasks: Task[], month: string) {
  const days = monthGrid(tasks, month),
    weeks = [];
  for (let i = 0; i < days.length; i += 7) {
    const week = days.slice(i, i + 7),
      dates = week.map((day) => day.date);
    const segments = tasks
      .flatMap((task) => {
        const span = timelineSpan(task, dates);
        return span ? [{ task, ...span }] : [];
      })
      .sort(
        (a, b) =>
          a.offset - b.offset ||
          b.length - a.length ||
          a.task.id.localeCompare(b.task.id),
      );
    const ends: number[] = [];
    const bars = segments.map((segment) => {
      let lane = ends.findIndex((end) => end <= segment.offset);
      if (lane < 0) lane = ends.length;
      ends[lane] = segment.offset + segment.length;
      return { ...segment, lane };
    });
    weeks.push({ days: week, bars, lanes: ends.length });
  }
  return weeks;
}
