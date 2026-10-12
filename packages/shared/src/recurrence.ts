import { z } from "zod";
import { validDateOnly } from "./calendar-date";

export const recurrenceUnitSchema = z.enum(["day", "week", "month", "year"]);
export const recurrenceRuleSchema = z
  .object({
    unit: recurrenceUnitSchema,
    interval: z
      .number({ error: "繰り返し間隔は整数を入力してください" })
      .int("繰り返し間隔は整数を入力してください")
      .min(1, "繰り返し間隔は1〜999で指定してください")
      .max(999, "繰り返し間隔は1〜999で指定してください"),
    advanceDays: z
      .number({ error: "追加する日を整数で入力してください" })
      .int("追加する日を整数で入力してください")
      .min(0, "追加日は0〜365日前で指定してください")
      .max(365, "追加日は0〜365日前で指定してください"),
  })
  .refine((rule) => rule.unit !== "year" || rule.interval === 1, {
    message: "年ごとの繰り返しは1年ごとに設定してください",
  });
export type RecurrenceRule = z.infer<typeof recurrenceRuleSchema>;
export const RECURRENCE_LABELS = {
  day: "日ごと",
  week: "週間ごと",
  month: "か月ごと",
  year: "年ごと",
} as const;

type Dates = {
  dueDate?: string | null;
  dueAt?: string | null;
  startDate?: string | null;
  startAt?: string | null;
};
const DAY = 86400000;
export function recurrenceDeadlineDay(dates: Dates): string | null {
  if (dates.dueDate) return validDateOnly(dates.dueDate) ? dates.dueDate : null;
  if (!dates.dueAt || !Number.isFinite(Date.parse(dates.dueAt))) return null;
  const day = new Date(Date.parse(dates.dueAt) + 9 * 3600000)
    .toISOString()
    .slice(0, 10);
  return validDateOnly(day) ? day : null;
}
function dateInMonth(year: number, month: number, day: number): string | null {
  if (year < 0 || year > 9999) return null;
  const last = new Date(0);
  last.setUTCFullYear(year, month + 1, 0);
  const date = new Date(0);
  date.setUTCFullYear(year, month, Math.min(day, last.getUTCDate()));
  const value = date.toISOString().slice(0, 10);
  return validDateOnly(value) ? value : null;
}
function shiftDay(day: string, amount: number): string | null {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  if (!Number.isFinite(date.getTime())) return null;
  const value = date.toISOString().slice(0, 10);
  return validDateOnly(value) ? value : null;
}
// Always calculate from the original deadline: Jan 31 -> Feb 28 -> Mar 31,
// and Feb 29 returns on leap years. A shortened month never moves the anchor.
export function recurrenceDates(
  anchor: Dates,
  rule: RecurrenceRule,
  occurrence: number,
): {
  dueDate: string | null;
  dueAt: string | null;
  startDate: string | null;
  startAt: string | null;
  deadlineDay: string;
  addDate: string;
} | null {
  const base = recurrenceDeadlineDay(anchor);
  if (
    !base ||
    (anchor.startDate && !validDateOnly(anchor.startDate)) ||
    (anchor.startAt && !Number.isFinite(Date.parse(anchor.startAt))) ||
    !Number.isSafeInteger(occurrence) ||
    occurrence < 0 ||
    !recurrenceRuleSchema.safeParse(rule).success
  )
    return null;
  const [year, month, day] = base.split("-").map(Number);
  const offset = occurrence * rule.interval;
  let deadlineDay: string | null;
  if (rule.unit === "day" || rule.unit === "week") {
    deadlineDay = shiftDay(base, offset * (rule.unit === "week" ? 7 : 1));
  } else if (rule.unit === "month") {
    const serial = year * 12 + month - 1 + offset;
    deadlineDay = dateInMonth(Math.floor(serial / 12), serial % 12, day);
  } else {
    deadlineDay = dateInMonth(year + offset, month - 1, day);
  }
  if (!deadlineDay) return null;
  const addDate = shiftDay(deadlineDay, -rule.advanceDays);
  if (!addDate) return null;
  const delta =
    Date.parse(`${deadlineDay}T00:00:00Z`) - Date.parse(`${base}T00:00:00Z`);
  const time = anchor.dueAt
    ? new Date(Date.parse(anchor.dueAt) + 9 * 3600000)
        .toISOString()
        .slice(11, 23)
    : null;
  const dueAt = time
    ? new Date(`${deadlineDay}T${time}+09:00`).toISOString()
    : null;
  const startDate = anchor.startDate
    ? shiftDay(anchor.startDate, delta / DAY)
    : null;
  const start = anchor.startAt
    ? new Date(Date.parse(anchor.startAt) + delta)
    : null;
  if (start && !Number.isFinite(start.getTime())) return null;
  const startAt = start?.toISOString() ?? null;
  if (anchor.startDate && !startDate) return null;
  return {
    dueDate: dueAt ? null : deadlineDay,
    dueAt,
    startDate,
    startAt,
    deadlineDay,
    addDate,
  };
}

// Used only on registration/resume. Normal scheduled retries keep their cursor
// and recover missed additions instead of silently losing an occurrence.
export function nextRecurrenceIndex(
  anchor: Dates,
  rule: RecurrenceRule,
  today: string,
  minimum = 1,
): number | null {
  const base = recurrenceDeadlineDay(anchor);
  if (
    !base ||
    !validDateOnly(today) ||
    !recurrenceRuleSchema.safeParse(rule).success
  )
    return null;
  const [year, month] = base.split("-").map(Number);
  const [currentYear, currentMonth] = today.split("-").map(Number);
  const difference =
    rule.unit === "month"
      ? (currentYear - year) * 12 + currentMonth - month
      : rule.unit === "year"
        ? currentYear - year
        : (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${base}T00:00:00Z`)) /
          (DAY * (rule.unit === "week" ? 7 : 1));
  let index = Math.max(minimum, Math.floor(difference / rule.interval));
  const candidate = recurrenceDates(anchor, rule, index);
  if (!candidate) return null;
  if (candidate.deadlineDay < today) index++;
  return recurrenceDates(anchor, rule, index) ? index : null;
}

// Registration creates all unexpired occurrences whose addition date has
// arrived, together with the initial task. The 365-day lead limit and minimum
// one-day interval bound this window to at most 366 additional occurrences.
export function recurrenceRegistrationPlan(
  anchor: Dates,
  rule: RecurrenceRule,
  today: string,
) {
  let nextOccurrence = nextRecurrenceIndex(anchor, rule, today);
  if (nextOccurrence === null) return null;
  let nextDates = recurrenceDates(anchor, rule, nextOccurrence);
  if (!nextDates) return null;
  const due: (NonNullable<typeof nextDates> & { occurrence: number })[] = [];
  while (nextDates && nextDates.addDate <= today) {
    due.push({ ...nextDates, occurrence: nextOccurrence });
    nextOccurrence++;
    nextDates = recurrenceDates(anchor, rule, nextOccurrence);
  }
  return { due, nextOccurrence, nextDates };
}
export function recurrenceLabel(rule: RecurrenceRule): string {
  return rule.unit === "year"
    ? "1年ごと"
    : `${rule.interval}${RECURRENCE_LABELS[rule.unit]}`;
}
