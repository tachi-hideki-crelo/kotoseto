import { describe, expect, it } from "vitest";
import {
  calendarTaskRange,
  shiftTaskPeriod,
} from "../packages/shared/src/calendar-period";

const empty = { startDate: null, startAt: null, dueDate: null, dueAt: null };
const delta = { years: 0, months: 0, days: 0, milliseconds: 0 };
describe("calendar task periods", () => {
  it("uses exclusive calendar ends while including the task's final day across months and leap years", () => {
    expect(
      calendarTaskRange({
        ...empty,
        startDate: "2028-02-28",
        dueDate: "2028-02-29",
      }),
    ).toEqual({
      start: "2028-02-28",
      end: "2028-03-01",
      allDay: true,
      period: true,
    });
    expect(
      calendarTaskRange({
        ...empty,
        startDate: "2026-12-30",
        dueDate: "2027-01-04",
      }),
    ).toMatchObject({
      start: "2026-12-30",
      end: "2027-01-05",
    });
    expect(
      calendarTaskRange({
        ...empty,
        startDate: "2026-10-11",
        dueDate: "2026-10-11",
      }),
    ).toMatchObject({
      start: "2026-10-11",
      end: "2026-10-12",
    });
  });
  it("renders timed periods by Japan date in the month and exact instants in the week", () => {
    const period = {
      ...empty,
      startAt: "2026-10-10T15:00:30.500Z",
      dueAt: "2026-10-12T14:59:59.999Z",
    };
    expect(calendarTaskRange(period)).toEqual({
      start: "2026-10-11",
      end: "2026-10-13",
      allDay: true,
      period: true,
    });
    expect(calendarTaskRange(period, true)).toEqual({
      start: period.startAt,
      end: period.dueAt,
      allDay: false,
      period: true,
    });
    expect(
      calendarTaskRange(
        { ...period, startAt: null, startDate: "2026-10-11" },
        true,
      ),
    ).toMatchObject({
      start: "2026-10-11",
      end: "2026-10-13",
      allDay: true,
    });
  });
  it("preserves point events and ignores undated tasks", () => {
    expect(calendarTaskRange(empty)).toBeNull();
    expect(
      calendarTaskRange({ ...empty, dueAt: "2026-10-11T01:00:00Z" }),
    ).toEqual({ start: "2026-10-11T01:00:00Z", allDay: false, period: false });
    expect(calendarTaskRange({ ...empty, startDate: "2026-10-11" })).toEqual({
      start: "2026-10-11",
      allDay: true,
      period: false,
    });
  });
  it("moves both endpoints, preserving timestamp precision, duration and date kinds", () => {
    const period = {
      ...empty,
      startAt: "2026-10-10T15:00:30.500Z",
      dueAt: "2026-10-12T14:59:59.999Z",
    };
    const shifted = shiftTaskPeriod(period, {
      ...delta,
      days: 2,
      milliseconds: 3600000,
    });
    expect(shifted).toEqual({
      ...empty,
      startAt: "2026-10-12T16:00:30.500Z",
      dueAt: "2026-10-14T15:59:59.999Z",
    });
    expect(
      Date.parse(shifted.dueAt as string) -
        Date.parse(shifted.startAt as string),
    ).toBe(Date.parse(period.dueAt) - Date.parse(period.startAt));
    expect(
      shiftTaskPeriod(
        { ...empty, startDate: "2026-12-30", dueDate: "2027-01-04" },
        { ...delta, days: -2 },
      ),
    ).toEqual({ ...empty, startDate: "2026-12-28", dueDate: "2027-01-02" });
    expect(
      shiftTaskPeriod(
        { ...empty, startAt: "2026-10-10T15:00:00Z", dueDate: "2026-10-12" },
        { ...delta, days: 1 },
      ),
    ).toEqual({
      ...empty,
      startAt: "2026-10-11T15:00:00.000Z",
      dueDate: "2026-10-13",
    });
    expect(
      shiftTaskPeriod(
        { ...empty, startDate: "2028-02-28" },
        { ...delta, days: 1 },
      ),
    ).toEqual({ ...empty, startDate: "2028-02-29" });
  });
});
